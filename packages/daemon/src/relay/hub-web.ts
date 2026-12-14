import { AccountError, ConvenoError } from "@conveno/core";
import {
  type Approver,
  appendApprover,
  appendRevoke,
  type ChainEntry,
  type ChainState,
  CryptoError,
  MAX_APPROVERS,
  verifyRegistration,
  webAddEntry,
} from "@conveno/crypto";
import {
  type ApproverCredential,
  type ApproverInfo,
  type DeviceId,
  type IpcParams,
  type IpcResult,
  newDeviceId,
  RELAY_FRAME_VERSION,
  RpcErrorCode,
} from "@conveno/protocol";
import type { RelayHub } from "./hub.js";
import { publishList } from "./hub-chain.js";
import { sendPayload } from "./hub-envelopes.js";
import {
  ensureTick,
  failLink,
  LINK_TEXT,
  type Linking,
  linkDone,
  linkingActive,
} from "./hub-pairing.js";
import { publishTo } from "./hub-sessions.js";
import { sanitizeName } from "./hub-status.js";

/* ---- a new computer approved on the web ---- */

/** While this computer waits: tell the account service, and take the web's approval when it comes. */
export function webLinkTick(hub: RelayHub, l: Linking): void {
  if (l.state !== "waiting" || !hub.listReceived) return;
  l.web ??= { enabled: false, polledAt: 0 };
  const w = l.web;
  const key = hub.relayHead?.head ?? "";
  const now = hub.ms();
  if (w.postedKey !== key && !w.posting) {
    const request = hub.relayHead
      ? { seq: hub.relayHead.length, prev: hub.relayHead.head, ts: now }
      : undefined;
    w.posting = true;
    hub.account
      .postLinkRequest(request ? { ...request, device: hub.record() } : undefined)
      .then((res) => {
        if (hub.linking !== l || l.state !== "waiting") return;
        w.postedKey = key;
        w.enabled = res.web;
        w.joined = false;
        w.request = request;
      })
      .catch(() => {})
      .finally(() => {
        w.posting = false;
      });
  }
  if (!w.enabled || !w.request || w.postedKey !== key || w.joined) return;
  if (w.polling || now - w.polledAt < hub.times.webPollMs) return;
  w.polling = true;
  w.polledAt = now;
  const request = w.request;
  hub.account
    .linkRequestStatus()
    .then((res) => {
      if (hub.linking !== l || l.state !== "waiting" || w.joined) return;
      if (res.state === "declined") {
        failLink(hub, LINK_TEXT.webDeclined, undefined, "declined");
      } else if (res.state === "none") {
        w.postedKey = undefined;
      } else if (res.state === "approved" && res.approval) {
        const { approverId, ...assertion } = res.approval;
        const entry = webAddEntry(
          { ...request, device: hub.record() },
          approverId as DeviceId,
          assertion,
        );
        w.joined = true;
        hub.link?.send({
          t: "join",
          v: RELAY_FRAME_VERSION,
          entry: entry as unknown as Record<string, unknown>,
        });
      }
    })
    .catch(() => {})
    .finally(() => {
      w.polling = false;
    });
}

/** The request is over, so the account service forgets it. */
export function endWebLink(hub: RelayHub, l: Linking): void {
  if (l.web?.postedKey === undefined && !l.web?.posting) return;
  hub.account.deleteLinkRequest().catch(() => {});
}

/** The relay refused the `join`. A moved head means the person approves again. */
export function onJoinRejected(hub: RelayHub, reason: string | undefined): void {
  const l = hub.linking;
  if (!linkingActive(l) || !l.web?.joined) return;
  if (reason === "stale") {
    l.web.joined = false;
    l.web.postedKey = undefined;
  } else {
    failLink(hub, LINK_TEXT.notStored);
  }
}

/** The relay's list now holds this computer: it is linked if its last entry is its own web add. */
export function onWebJoined(hub: RelayHub, relay: ChainEntry[]): void {
  const l = hub.linking;
  if (hub.chain || !linkingActive(l) || !l.web?.joined) return;
  const last = relay[relay.length - 1];
  if (last?.op !== "add" || !last.web || last.device?.deviceId !== hub.identity.deviceId) return;
  linkDone(hub, l, relay, "web");
}

/* ---- web approval set up on a linked computer ---- */

export interface WebSetup {
  ticket: string;
  url: string;
  state: "waiting" | "confirm";
  credential?: ApproverCredential;
  polledAt: number;
  polling?: boolean;
}

function accountFailure(e: unknown): never {
  if (e instanceof AccountError) {
    throw new ConvenoError(
      e.code === "session_expired" || e.code === "not_logged_in"
        ? RpcErrorCode.PermissionRequired
        : RpcErrorCode.Conflict,
      e.message,
      e.code === "session_expired" || e.code === "not_logged_in" ? "signed_out" : undefined,
    );
  }
  throw e;
}

function approvers(hub: RelayHub): ApproverInfo[] {
  return [...(hub.chainState?.approvers.values() ?? [])].map((a) => ({
    approverId: a.approverId as DeviceId,
    name: a.name,
    addedAt: new Date(a.addedAt).toISOString(),
    addedBy: a.addedBy as DeviceId,
  }));
}

function setupStatus(hub: RelayHub): IpcResult<"devices.webApproval"> {
  const list = approvers(hub);
  const s = hub.webSetup;
  if (s) return { state: s.state, url: s.url, ticket: s.ticket, approvers: list };
  return { state: list.length > 0 ? "on" : "off", approvers: list };
}

function memberChain(hub: RelayHub): ChainEntry[] {
  if (hub.conflict) {
    throw new ConvenoError(
      RpcErrorCode.Conflict,
      'The device list has a conflict. Run "conveno devices" to resolve it first.',
      "list_conflict",
    );
  }
  if (!hub.chain || !hub.chainState?.members.has(hub.identity.deviceId)) {
    throw new ConvenoError(RpcErrorCode.NotFound, "This device has no device list yet.");
  }
  return hub.chain;
}

export async function webApproval(
  hub: RelayHub,
  p: IpcParams<"devices.webApproval">,
): Promise<IpcResult<"devices.webApproval">> {
  const chain = memberChain(hub);
  const state = hub.chainState as ChainState;
  if (p.action === "status") return setupStatus(hub);
  if (p.action === "start") {
    if (state.approvers.size >= MAX_APPROVERS) {
      throw new ConvenoError(RpcErrorCode.Conflict, "Web approval has the most passkeys already.");
    }
    try {
      const t = await hub.account.startApproverSetup();
      hub.webSetup = { ticket: t.ticket, url: t.url, state: "waiting", polledAt: hub.ms() };
    } catch (e) {
      accountFailure(e);
    }
    ensureTick(hub);
    return setupStatus(hub);
  }
  if (p.action === "add") {
    const s = hub.webSetup;
    if (s?.state !== "confirm" || !s.credential || s.ticket !== p.ticket) {
      throw new ConvenoError(RpcErrorCode.Conflict, "No passkey is waiting to be added.");
    }
    const u = new URL(hub.approveOrigin);
    const approver: Approver = {
      approverId: newDeviceId(),
      name: `Passkey ${state.approvers.size + state.revokedApprovers.size + 1}`,
      credentialId: s.credential.credentialId,
      publicKey: s.credential.publicKey,
      alg: s.credential.alg,
      rpId: u.hostname,
      origin: u.origin,
    };
    await append(hub, () => appendApprover(chain, hub.identity, approver, hub.ms()));
    hub.webSetup = undefined;
    return setupStatus(hub);
  }
  const target = p.approverId;
  if (!target || !state.approvers.has(target)) {
    throw new ConvenoError(RpcErrorCode.NotFound, "No such passkey in web approval.");
  }
  await append(hub, () => appendRevoke(chain, hub.identity, target as DeviceId, hub.ms()));
  return setupStatus(hub);
}

async function append(hub: RelayHub, build: () => ChainEntry[]): Promise<void> {
  try {
    await publishList(hub, build());
  } catch (e) {
    throw new ConvenoError(
      e instanceof CryptoError ? RpcErrorCode.InvalidParams : RpcErrorCode.Conflict,
      `The relay did not accept the change: ${(e as Error).message} Nothing was changed.`,
    );
  }
}

/** While the setup page waits for the passkey, ask the account service now and then. */
export function webSetupTick(hub: RelayHub): void {
  const s = hub.webSetup;
  if (s?.state !== "waiting" || s.polling || hub.ms() - s.polledAt < hub.times.webPollMs) {
    return;
  }
  s.polling = true;
  s.polledAt = hub.ms();
  hub.account
    .approverSetupStatus(s.ticket)
    .then((res) => {
      if (hub.webSetup !== s) return;
      if (res.state === "expired") {
        hub.webSetup = undefined;
      } else if (res.state === "ready" && res.credential) {
        const u = new URL(hub.approveOrigin);
        try {
          verifyRegistration(
            { ticket: s.ticket, rpId: u.hostname, origin: u.origin },
            res.credential,
          );
          s.credential = res.credential;
          s.state = "confirm";
        } catch (e) {
          hub.o.host.log.note(
            `relay: a web approval passkey did not check out: ${(e as Error).message}`,
          );
          hub.webSetup = undefined;
        }
      }
    })
    .catch(() => {})
    .finally(() => {
      s.polling = false;
    });
}

/* ---- a computer linked from the web: notice, hold, Keep it ---- */

/**
 * Is this computer holding back from `id`: linked from the web, or by a computer that was held
 * then (it keeps that computer's remaining hour), not kept, and within the hour.
 */
export function held(hub: RelayHub, id: DeviceId): boolean {
  const w = hub.state.webAdd(id);
  return !!w && !w.kept && hub.ms() - w.seenAt < hub.times.holdMs;
}

export function restoreHolds(hub: RelayHub): void {
  for (const id of hub.chainState?.members.keys() ?? []) {
    if (held(hub, id as DeviceId)) hub.holding.add(id as DeviceId);
  }
}

/** Computers whose hold ended get this computer's sessions now. */
export function releaseHolds(hub: RelayHub): void {
  for (const id of [...hub.holding]) {
    if (held(hub, id)) continue;
    hub.holding.delete(id);
    if (hub.listReceived && hub.online.has(id)) publishTo(hub, id);
  }
}

/** Called when this computer adopts a list: a computer from the web, or one a held computer added, starts a hold. */
export function noteWebAdds(hub: RelayHub, before: ChainState | undefined): void {
  const self = hub.identity.deviceId;
  if (!before?.members.has(self)) return;
  for (const [id, m] of hub.chainState?.members ?? []) {
    if (id === self || before.members.has(id)) continue;
    const parent = m.via === "web" ? undefined : hub.state.webAdd(m.addedBy as DeviceId);
    if (m.via !== "web" && !(parent && held(hub, m.addedBy as DeviceId))) continue;
    if (!hub.state.noteWebAdd(id as DeviceId, parent?.seenAt ?? hub.ms())) continue;
    hub.holding.add(id as DeviceId);
    if (!hub.o.host.hasSubscriber?.()) {
      hub.systemNotify({
        title: "Conveno",
        body: `${sanitizeName(m.name)} was linked from the web. Open Conveno if that wasn't you.`,
        key: `web:${id}`,
      });
    }
  }
}

/**
 * Why this computer refuses the relay's longer list, or undefined. New entries signed by a held
 * computer must not revoke a computer or add or revoke a passkey; the person decides then.
 */
export function heldChange(hub: RelayHub, relay: ChainEntry[]): string | undefined {
  const heldNow = new Set<string>();
  for (const id of hub.chainState?.members.keys() ?? [])
    if (held(hub, id as DeviceId)) heldNow.add(id);
  for (const e of relay.slice(hub.chain?.length ?? 0)) {
    if (e.op === "add" && e.device && (e.web || heldNow.has(e.by))) heldNow.add(e.device.deviceId);
    else if ((e.op === "revoke" || e.op === "approver") && heldNow.has(e.by)) {
      return "A computer that was just linked changed which computers or passkeys are allowed. Check it was you before you accept.";
    }
  }
  return undefined;
}

function keepLocal(hub: RelayHub, id: DeviceId): void {
  hub.state.noteWebAdd(id, hub.ms());
  hub.state.keepWebAdd(id);
  releaseHolds(hub);
}

/**
 * A linked computer says Keep it about a held computer. It counts only from a member that is not
 * held and is not that computer itself.
 */
export function onKeep(hub: RelayHub, from: DeviceId, id: DeviceId): void {
  if (from === id || held(hub, from) || !hub.state.webAdd(id)) return;
  keepLocal(hub, id);
}

export function keep(hub: RelayHub, p: IpcParams<"devices.keep">): IpcResult<"devices.keep"> {
  memberChain(hub);
  const members = hub.chainState?.members ?? new Map();
  if (!members.has(p.device) || !hub.state.webAdd(p.device)) {
    throw new ConvenoError(RpcErrorCode.NotFound, "That computer was not linked from the web.");
  }
  keepLocal(hub, p.device);
  for (const id of members.keys()) {
    if (id !== hub.identity.deviceId && id !== p.device) {
      sendPayload(hub, id as DeviceId, { type: "keep", deviceId: p.device });
    }
  }
  return { kept: true };
}
