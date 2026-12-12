import { ConvenoError, jwtClaim } from "@conveno/core";
import { CryptoError, OldComputerPairing, type PairMessage } from "@conveno/crypto";
import {
  type DeviceId,
  FREE_MAX_DEVICES,
  type IpcParams,
  type IpcResult,
  type LinkAbortReason,
  type LinkRequest,
  RELAY_MAX_DEVICES,
  RpcErrorCode,
} from "@conveno/protocol";
import type { RelayHub } from "./hub.js";
import { limitText } from "./hub-account.js";
import { publishList } from "./hub-chain.js";
import { ensureTick, LINK_TEXT, sendPair } from "./hub-pairing.js";
import { publishTo } from "./hub-sessions.js";
import { sanitizeName } from "./hub-status.js";

/** A commit can make a computer renew its token at most this often. */
const RENEW_EVERY_MS = 60_000;

/** What an old computer tells the person about a request. Plain, and says "computer". */
const REQUEST_TEXT = {
  stopped: (name: string) => `${name} stopped linking.`,
  gone: (name: string) => `${name} stopped asking.`,
  mismatch: (name: string) => `${name} said the numbers don't match. Nothing got linked.`,
  refused: (name: string) =>
    `Nothing got linked. This computer won't ask about ${name} for an hour.`,
  taken: (name: string) => `${name} is being checked on another computer.`,
} as const;

/** Refusals of any new computers within the window that mute them all and raise the warning. */
const WARN_AFTER_REFUSALS = 3;

export interface Request {
  id: string;
  deviceId: DeviceId;
  flow: OldComputerPairing;
  name: string;
  platform?: LinkRequest["platform"];
  since: number;
  lastCommitAt: number;
  state: LinkRequest["state"];
  error?: string;
  warning?: true;
  reason?: LinkRequest["reason"];
  offer?: PairMessage;
  welcome?: PairMessage;
  /** When the offer went out, then when the number appeared. */
  numberAt?: number;
  /** This person said Yes on the number. */
  localConfirmed: boolean;
  finishing?: boolean;
  endedAt?: number;
}

const ended = (r: Request) => r.state === "done" || r.state === "failed" || r.state === "taken";

export function requestsActive(hub: RelayHub): boolean {
  for (const r of hub.inbox.values()) if (!ended(r)) return true;
  return false;
}

function view(r: Request): LinkRequest {
  const out: LinkRequest = {
    requestId: r.id,
    deviceId: r.deviceId,
    name: r.name,
    since: new Date(r.since).toISOString(),
    state: r.state,
  };
  if (r.platform) out.platform = r.platform;
  if (r.state === "confirm" || r.state === "waiting_peer") {
    const sas = r.flow.sas;
    if (sas !== undefined) out.sas = sas;
  }
  if (r.error !== undefined) out.error = r.error;
  if (r.warning) out.warning = true;
  if (r.reason) out.reason = r.reason;
  return out;
}

const changed = (hub: RelayHub, r: Request) => hub.o.host.requestChanged?.(view(r));

export function requests(hub: RelayHub): IpcResult<"devices.requests"> {
  return { requests: [...hub.inbox.values()].sort((a, b) => a.since - b.since).map(view) };
}

/** How many computers the login's plan links, from its token (see the relay's README). */
function planLimit(token: string | null): number | undefined {
  if (!token) return undefined;
  const mdv = jwtClaim(token, "mdv");
  if (typeof mdv === "number" && Number.isSafeInteger(mdv) && mdv >= 1) return mdv;
  return jwtClaim(token, "plan") === "pro" ? RELAY_MAX_DEVICES : FREE_MAX_DEVICES;
}

/**
 * The plan's limit text when the relay would turn another computer away, else undefined. The
 * stored token may be from before a plan was bought, so look for a fresh one before refusing.
 */
async function roomText(hub: RelayHub): Promise<string | undefined> {
  const members = () => hub.chainState?.members.size ?? 1;
  let limit = planLimit(await hub.accessToken(false, hub.identity.deviceId));
  if (limit === undefined || members() < limit) return undefined;
  const now = hub.ms();
  if (now - hub.roomRenewAt >= RENEW_EVERY_MS) {
    hub.roomRenewAt = now;
    try {
      limit = planLimit(await hub.renewToken()) ?? limit;
    } catch {
      // The account server is unreachable: go by what is stored.
    }
  }
  return members() >= limit ? limitText(limit) : undefined;
}

function end(hub: RelayHub, r: Request, state: "done" | "failed" | "taken"): void {
  r.state = state;
  r.endedAt = hub.ms();
  changed(hub, r);
}

function failRequest(
  hub: RelayHub,
  r: Request,
  error: string,
  o: { send?: LinkAbortReason; reason?: LinkAbortReason | "device_limit" } = {},
): void {
  if (ended(r)) return;
  if (o.send) sendPair(hub, { type: "abort", pairingId: r.id, reason: o.send }, r.deviceId);
  r.error = error;
  const why = o.reason ?? o.send;
  if (why) r.reason = why;
  end(hub, r, "failed");
}

/** A Not me or No: refuse the new computer, mute it, and on the third refusal mute them all. */
function refuse(hub: RelayHub, r: Request, send: LinkAbortReason): void {
  const now = hub.ms();
  const n = hub.state.refuse(r.deviceId, now, hub.times.refusalWindowMs);
  if (n >= WARN_AFTER_REFUSALS) {
    hub.state.muteAll(now + hub.times.muteMs);
    r.warning = true;
  }
  failRequest(hub, r, REQUEST_TEXT.refused(r.name), { send });
}

/** A message for an old computer: a new computer's commit, or a step of a request. */
export function onRequestMessage(hub: RelayHub, from: DeviceId, m: PairMessage): void {
  if (m.type === "commit") {
    onCommit(hub, from, m);
    return;
  }
  const r = hub.inbox.get(m.pairingId);
  if (!r || r.deviceId !== from) return;
  try {
    onStep(hub, r, m);
  } catch (e) {
    if (r.state === "done") return;
    hub.o.host.log.note(`relay: linking stopped: ${(e as Error).message}`);
    failRequest(hub, r, e instanceof CryptoError ? LINK_TEXT.interference : LINK_TEXT.peerStopped, {
      send: "failed",
    });
  }
}

function onCommit(
  hub: RelayHub,
  from: DeviceId,
  m: Extract<PairMessage, { type: "commit" }>,
): void {
  const s = hub.chainState;
  if (!s || !hub.online.has(from) || s.members.has(from)) return;
  // A removed computer can never come back under its id: tell it so.
  if (s.revoked.has(from)) {
    sendPair(hub, { type: "abort", pairingId: m.pairingId, reason: "removed" }, from);
    return;
  }
  const now = hub.ms();
  const known = hub.inbox.get(m.pairingId);
  if (known) {
    if (known.deviceId !== from) return;
    if (known.state === "new") known.lastCommitAt = now;
    else if (known.state === "checking" && known.offer) sendPair(hub, known.offer, from);
    return;
  }
  if (hub.state.muted(from, now, hub.times.muteMs) || now < hub.state.mutedAllUntil()) return;
  const flow = new OldComputerPairing(hub.identity, hub.record());
  flow.onCommit(m);
  // A new attempt of the same computer replaces its unanswered one.
  for (const [id, old] of hub.inbox) {
    if (old.deviceId === from && old.state === "new") hub.inbox.delete(id);
  }
  const name = sanitizeName(m.hint.name);
  const r: Request = {
    id: m.pairingId,
    deviceId: from,
    flow,
    name,
    platform: m.hint.platform,
    since: now,
    lastCommitAt: now,
    state: "new",
    localConfirmed: false,
  };
  hub.inbox.set(r.id, r);
  ensureTick(hub);
  changed(hub, r);
  if (!hub.o.host.hasSubscriber?.()) {
    hub.systemNotify({
      title: "Conveno",
      body: `${name} wants to link to your computers. Open Conveno to check it.`,
      key: `link:${from}`,
    });
  }
  void roomText(hub).then((text) => {
    if (text && r.state === "new") failRequest(hub, r, text, { reason: "device_limit" });
  });
}

function onStep(hub: RelayHub, r: Request, m: PairMessage): void {
  if (m.type === "abort") {
    if (ended(r)) return;
    if (m.reason === "busy") {
      r.error = REQUEST_TEXT.taken(r.name);
      end(hub, r, "taken");
    } else if (m.reason === "mismatch") {
      failRequest(hub, r, REQUEST_TEXT.mismatch(r.name), { reason: "mismatch" });
    } else if (m.reason === "timeout") {
      failRequest(hub, r, LINK_TEXT.numberTimedOut, { reason: "timeout" });
    } else {
      failRequest(hub, r, REQUEST_TEXT.stopped(r.name), { reason: m.reason });
    }
  } else if (m.type === "reveal") {
    if (r.state !== "checking") return;
    if (m.device.deviceId !== r.deviceId) {
      throw new CryptoError("bad_pairing", "The reveal is from another computer.");
    }
    r.flow.onReveal(m);
    r.state = "confirm";
    r.numberAt = hub.ms();
    changed(hub, r);
  } else if (m.type === "confirm") {
    if (r.state === "done" && r.welcome) {
      sendPair(hub, r.welcome, r.deviceId);
      return;
    }
    if (r.flow.newHasConfirmed || (r.state !== "confirm" && r.state !== "waiting_peer")) return;
    r.flow.onConfirm(m);
    if (r.localConfirmed) void finishRequest(hub, r);
  }
}

/** The person said Yes here and the new computer did too: add it, then send its welcome. */
async function finishRequest(hub: RelayHub, r: Request): Promise<void> {
  if (r.finishing || r.state === "done") return;
  r.finishing = true;
  r.state = "waiting_peer";
  try {
    const { chain, message } = r.flow.welcome(hub.chain, hub.ms());
    await publishList(hub, chain);
    r.welcome = message;
    sendPair(hub, message, r.deviceId);
    if (hub.online.has(r.deviceId)) publishTo(hub, r.deviceId);
    end(hub, r, "done");
  } catch (e) {
    hub.o.host.log.note(`relay: the new device list was not stored: ${(e as Error).message}`);
    failRequest(hub, r, e instanceof CryptoError ? LINK_TEXT.interference : LINK_TEXT.notStored);
  } finally {
    r.finishing = false;
  }
}

export async function requestAnswer(
  hub: RelayHub,
  p: IpcParams<"devices.requestAnswer">,
): Promise<IpcResult<"devices.requestAnswer">> {
  const r = hub.inbox.get(p.requestId);
  if (!r) {
    throw new ConvenoError(RpcErrorCode.NotFound, "No request with that id. It may have ended.");
  }
  const wrongStep = () =>
    new ConvenoError(RpcErrorCode.Conflict, "That answer doesn't fit where this request is.");
  if (p.answer === "check" || p.answer === "notme") {
    if (r.state !== "new") throw wrongStep();
    if (p.answer === "notme") {
      refuse(hub, r, "declined");
      return view(r);
    }
    const full = await roomText(hub);
    if (r.state !== "new") throw wrongStep();
    if (full) {
      failRequest(hub, r, full, { reason: "device_limit" });
      return view(r);
    }
    r.offer = r.flow.offer(hub.chain);
    r.state = "checking";
    r.numberAt = hub.ms();
    sendPair(hub, r.offer, r.deviceId);
    changed(hub, r);
    return view(r);
  }
  if (ended(r)) return view(r);
  if (p.answer === "yes") {
    if (r.state === "waiting_peer") return view(r);
    if (r.state !== "confirm") throw wrongStep();
    r.localConfirmed = true;
    if (r.flow.newHasConfirmed) void finishRequest(hub, r);
    else r.state = "waiting_peer";
    changed(hub, r);
    return view(r);
  }
  if ((r.state !== "confirm" && r.state !== "waiting_peer") || r.finishing) throw wrongStep();
  refuse(hub, r, "mismatch");
  return view(r);
}

/** Drop requests whose new computer stopped asking, time out numbers, forget finished ones. */
export function requestsTick(hub: RelayHub): void {
  const now = hub.ms();
  for (const [id, r] of hub.inbox) {
    if (ended(r)) {
      if (r.endedAt !== undefined && now - r.endedAt > hub.times.doneKeepMs) hub.inbox.delete(id);
    } else if (r.state === "new") {
      if (now - r.lastCommitAt > hub.times.requestMs) {
        failRequest(hub, r, REQUEST_TEXT.gone(r.name));
        hub.inbox.delete(id);
      }
    } else if (!r.finishing && r.numberAt !== undefined && now - r.numberAt > hub.times.numberMs) {
      failRequest(hub, r, LINK_TEXT.numberTimedOut, { send: "timeout" });
    }
  }
}
