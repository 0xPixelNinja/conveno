import { ConvenoError, jwtClaim } from "@conveno/core";
import {
  appendRevoke,
  type ChainEntry,
  chainHead,
  createChain,
  type DevicePublic,
  forkPoint,
  generateIdentity,
  verifyChain,
} from "@conveno/crypto";
import {
  type DeviceId,
  type DeviceListConflict,
  type IpcParams,
  type IpcResult,
  newDeviceId,
  RELAY_FRAME_VERSION,
  RpcErrorCode,
} from "@conveno/protocol";
import type { RelayHub } from "./hub.js";
import { disconnect, evaluate } from "./hub-link.js";
import { linkingActive } from "./hub-pairing.js";
import { publishTo } from "./hub-sessions.js";
import { heldChange, noteWebAdds, onWebJoined } from "./hub-web.js";
import { saveNewIdentity } from "./state.js";

export interface PendingList {
  head: string;
  resolve: () => void;
  reject: (e: Error) => void;
  timer: NodeJS.Timeout;
}

export function loadChain(hub: RelayHub, chain: ChainEntry[] | undefined): void {
  if (!chain) {
    hub.chain = undefined;
    hub.chainState = undefined;
    return;
  }
  try {
    hub.chainState = verifyChain(chain);
    hub.chain = chain;
  } catch (e) {
    // A stored list that no longer verifies is not trusted; the device behaves as unpaired.
    hub.o.host.log.error("relay: the stored device list does not verify", e);
    hub.chain = undefined;
    hub.chainState = undefined;
  }
}

/** The account and reset counter of the access token this connection was opened with. */
function loginOf(hub: RelayHub): { sub: string; rep: number } | undefined {
  const sub = hub.linkToken ? jwtClaim(hub.linkToken, "sub") : undefined;
  if (!hub.linkToken || typeof sub !== "string") return undefined;
  const rep = jwtClaim(hub.linkToken, "rep");
  return { sub, rep: typeof rep === "number" ? rep : 0 };
}

function rememberLogin(hub: RelayHub): void {
  const now = loginOf(hub);
  const was = hub.state.chainSource();
  if (now && (now.sub !== was?.sub || now.rep !== was.rep)) hub.state.setChainSource(now);
}

/**
 * This computer has a list, the relay does not hold it, and the login is another account's or
 * newer than the one the list was made under: the account's computers were reset, or this is a
 * different account. A relay that only claims an empty list under the same login is a conflict.
 */
function newLogin(hub: RelayHub): boolean {
  const now = loginOf(hub);
  if (!hub.chain || !now) return false;
  const was = hub.state.chainSource();
  return (was !== undefined && was.sub !== now.sub) || now.rep > (was?.rep ?? 0);
}

export function setChain(hub: RelayHub, chain: ChainEntry[]): void {
  const before = hub.chainState;
  hub.state.setChain(chain);
  loadChain(hub, chain);
  rememberLogin(hub);
  noteWebAdds(hub, before);
  for (const id of [...hub.remote.keys()]) if (!member(hub, id)) hub.remote.delete(id);
}

/**
 * An active device of the list other than this one. While there is a conflict about the list,
 * none is: nothing is sent and nothing is accepted.
 */
export function member(hub: RelayHub, deviceId: string): DevicePublic | undefined {
  if (deviceId === hub.identity.deviceId || hub.conflict) return undefined;
  return hub.chainState?.members.get(deviceId);
}

export function isRevoked(hub: RelayHub): boolean {
  return hub.relayRevoked || (hub.chainState?.revoked.has(hub.identity.deviceId) ?? false);
}

export function setConflict(
  hub: RelayHub,
  kind: DeviceListConflict["kind"],
  detail: string,
  peer?: DeviceListConflict["peer"],
): void {
  if (hub.conflict) return;
  const c: DeviceListConflict = { kind, detail, at: hub.now().toISOString() };
  if (hub.chain) c.local = chainHead(hub.chain);
  if (hub.relayHead) c.relay = hub.relayHead;
  if (peer) c.peer = peer;
  hub.conflict = c;
  hub.state.setConflict(c);
  hub.remote.clear();
  hub.o.host.log.error("relay: device list conflict, nothing is sent until it is resolved", detail);
}

/**
 * The relay's list, after `ready` and whenever it changes. Adopted when it extends this
 * device's list; anything else is a conflict. `headOnly` is what a device that is not a member
 * of the relay's list gets instead of the list.
 */
export function onRelayList(
  hub: RelayHub,
  raw: unknown[],
  headOnly?: { head: string; length: number },
  online?: number,
): void {
  let relay: ChainEntry[] | undefined;
  if (raw.length > 0) {
    try {
      verifyChain(raw);
      relay = raw as ChainEntry[];
    } catch {
      setConflict(hub, "not_prefix", "The relay sent a device list that does not verify.");
    }
  }
  hub.relayChain = relay;
  hub.relayHead = relay ? chainHead(relay) : headOnly;
  hub.relayOnline = online;
  if (!relay && !hub.pendingList && newLogin(hub)) {
    hub.o.host.log.note("relay: signed in after a reset or to another account, starting over");
    forgetList(hub, true);
    return;
  }
  if (relay && hub.chainState?.members.has(hub.identity.deviceId)) rememberLogin(hub);
  if (relay) onWebJoined(hub, relay);
  if (!relay && headOnly && hub.chain && !hub.conflict) {
    setConflict(
      hub,
      "not_prefix",
      "The relay holds a device list that does not include this device.",
    );
  }
  const pending = hub.pendingList;
  if (relay && pending && chainHead(relay).head === pending.head) {
    // Our own change, accepted.
    setChain(hub, relay);
    hub.pendingList = undefined;
    clearTimeout(pending.timer);
    pending.resolve();
  } else if (hub.chain && !hub.conflict && !headOnly) {
    const at = relay ? forkPoint(hub.chain, relay) : 0;
    if (!relay || at >= 0 || relay.length < hub.chain.length) {
      setConflict(
        hub,
        "not_prefix",
        relay
          ? "The relay holds a device list that this device's list is not part of."
          : "The relay holds no device list, but this device has one.",
      );
    } else if (relay.length > hub.chain.length) {
      const held = heldChange(hub, relay);
      if (held) setConflict(hub, "not_prefix", held);
      else setChain(hub, relay);
    }
  }
  if (isRevoked(hub)) {
    evaluate(hub);
    return;
  }
  const first = !hub.listReceived;
  hub.listReceived = true;
  if (first) for (const d of hub.online) greet(hub, d);
  if (first && !relay && !headOnly && !hub.chain && !hub.conflict) void createList(hub);
}

/**
 * The relay holds no list: this is the account's first computer, so it starts the list. If two
 * computers race, the relay keeps the first and this one stays a new computer. Any other failure
 * is retried with a growing wait while the link is up and the relay still holds no list.
 */
async function createList(hub: RelayHub): Promise<void> {
  const link = hub.link;
  for (let attempt = 0; ; attempt++) {
    try {
      await publishList(hub, createChain(hub.identity, hub.record(), hub.ms()));
      return;
    } catch (e) {
      const why = (e as Error).message;
      if (hub.relayHead !== undefined) {
        hub.o.host.log.note(`relay: another computer started the list first (${why})`);
        return;
      }
      hub.o.host.log.error(`relay: could not start the device list (${why})`, e);
      hub.detail = "Could not start the device list. Retrying.";
    }
    const wait = Math.min(15_000, 1_000 * 2 ** Math.min(attempt, 4));
    await new Promise<void>((resolve) => setTimeout(resolve, wait).unref());
    if (hub.stopped || hub.link !== link || !hub.linkReady || hub.chain || hub.conflict) return;
    if (hub.relayHead !== undefined) return;
  }
}

/**
 * Ask the relay to store a new version of the list. Resolves once the relay accepted it (and
 * this device adopted it); rejects when the relay refuses it, does not answer, or the
 * connection drops.
 */
export function publishList(hub: RelayHub, chain: ChainEntry[]): Promise<void> {
  if (!hub.link || !hub.linkReady || !hub.listReceived) {
    return Promise.reject(new Error("The relay is not connected."));
  }
  if (hub.pendingList) {
    return Promise.reject(new Error("Another device list change is waiting for the relay."));
  }
  const { head } = chainHead(chain);
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(
      () => failPendingList(hub, "The relay did not answer."),
      hub.listTimeoutMs,
    );
    timer.unref();
    hub.pendingList = { head, resolve, reject, timer };
    hub.link?.send({ t: "list", v: RELAY_FRAME_VERSION, chain });
  });
}

export function failPendingList(hub: RelayHub, why: string): void {
  const p = hub.pendingList;
  if (!p) return;
  hub.pendingList = undefined;
  clearTimeout(p.timer);
  p.reject(new Error(why));
}

/** A device came online: send it our sessions. */
export function greet(hub: RelayHub, deviceId: DeviceId): void {
  if (!member(hub, deviceId)) return;
  publishTo(hub, deviceId);
}

/**
 * Recover from a conflict: adopt the relay's list, but only if its head is the one the owner
 * read on a device that is a member of it.
 */
export function accept(hub: RelayHub, p: IpcParams<"devices.accept">): IpcResult<"devices.accept"> {
  if (!hub.conflict) {
    throw new ConvenoError(RpcErrorCode.Conflict, "The device list has no conflict.");
  }
  const relay = hub.relayChain;
  if (!relay?.length) {
    throw new ConvenoError(
      RpcErrorCode.NotFound,
      hub.relayHead
        ? 'The relay\'s device list does not include this device. Run "conveno devices reset", then link it again.'
        : 'The relay holds no device list (the devices were reset). Run "conveno devices reset", then link again.',
      hub.relayHead ? "device_not_in_list" : "list_reset",
    );
  }
  const head = chainHead(relay);
  if (head.head !== p.head) {
    throw new ConvenoError(
      RpcErrorCode.Conflict,
      `The relay's device list has head ${head.head.slice(0, 16)}, not ${p.head.slice(0, 16)}. Nothing was changed.`,
    );
  }
  hub.conflict = undefined;
  hub.state.setConflict(undefined);
  setChain(hub, relay);
  const member = hub.chainState?.members.has(hub.identity.deviceId) ?? false;
  if (hub.linkReady && hub.listReceived) for (const d of hub.online) greet(hub, d);
  evaluate(hub);
  return { list: head, member };
}

/**
 * Revoke a device: append the revocation, and once the relay has accepted it (which also cuts
 * the device off at the relay), tell the account service to end the device's sessions.
 */
export async function revoke(
  hub: RelayHub,
  p: IpcParams<"devices.revoke">,
): Promise<IpcResult<"devices.revoke">> {
  if (hub.conflict) {
    throw new ConvenoError(
      RpcErrorCode.Conflict,
      'The device list has a conflict. Run "conveno devices" to resolve it first.',
      "list_conflict",
    );
  }
  const s = hub.chainState;
  if (!hub.chain || !s?.members.has(hub.identity.deviceId)) {
    throw new ConvenoError(RpcErrorCode.NotFound, "This device has no device list yet.");
  }
  const byId = s.members.get(p.device);
  const byName = [...s.members.values()].filter((m) => m.name === p.device);
  if (!byId && byName.length > 1) {
    throw new ConvenoError(
      RpcErrorCode.Conflict,
      `Several computers are named "${p.device}": ${byName.map((m) => m.deviceId).join(", ")}.`,
      "ambiguous_name",
    );
  }
  const target = byId ?? byName[0];
  if (!target) {
    throw new ConvenoError(
      RpcErrorCode.NotFound,
      `No active device "${p.device}". Run "conveno devices" to list them.`,
      "no_such_device",
    );
  }
  let next: ChainEntry[];
  try {
    next = appendRevoke(hub.chain, hub.identity, target.deviceId, hub.ms());
  } catch (e) {
    throw new ConvenoError(RpcErrorCode.InvalidParams, (e as Error).message);
  }
  try {
    await publishList(hub, next);
  } catch (e) {
    throw new ConvenoError(
      RpcErrorCode.Conflict,
      `The relay did not accept the revocation: ${(e as Error).message} Nothing was changed.`,
    );
  }
  // The relay now refuses the device, and tells the account service to end its logins.
  hub.remote.delete(target.deviceId);
  return { revoked: { deviceId: target.deviceId, name: target.name } };
}

/**
 * Forget this device's copy of the list after the owner reset the account's devices, when the
 * relay's list no longer includes it, or after it was revoked. The device is then not in a list and
 * can link again.
 *
 * A revoked id stays revoked for good, and an id that is an active member of the relay's list
 * cannot be paired in again either, so unless the relay's list is known to leave this id out the
 * device starts over as a new device: a new id and new keys. The old login is bound to the old id,
 * so the owner signs in again before pairing.
 */
export function reset(hub: RelayHub): IpcResult<"devices.reset"> {
  if (!hub.conflict && !isRevoked(hub)) {
    throw new ConvenoError(
      RpcErrorCode.Conflict,
      "The device list has no conflict and this device is not revoked, so there is nothing to reset.",
    );
  }
  return forgetList(hub);
}

/** Forget this computer's list and start over; see {@link reset}. */
function forgetList(
  hub: RelayHub,
  answered: boolean = hub.listReceived,
): IpcResult<"devices.reset"> {
  // Only a connected device that got the relay's answer and was not sent the whole list (it is
  // not a member) or no list at all (the devices were reset) knows its id is free there.
  const idFree = !isRevoked(hub) && hub.linkReady && answered && hub.relayChain === undefined;
  if (linkingActive(hub.linking)) {
    hub.linking.state = "failed";
    hub.linking.resend = undefined;
  }
  hub.inbox.clear();
  hub.conflict = undefined;
  hub.state.setConflict(undefined);
  hub.state.setChain(undefined);
  hub.state.setChainSource(undefined);
  loadChain(hub, undefined);
  hub.relayRevoked = false;
  hub.remote.clear();
  disconnect(hub);
  if (!idFree) {
    const fresh = generateIdentity(newDeviceId());
    saveNewIdentity(hub.identityPath, fresh);
    hub.identity = fresh;
    hub.identitySaved = true;
    hub.sessionSeq.clear();
    hub.o.host.log.note(`relay: started over as a new device ${fresh.deviceId}`);
  }
  evaluate(hub);
  return { reset: true, newIdentity: !idFree };
}
