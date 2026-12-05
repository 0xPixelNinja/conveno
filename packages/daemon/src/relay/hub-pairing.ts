import { ConvenoError } from "@conveno/core";
import {
  type ChainEntry,
  CryptoError,
  chainHead,
  decodePairMessage,
  deviceFingerprint,
  encodePairMessage,
  headMatches,
  InviterPairing,
  JoinerPairing,
  type PairMessage,
  sasMatches,
  verifyChain,
} from "@conveno/crypto";
import {
  type DeviceId,
  type IpcParams,
  newMessageId,
  type PairStatus,
  RELAY_FRAME_VERSION,
  RpcErrorCode,
} from "@conveno/protocol";
import type { RelayHub } from "./hub.js";
import { greet, isRevoked, paired, publishList, setChain } from "./hub-chain.js";
import { evaluate, saveIdentity } from "./hub-link.js";
import { publishTo } from "./hub-sessions.js";

const PAIRING_TIMEOUT_MS = 5 * 60_000;

/** Wrong codes the owner may type before the pairing fails. */
const PAIR_CODE_ATTEMPTS = 3;

export interface Pairing {
  id: string;
  role: "invite" | "join";
  inviter?: InviterPairing;
  joiner?: JoinerPairing;
  state: PairStatus["state"];
  error?: string;
  peerDevice?: DeviceId;
  localConfirmed: boolean;
  /** Sent again every pairResendMs until the next step arrives. */
  resend?: { to?: DeviceId; message: PairMessage };
  /** Kept after `done` so a repeated confirm gets the same answer. */
  welcome?: PairMessage;
  offer?: PairMessage;
  lastReveal?: string;
  createdAt: number;
  /** Wrong codes typed so far. */
  wrongCodes: number;
  /** The inviter is waiting for the relay to accept the new list. */
  finishing?: boolean;
}

export function pairingActive(hub: RelayHub): boolean {
  const p = hub.pairing;
  return !!p && p.state !== "done" && p.state !== "failed";
}

export async function pairStart(hub: RelayHub, p: IpcParams<"devices.pair">): Promise<PairStatus> {
  if (isRevoked(hub)) {
    throw new ConvenoError(RpcErrorCode.Conflict, "This device was removed from the device list.");
  }
  if (p.role === "join" && paired(hub)) {
    throw new ConvenoError(
      RpcErrorCode.Conflict,
      'This device is already paired. Run "conveno devices pair" here to add another device instead.',
      "already_paired",
    );
  }
  if (hub.conflict) {
    throw new ConvenoError(
      RpcErrorCode.Conflict,
      'The device list has a conflict. Run "conveno devices" and resolve it first.',
      "list_conflict",
    );
  }
  if (p.role === "invite" && hub.chainState && !hub.chainState.members.has(hub.identity.deviceId)) {
    throw new ConvenoError(RpcErrorCode.Conflict, "This device is not in its own device list.");
  }
  if (pairingActive(hub)) failPairing(hub, "Replaced by a new pairing.");
  saveIdentity(hub);
  const record = hub.record();
  const pairing: Pairing = {
    id: newMessageId(),
    role: p.role,
    state: "waiting",
    localConfirmed: false,
    createdAt: hub.ms(),
    wrongCodes: 0,
  };
  if (p.role === "join") {
    pairing.joiner = new JoinerPairing(hub.identity, record);
    pairing.resend = { message: pairing.joiner.commit() };
  } else {
    pairing.inviter = new InviterPairing(hub.identity, record);
  }
  hub.pairing = pairing;
  await evaluate(hub);
  if (hub.connState === "logged_out" || hub.connState === "not_pro") {
    const detail = hub.detail ?? "Cannot pair now.";
    failPairing(hub, detail, false);
    throw new ConvenoError(RpcErrorCode.PermissionRequired, detail);
  }
  const tick = setInterval(() => pairingTick(hub), hub.pairResendMs);
  tick.unref();
  hub.timers.push(tick);
  pairingTick(hub);
  return pairStatus(hub, { pairingId: pairing.id });
}

export function pairingTick(hub: RelayHub): void {
  const p = hub.pairing;
  if (!p || !pairingActive(hub)) return;
  if (hub.ms() - p.createdAt > PAIRING_TIMEOUT_MS) {
    failPairing(hub, "Pairing timed out. Start it again on both devices.");
    return;
  }
  if (p.resend) sendPair(hub, p.resend.message, p.resend.to);
}

export function sendPair(hub: RelayHub, m: PairMessage, to?: DeviceId): void {
  if (!hub.link || !hub.linkReady) return;
  hub.link.send({
    t: "pair",
    v: RELAY_FRAME_VERSION,
    fromDevice: hub.identity.deviceId,
    ...(to ? { toDevice: to } : {}),
    data: encodePairMessage(m),
  });
}

export function failPairing(hub: RelayHub, error: string, notify = true): void {
  const p = hub.pairing;
  if (!p) return;
  const pairingId = p.joiner?.pairingId ?? p.inviter?.pairingId;
  if (notify && p.peerDevice && pairingId) {
    sendPair(hub, { type: "abort", pairingId, reason: error.slice(0, 200) }, p.peerDevice);
  }
  p.state = "failed";
  p.error = error;
  p.resend = undefined;
  evaluate(hub);
}

export function onPair(
  hub: RelayHub,
  from: DeviceId,
  to: DeviceId | undefined,
  data: string,
): void {
  const p = hub.pairing;
  if (!p) return;
  if (to !== undefined && to !== hub.identity.deviceId) return;
  let m: PairMessage;
  try {
    m = decodePairMessage(data);
  } catch {
    return;
  }
  if (m.type === "abort") {
    if (from === p.peerDevice && p.state !== "done")
      failPairing(hub, `The other device stopped: ${m.reason}`, false);
    return;
  }
  try {
    if (p.inviter) onPairAsInviter(hub, p, p.inviter, from, m);
    else if (p.joiner) onPairAsJoiner(hub, p, p.joiner, from, m);
  } catch (e) {
    if (p.state === "done") return;
    failPairing(hub, e instanceof CryptoError ? e.message : "Pairing failed.");
  }
}

export function onPairAsInviter(
  hub: RelayHub,
  p: Pairing,
  inv: InviterPairing,
  from: DeviceId,
  m: PairMessage,
): void {
  if (m.type === "commit") {
    // A candidate is a device that is connected now and not in the list, active or revoked.
    const known = hub.chainState?.members.has(from) || hub.chainState?.revoked.has(from) || false;
    if (known || !hub.online.has(from)) return;
    if (inv.pairingId === undefined && p.state === "waiting") {
      p.offer = inv.onCommit(m);
      p.peerDevice = from;
      sendPair(hub, p.offer, from);
    } else if (m.pairingId === inv.pairingId && from === p.peerDevice && p.offer) {
      sendPair(hub, p.offer, from);
    }
    return;
  }
  if (from !== p.peerDevice || m.pairingId !== inv.pairingId) return;
  if (m.type === "reveal") {
    const key = JSON.stringify(m);
    if (p.lastReveal === key) return;
    inv.onReveal(m);
    p.lastReveal = key;
    if (p.state === "waiting") p.state = "confirm";
  } else if (m.type === "confirm") {
    if (p.state === "done" && p.welcome) {
      sendPair(hub, p.welcome, from);
      return;
    }
    if (inv.joinerHasConfirmed) return;
    inv.onConfirm(m);
    if (p.localConfirmed) void finishInvite(hub, p, inv);
  }
}

export function onPairAsJoiner(
  hub: RelayHub,
  p: Pairing,
  j: JoinerPairing,
  from: DeviceId,
  m: PairMessage,
): void {
  if (m.pairingId !== j.pairingId) return;
  if (m.type === "offer") {
    if (p.peerDevice !== undefined) return;
    const reveal = j.onOffer(m);
    p.peerDevice = from;
    p.state = "confirm";
    p.resend = { to: from, message: reveal };
    sendPair(hub, reveal, from);
  } else if (m.type === "welcome" && from === p.peerDevice && p.localConfirmed) {
    if (p.state === "done") return;
    const { chain } = j.onWelcome(m);
    // The inviter sends the welcome only after the relay accepted the list, and the relay sends
    // the list to every connection before it forwards the welcome. Take the relay's version, and
    // only if the welcome's list is part of it.
    const relay = hub.relayChain;
    const { head, length } = chainHead(chain);
    let adopt: ChainEntry[] | undefined;
    if (relay) {
      if (headMatches(relay, head, length)) adopt = relay;
    } else if (hub.relayHead?.head === head && hub.relayHead.length === length) {
      adopt = chain;
    }
    if (!adopt) {
      failPairing(hub, "The relay does not hold the device list the other device sent.");
      return;
    }
    if (!verifyChain(adopt).members.has(hub.identity.deviceId)) {
      failPairing(hub, "The relay's device list does not include this device.");
      return;
    }
    setChain(hub, adopt);
    p.state = "done";
    p.resend = undefined;
    evaluate(hub);
    for (const d of hub.online) greet(hub, d);
  }
}

/**
 * Both owners typed the right codes: add the joiner to the list, and once the relay has
 * accepted the new list, send the joiner its welcome.
 */
export async function finishInvite(hub: RelayHub, p: Pairing, inv: InviterPairing): Promise<void> {
  if (p.finishing || p.state === "done") return;
  p.finishing = true;
  p.state = "waiting_peer";
  try {
    const { chain, message } = inv.welcome(hub.chain, hub.ms());
    await publishList(hub, chain);
    p.welcome = message;
    p.state = "done";
    p.resend = undefined;
    if (p.peerDevice) sendPair(hub, message, p.peerDevice);
    if (p.peerDevice && hub.online.has(p.peerDevice)) publishTo(hub, p.peerDevice);
    evaluate(hub);
  } catch (e) {
    failPairing(
      hub,
      e instanceof CryptoError
        ? e.message
        : `The relay did not accept the new device list: ${(e as Error).message}`,
    );
  } finally {
    p.finishing = false;
  }
}

export function pairStatus(hub: RelayHub, q: IpcParams<"devices.pairStatus">): PairStatus {
  const p = hub.pairing;
  if (!p || p.id !== q.pairingId) {
    throw new ConvenoError(RpcErrorCode.NotFound, "No pairing with that id. Start one again.");
  }
  const flow = p.inviter ?? p.joiner;
  const out: PairStatus = { pairingId: p.id, role: p.role, state: p.state };
  const sas = flow?.sas;
  if (sas !== undefined && p.state !== "failed") out.sas = sas;
  const peer = flow?.peer;
  if (peer) {
    out.peer = { deviceId: peer.deviceId, name: peer.name, fingerprint: deviceFingerprint(peer) };
  }
  if (p.error !== undefined) out.error = p.error;
  if (p.state === "waiting" && hub.connState !== "connected") {
    out.error = hub.detail ?? "Connecting to the relay.";
  }
  return out;
}

export function pairConfirm(hub: RelayHub, q: IpcParams<"devices.pairConfirm">): PairStatus {
  const p = hub.pairing;
  if (!p || p.id !== q.pairingId) {
    throw new ConvenoError(RpcErrorCode.NotFound, "No pairing with that id. Start one again.");
  }
  if (p.state !== "confirm") {
    throw new ConvenoError(
      RpcErrorCode.Conflict,
      `The pairing is "${p.state}", not waiting for a confirmation.`,
    );
  }
  if (!q.accept) {
    failPairing(hub, "The owner stopped the pairing.");
    return pairStatus(hub, q);
  }
  // The owner typed the code the other device shows; it must be the one this transcript gives.
  const expected = (p.inviter ?? p.joiner)?.peerSas;
  if (!expected || q.code === undefined || !sasMatches(expected, q.code)) {
    p.wrongCodes++;
    if (p.wrongCodes >= PAIR_CODE_ATTEMPTS) {
      failPairing(
        hub,
        "The code did not match the other device's. Someone may be in between: do not retry on this network until you know why.",
      );
      return pairStatus(hub, q);
    }
    const left = PAIR_CODE_ATTEMPTS - p.wrongCodes;
    return {
      ...pairStatus(hub, q),
      error: `That is not the code the other device shows. ${left} ${left === 1 ? "try" : "tries"} left.`,
    };
  }
  p.localConfirmed = true;
  if (p.inviter) {
    if (p.inviter.joinerHasConfirmed) void finishInvite(hub, p, p.inviter);
    else p.state = "waiting_peer";
  } else if (p.joiner && p.peerDevice) {
    const confirm = p.joiner.confirm();
    p.state = "waiting_peer";
    p.resend = { to: p.peerDevice, message: confirm };
    sendPair(hub, confirm, p.peerDevice);
  }
  return pairStatus(hub, q);
}
