import { ConvenoError, jwtClaim } from "@conveno/core";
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
  FREE_MAX_DEVICES,
  type IpcParams,
  newMessageId,
  type PairStatus,
  RELAY_FRAME_VERSION,
  RELAY_MAX_DEVICES,
  RpcErrorCode,
} from "@conveno/protocol";
import type { RelayHub } from "./hub.js";
import { limitText } from "./hub-account.js";
import { greet, isRevoked, paired, publishList, setChain } from "./hub-chain.js";
import { evaluate, saveIdentity } from "./hub-link.js";
import { publishTo } from "./hub-sessions.js";

const PAIRING_TIMEOUT_MS = 5 * 60_000;

/** Wrong codes the owner may type before the pairing fails. */
const PAIR_CODE_ATTEMPTS = 3;

/** After this long with nobody answering, the status carries a hint about the other computer. */
export const PAIR_HINT_AFTER_MS = 20_000;
/** A sign of another inviter (or joiner) counts for this long. */
const PAIR_SIGN_MS = 8_000;
/** Connecting for longer than this while waiting counts as the relay being out of reach. */
const PAIR_CONNECT_GRACE_MS = 5_000;

/**
 * What a pairing tells the owner. The app and the CLI show these as they are, so they are plain
 * and say "computer".
 */
export const PAIR_TEXT = {
  wrongCode: (left: number) =>
    `That code doesn't match. Check both screens and try again. ${left} ${left === 1 ? "try" : "tries"} left.`,
  ownCode: "That's the code this computer shows. Type the one the other computer shows.",
  tooManyWrong:
    "That code didn't match three times, so linking stopped. Start again on both computers.",
  peerWrongCode:
    "The code didn't match on the other computer, so linking stopped. Start again on both computers.",
  /** Only for a cryptographic check that failed: a commitment, a signature, the welcome's list. */
  interference:
    "The other computer's answer didn't check out, so linking stopped. Someone may be in between: try again on a network you trust.",
  peerStopped: "The other computer stopped linking.",
  cancelled: "Linking stopped. Nothing got linked.",
  timedOut: "Time ran out. Start again on both computers.",
  replaced: "A new linking attempt replaced this one.",
  removed:
    "This computer was removed from your linked computers, so it can't join as it is. Choose Start over on this computer, then try again.",
  removedJoinerTried:
    "A computer that was removed tried to join. On it, choose Start over, then join again.",
  bothInvite: "Both computers are waiting. On one of them choose Join with a code instead.",
  bothJoin: "Both computers are joining. On one of them choose Add a computer instead.",
  stillWaitingInvite: "Still waiting. On the other computer, choose Join with a code.",
  stillWaitingJoin: "Still waiting. On the other computer, choose Add a computer.",
  relayDown: "Can't reach the relay right now. Still trying.",
  finishing: "Linking is almost done, so it can't be stopped now.",
} as const;

/**
 * Why a pairing stopped, as sent to the other computer in an `abort`. Short tokens, so neither
 * side shows the other's words (an `abort` is not authenticated); unknown ones read as "stopped".
 */
type AbortReason = "cancelled" | "wrong_code" | "timeout" | "removed" | "replaced" | "failed";

function abortText(reason: string): string {
  if (reason === "removed") return PAIR_TEXT.removed;
  if (reason === "wrong_code") return PAIR_TEXT.peerWrongCode;
  if (reason === "timeout") return PAIR_TEXT.timedOut;
  return PAIR_TEXT.peerStopped;
}

export interface Pairing {
  id: string;
  role: "invite" | "join";
  inviter?: InviterPairing;
  joiner?: JoinerPairing;
  state: PairStatus["state"];
  error?: string;
  /** Why it failed, when the owner can act on it: the plan's device limit. */
  limit?: true;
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
  /** When another computer last showed it is inviting too (both chose Add). */
  inviteSeenAt?: number;
  /** When another computer last showed it is joining too (both chose Join). */
  joinSeenAt?: number;
  /** When a removed computer last tried to join this inviter. */
  removedJoinerAt?: number;
}

export function pairingActive(hub: RelayHub): boolean {
  const p = hub.pairing;
  return !!p && p.state !== "done" && p.state !== "failed";
}

/** How many computers the login's plan links, from its token (see the relay's README). */
function planLimit(token: string | null): number | undefined {
  if (!token) return undefined;
  const mdv = jwtClaim(token, "mdv");
  if (typeof mdv === "number" && Number.isSafeInteger(mdv) && mdv >= 1) return mdv;
  return jwtClaim(token, "plan") === "pro" ? RELAY_MAX_DEVICES : FREE_MAX_DEVICES;
}

/**
 * Say so before waiting for a new computer the relay would turn away. The stored token may be
 * from before a plan was bought, so look for a fresh one before refusing.
 */
async function checkRoom(hub: RelayHub): Promise<void> {
  const members = () => hub.chainState?.members.size ?? 1;
  let limit = planLimit(await hub.accessToken(false, hub.identity.deviceId));
  if (limit === undefined || members() < limit) return;
  try {
    limit = planLimit(await hub.renewToken()) ?? limit;
  } catch {
    // The account server is unreachable: go by what is stored.
  }
  if (members() >= limit) {
    throw new ConvenoError(RpcErrorCode.Conflict, limitText(limit), "device_limit");
  }
}

export async function pairStart(hub: RelayHub, p: IpcParams<"devices.pair">): Promise<PairStatus> {
  // The most specific reason first: removed, then a list conflict, then already linked.
  if (isRevoked(hub)) {
    throw new ConvenoError(
      RpcErrorCode.Conflict,
      'This device was removed from the device list. Run "conveno devices reset" to start over as a new device, then pair it again.',
      "device_removed",
    );
  }
  if (hub.conflict) {
    throw new ConvenoError(
      RpcErrorCode.Conflict,
      'The device list has a conflict. Run "conveno devices" and resolve it first.',
      "list_conflict",
    );
  }
  if (p.role === "join" && paired(hub)) {
    throw new ConvenoError(
      RpcErrorCode.Conflict,
      'This device is already paired. Run "conveno devices pair" here to add another device instead.',
      "already_paired",
    );
  }
  if (p.role === "invite" && hub.chainState && !hub.chainState.members.has(hub.identity.deviceId)) {
    throw new ConvenoError(RpcErrorCode.Conflict, "This device is not in its own device list.");
  }
  if (p.role === "invite") await checkRoom(hub);
  if (pairingActive(hub)) failPairing(hub, PAIR_TEXT.replaced, true, "replaced");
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
  if (hub.connState === "logged_out") {
    const detail = hub.detail ?? "Cannot pair now.";
    failPairing(hub, detail, false);
    throw new ConvenoError(RpcErrorCode.PermissionRequired, detail, "signed_out");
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
    failPairing(hub, PAIR_TEXT.timedOut, true, "timeout");
    return;
  }
  if (p.resend) sendPair(hub, p.resend.message, p.resend.to);
  // An inviter waiting for a candidate tells the other connected computers outside its list, so
  // one that chose Add too can say both are waiting. Members never hear it: two linked computers
  // may both be adding a third one.
  if (p.inviter && p.state === "waiting") {
    for (const d of candidates(hub)) sendPair(hub, { type: "invite" }, d);
  }
}

/** Connected computers outside this computer's list (active or removed): pairing candidates. */
function candidates(hub: RelayHub): DeviceId[] {
  const s = hub.chainState;
  return [...hub.online].filter(
    (d) => d !== hub.identity.deviceId && !s?.members.has(d) && !s?.revoked.has(d),
  );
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

export function failPairing(
  hub: RelayHub,
  error: string,
  notify = true,
  reason: AbortReason = "failed",
): void {
  const p = hub.pairing;
  if (!p) return;
  const pairingId = p.joiner?.pairingId ?? p.inviter?.pairingId;
  if (notify && p.peerDevice && pairingId) {
    sendPair(hub, { type: "abort", pairingId, reason }, p.peerDevice);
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
  if (from === hub.identity.deviceId) return;
  if (m.type === "invite") {
    // Another computer outside this one's list is inviting too.
    if (p.state === "waiting" && !hub.chainState?.members.has(from)) {
      if (p.inviter) p.inviteSeenAt = hub.ms();
    }
    return;
  }
  if (m.type === "abort") {
    const flowId = p.joiner?.pairingId ?? p.inviter?.pairingId;
    if (m.pairingId !== flowId || !pairingActive(hub)) return;
    // From the peer at any step; before any offer, a joiner also takes an inviter's "removed",
    // so a removed computer hears why nobody answers it. Either can only stop a pairing.
    const preOffer = !!p.joiner && p.peerDevice === undefined && m.reason === "removed";
    if (from === p.peerDevice || preOffer) {
      failPairing(hub, abortText(m.reason), false);
    }
    return;
  }
  if (p.joiner && m.type === "commit" && m.pairingId !== p.joiner.pairingId) {
    // Another computer is looking for an inviter too.
    if (p.state === "waiting") p.joinSeenAt = hub.ms();
    return;
  }
  try {
    if (p.inviter) onPairAsInviter(hub, p, p.inviter, from, m);
    else if (p.joiner) onPairAsJoiner(hub, p, p.joiner, from, m);
  } catch (e) {
    if (p.state === "done") return;
    // A message that breaks the protocol: a commitment, a signature or a list that does not
    // check out. That is what someone in between would cause, so say so.
    hub.o.host.log.note(`relay: pairing stopped: ${(e as Error).message}`);
    failPairing(hub, e instanceof CryptoError ? PAIR_TEXT.interference : PAIR_TEXT.peerStopped);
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
    if (!hub.online.has(from)) return;
    // A removed computer can never come back under its id: tell it so, instead of leaving it
    // waiting, and keep waiting here for a computer that can join.
    if (hub.chainState?.revoked.has(from)) {
      p.removedJoinerAt = hub.ms();
      sendPair(hub, { type: "abort", pairingId: m.pairingId, reason: "removed" }, from);
      return;
    }
    // A candidate is a device that is connected now and not in the list.
    if (hub.chainState?.members.has(from)) return;
    if (inv.pairingId === undefined && p.state === "waiting") {
      p.offer = inv.onCommit(m);
      p.peerDevice = from;
      sendPair(hub, p.offer, from);
    } else if (m.pairingId === inv.pairingId && from === p.peerDevice && p.offer) {
      sendPair(hub, p.offer, from);
    }
    return;
  }
  if (m.type === "invite" || from !== p.peerDevice || m.pairingId !== inv.pairingId) return;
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
  if (m.type === "invite" || m.pairingId !== j.pairingId) return;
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
      hub.o.host.log.note("relay: pairing stopped: the relay does not hold the welcome's list");
      failPairing(hub, PAIR_TEXT.interference);
      return;
    }
    if (!verifyChain(adopt).members.has(hub.identity.deviceId)) {
      hub.o.host.log.note("relay: pairing stopped: the relay's list does not include this device");
      failPairing(hub, PAIR_TEXT.interference);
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
    hub.o.host.log.note(`relay: the new device list was not stored: ${(e as Error).message}`);
    failPairing(
      hub,
      e instanceof CryptoError
        ? PAIR_TEXT.interference
        : "The relay didn't take the new list, so nothing got linked. Start again on both computers.",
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
  if (p.limit && p.state === "failed") out.reason = "device_limit";
  if (p.state === "waiting" && hub.connState !== "connected") {
    out.error = hub.detail ?? "Connecting to the relay.";
  }
  const notice = pairNotice(hub, p);
  if (notice) out.notice = notice;
  return out;
}

/** A plain hint while nobody has answered yet, or undefined. */
function pairNotice(hub: RelayHub, p: Pairing): string | undefined {
  if (p.state !== "waiting") return undefined;
  const now = hub.ms();
  const recent = (at?: number) => at !== undefined && now - at < PAIR_SIGN_MS;
  if (
    !hub.linkReady &&
    (hub.connState !== "connecting" || now - p.createdAt > PAIR_CONNECT_GRACE_MS)
  )
    return PAIR_TEXT.relayDown;
  if (p.inviter && recent(p.inviteSeenAt)) return PAIR_TEXT.bothInvite;
  if (p.joiner && recent(p.joinSeenAt)) return PAIR_TEXT.bothJoin;
  if (p.inviter && recent(p.removedJoinerAt)) return PAIR_TEXT.removedJoinerTried;
  if (now - p.createdAt >= PAIR_HINT_AFTER_MS) {
    return p.inviter ? PAIR_TEXT.stillWaitingInvite : PAIR_TEXT.stillWaitingJoin;
  }
  return undefined;
}

export function pairConfirm(hub: RelayHub, q: IpcParams<"devices.pairConfirm">): PairStatus {
  const p = hub.pairing;
  if (!p || p.id !== q.pairingId) {
    throw new ConvenoError(RpcErrorCode.NotFound, "No pairing with that id. Start one again.");
  }
  // Stopping works at every step. Once the inviter is storing the new list it cannot be undone.
  if (!q.accept) {
    if (p.state === "done" || p.state === "failed") return pairStatus(hub, q);
    if (p.finishing) throw new ConvenoError(RpcErrorCode.Conflict, PAIR_TEXT.finishing);
    failPairing(hub, PAIR_TEXT.cancelled, true, "cancelled");
    return pairStatus(hub, q);
  }
  // A code typed after the pairing ended or moved on gets where it stands, in plain words.
  if (p.state === "failed" || p.state === "done" || p.state === "waiting_peer") {
    return pairStatus(hub, q);
  }
  if (p.state !== "confirm") {
    throw new ConvenoError(
      RpcErrorCode.Conflict,
      "The other computer hasn't answered yet, so there is no code to type.",
    );
  }
  // The owner typed the code the other device shows; it must be the one this transcript gives.
  const flow = p.inviter ?? p.joiner;
  const expected = flow?.peerSas;
  if (!expected || q.code === undefined || !sasMatches(expected, q.code)) {
    // This computer's own code is a slip, not a guess: it tells nobody anything, so no try is
    // used up.
    const own = flow?.sas;
    if (own !== undefined && q.code !== undefined && sasMatches(own, q.code)) {
      return { ...pairStatus(hub, q), error: PAIR_TEXT.ownCode };
    }
    p.wrongCodes++;
    if (p.wrongCodes >= PAIR_CODE_ATTEMPTS) {
      failPairing(hub, PAIR_TEXT.tooManyWrong, true, "wrong_code");
      return pairStatus(hub, q);
    }
    return { ...pairStatus(hub, q), error: PAIR_TEXT.wrongCode(PAIR_CODE_ATTEMPTS - p.wrongCodes) };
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
