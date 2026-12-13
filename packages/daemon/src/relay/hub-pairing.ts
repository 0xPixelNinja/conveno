import { ConvenoError, devicePlatform } from "@conveno/core";
import {
  type ChainEntry,
  CryptoError,
  chainHead,
  decodePairMessage,
  encodePairMessage,
  headMatches,
  NewComputerPairing,
  type PairMessage,
  verifyChain,
  webAddChallenge,
  webApproveCode,
} from "@conveno/crypto";
import {
  type DeviceId,
  type IpcParams,
  type LinkAbortReason,
  type LinkStatus,
  newMessageId,
  RELAY_FRAME_VERSION,
  RpcErrorCode,
} from "@conveno/protocol";
import type { RelayHub } from "./hub.js";
import { greet, isRevoked, setChain } from "./hub-chain.js";
import { saveIdentity } from "./hub-link.js";
import { onRequestMessage, requestsActive, requestsTick } from "./hub-requests.js";
import { endWebLink, webLinkTick, webSetupTick } from "./hub-web.js";

/** Every time limit of linking and web approval, so tests can shorten them. */
export interface LinkTimes {
  /** How often waiting links, requests and setups are looked at, and messages are resent. */
  resendMs: number;
  /** A new computer gives up when nobody answered in this long. */
  waitMs: number;
  /** Once the number shows, both yes presses must come within this long. */
  numberMs: number;
  /** After this long with nobody answering, the status carries a hint. */
  hintMs: number;
  /** A request disappears from the old computers this long after the last commit. */
  requestMs: number;
  /** A finished request stays listed this long. */
  doneKeepMs: number;
  /** An old computer ignores a new computer it refused for this long. */
  muteMs: number;
  /** Three refusals within this long mute every new computer, and raise a warning. */
  refusalWindowMs: number;
  /** How often the account service is asked about a web approval or a setup. */
  webPollMs: number;
  /** How long a computer linked from the web is held back from. */
  holdMs: number;
}

export const LINK_TIMES: LinkTimes = {
  resendMs: 2_000,
  waitMs: 10 * 60_000,
  numberMs: 3 * 60_000,
  hintMs: 20_000,
  requestMs: 10_000,
  doneKeepMs: 60_000,
  muteMs: 3_600_000,
  refusalWindowMs: 3_600_000,
  webPollMs: 3_000,
  holdMs: 3_600_000,
};

/** Connecting for longer than this while waiting counts as the relay being out of reach. */
const CONNECT_GRACE_MS = 5_000;

/**
 * What a link tells the person. The app and the CLI show these as they are, so they are plain
 * and say "computer".
 */
export const LINK_TEXT = {
  /** Only for a cryptographic check that failed: a commitment, a signature, the welcome's list. */
  interference:
    "The other computer's answer didn't check out, so linking stopped. Someone may be in between: try again on a network you trust.",
  peerStopped: "The other computer stopped linking.",
  cancelled: "Linking stopped. Nothing got linked.",
  declined: "Your other computer said no. Nothing got linked.",
  mismatchPeer: (name: string) => `${name} said the numbers don't match. Nothing got linked.`,
  mismatchOwn:
    "Nothing got linked. If the numbers were different, someone may be in between. Try again on a network you trust.",
  waitTimedOut: "Time ran out. Try again.",
  numberTimedOut: "Time ran out. Nothing got linked.",
  replaced: "A new linking attempt replaced this one.",
  signedOut: "You were signed out on this computer. Sign in, then try again.",
  removed:
    "This computer was removed from your linked computers, so it can't join as it is. Choose Start over on this computer, then try again.",
  webDeclined: "Someone said no on the web. Nothing got linked.",
  relayDown: "Can't reach the internet right now. Still trying.",
  nothingYet: "Nothing yet. Open Conveno on a computer you already use.",
  notStored: "The relay didn't take the new list, so nothing got linked. Try again.",
} as const;

export interface Linking {
  id: string;
  flow: NewComputerPairing;
  state: LinkStatus["state"];
  createdAt: number;
  /** When the number appeared. */
  numberAt?: number;
  /** The old computer whose offer this link took. */
  peer?: DeviceId;
  /** Sent again every `resendMs` until the next step arrives. */
  resend?: { to?: DeviceId; message: PairMessage };
  error?: string;
  reason?: LinkStatus["reason"];
  via?: "computer" | "web";
  /** The plan links no more computers. */
  limit?: true;
  /** State of the web path; see hub-web.ts. */
  web?: WebLink;
}

export interface WebLink {
  /** The account has web approval set up. */
  enabled: boolean;
  /** The relay head the request was posted for, or "" while it had none. */
  postedKey?: string;
  posting?: boolean;
  /** What the passkey signs. */
  request?: { seq: number; prev: string; ts: number };
  polledAt: number;
  polling?: boolean;
  /** The `join` was sent. */
  joined?: boolean;
}

export const linkingActive = (l: Linking | undefined): l is Linking =>
  !!l && l.state !== "done" && l.state !== "failed";

export function linkActive(hub: RelayHub): boolean {
  return linkingActive(hub.linking) || requestsActive(hub);
}

export function ensureTick(hub: RelayHub): void {
  if (hub.tick) return;
  hub.tick = setInterval(() => runTick(hub), hub.times.resendMs);
  hub.tick.unref();
}

/** Look at everything that waits; stops itself when nothing does. */
export function runTick(hub: RelayHub): void {
  newComputerTick(hub);
  requestsTick(hub);
  webSetupTick(hub);
  if (hub.tick && !linkActive(hub) && !hub.webSetup) {
    clearInterval(hub.tick);
    hub.tick = undefined;
  }
}

function newComputerTick(hub: RelayHub): void {
  const l = hub.linking;
  if (!linkingActive(l)) return;
  const now = hub.ms();
  if (l.peer === undefined && now - l.createdAt > hub.times.waitMs) {
    failLink(hub, LINK_TEXT.waitTimedOut, "timeout");
    return;
  }
  if (l.numberAt !== undefined && now - l.numberAt > hub.times.numberMs) {
    failLink(hub, LINK_TEXT.numberTimedOut, "timeout");
    return;
  }
  if (l.resend) sendPair(hub, l.resend.message, l.resend.to);
  webLinkTick(hub, l);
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

const inList = (hub: RelayHub) => hub.chainState?.members.has(hub.identity.deviceId) ?? false;

export async function linkStart(hub: RelayHub): Promise<LinkStatus> {
  if (isRevoked(hub)) {
    throw new ConvenoError(
      RpcErrorCode.Conflict,
      'This device was removed from the device list. Run "conveno devices reset" to start over as a new device, then link it again.',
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
  if (inList(hub)) {
    throw new ConvenoError(
      RpcErrorCode.Conflict,
      "This computer is already linked. Open Conveno on it to link another computer.",
      "already_paired",
    );
  }
  if (linkingActive(hub.linking)) failLink(hub, LINK_TEXT.replaced, "cancelled");
  saveIdentity(hub);
  const flow = new NewComputerPairing(
    hub.identity,
    hub.record(),
    devicePlatform(hub.o.platform ?? process.platform) ?? "linux",
  );
  const l: Linking = {
    id: newMessageId(),
    flow,
    state: "waiting",
    createdAt: hub.ms(),
    resend: { message: flow.commit() },
  };
  hub.linking = l;
  await hub.evaluate();
  if (hub.connState === "logged_out") {
    const detail = hub.detail ?? "Cannot link now.";
    failLink(hub, detail);
    throw new ConvenoError(RpcErrorCode.PermissionRequired, detail, "signed_out");
  }
  if (hub.connState === "device_limit") {
    l.limit = true;
    failLink(hub, hub.limitText);
    return linkStatus(hub, { linkId: l.id });
  }
  ensureTick(hub);
  runTick(hub);
  return linkStatus(hub, { linkId: l.id });
}

export function failLink(
  hub: RelayHub,
  error: string,
  send?: LinkAbortReason,
  reason?: LinkAbortReason,
): void {
  const l = hub.linking;
  if (!linkingActive(l)) return;
  if (send) sendPair(hub, { type: "abort", pairingId: l.flow.pairingId, reason: send }, l.peer);
  l.state = "failed";
  l.error = error;
  const why = reason ?? send;
  if (why) l.reason = why;
  l.resend = undefined;
  endWebLink(hub, l);
}

/** Adopt the relay's list (or the welcome's) as this computer's: it is now linked. */
export function linkDone(hub: RelayHub, l: Linking, chain: ChainEntry[], via: "computer" | "web") {
  setChain(hub, chain);
  l.state = "done";
  l.via = via;
  l.resend = undefined;
  endWebLink(hub, l);
  for (const d of hub.online) greet(hub, d);
}

export function onPair(hub: RelayHub, from: DeviceId, to: DeviceId | undefined, data: string) {
  if (to !== undefined && to !== hub.identity.deviceId) return;
  if (from === hub.identity.deviceId || hub.conflict) return;
  let m: PairMessage;
  try {
    m = decodePairMessage(data);
  } catch {
    return;
  }
  if (inList(hub)) {
    onRequestMessage(hub, from, m);
    return;
  }
  const l = hub.linking;
  if (!linkingActive(l) || m.pairingId !== l.flow.pairingId) return;
  try {
    onLinkMessage(hub, l, from, m);
  } catch (e) {
    if (l.state === "done") return;
    // A message that breaks the protocol: a commitment, a signature or a list that does not
    // check out. That is what someone in between would cause, so say so.
    hub.o.host.log.note(`relay: linking stopped: ${(e as Error).message}`);
    failLink(hub, e instanceof CryptoError ? LINK_TEXT.interference : LINK_TEXT.peerStopped);
  }
}

function abortText(l: Linking, reason: string): string {
  const name = l.flow.peer?.name ?? "The other computer";
  if (reason === "removed") return LINK_TEXT.removed;
  if (reason === "declined") return LINK_TEXT.declined;
  if (reason === "mismatch") return LINK_TEXT.mismatchPeer(name);
  if (reason === "timeout") return LINK_TEXT.numberTimedOut;
  return LINK_TEXT.peerStopped;
}

function onLinkMessage(hub: RelayHub, l: Linking, from: DeviceId, m: PairMessage): void {
  if (m.type === "offer") {
    if (l.peer !== undefined) {
      if (from !== l.peer) {
        sendPair(hub, { type: "abort", pairingId: m.pairingId, reason: "busy" }, from);
      }
      return;
    }
    if (m.device.deviceId !== from)
      throw new CryptoError("bad_pairing", "The offer is from another computer.");
    const reveal = l.flow.onOffer(m);
    l.peer = from;
    l.state = "confirm";
    l.numberAt = hub.ms();
    l.resend = { to: from, message: reveal };
    sendPair(hub, reveal, from);
  } else if (m.type === "abort") {
    // Before any offer only a connected linked computer may say "removed" or "declined"; either
    // can only stop the link.
    const early =
      l.peer === undefined &&
      (m.reason === "removed" || m.reason === "declined") &&
      hub.online.has(from);
    if (from === l.peer || early) failLink(hub, abortText(l, m.reason), undefined, m.reason);
  } else if (m.type === "welcome" && from === l.peer && l.state === "waiting_peer") {
    const { chain } = l.flow.onWelcome(m);
    // The old computer sends the welcome only after the relay accepted the list, and the relay
    // sends the list to every connection before it forwards the welcome. Take the relay's
    // version, and only if the welcome's list is part of it.
    const relay = hub.relayChain;
    const { head, length } = chainHead(chain);
    let adopt: ChainEntry[] | undefined;
    if (relay) {
      if (headMatches(relay, head, length)) adopt = relay;
    } else if (hub.relayHead?.head === head && hub.relayHead.length === length) {
      adopt = chain;
    }
    if (!adopt || !verifyChain(adopt).members.has(hub.identity.deviceId)) {
      hub.o.host.log.note("relay: linking stopped: the relay does not hold the welcome's list");
      failLink(hub, LINK_TEXT.interference);
      return;
    }
    linkDone(hub, l, adopt, "computer");
  }
}

export function linkStatus(hub: RelayHub, q: IpcParams<"devices.linkStatus">): LinkStatus {
  const l = hub.linking;
  if (!l || l.id !== q.linkId) {
    throw new ConvenoError(RpcErrorCode.NotFound, "No link with that id. Start one again.");
  }
  const out: LinkStatus = { linkId: l.id, state: l.state };
  if (l.state === "confirm" || l.state === "waiting_peer") {
    const sas = l.flow.sas;
    if (sas !== undefined) out.sas = sas;
  }
  const peer = l.flow.peer;
  if (peer && l.state !== "failed") out.peer = { deviceId: peer.deviceId, name: peer.name };
  if (l.state === "waiting") {
    if (hub.relayOnline !== undefined) out.online = hub.relayOnline;
    if (l.web?.enabled) {
      out.web = true;
      if (l.web.request) {
        out.webCode = webApproveCode(webAddChallenge({ ...l.web.request, device: hub.record() }));
      }
    }
    const notice = waitNotice(hub, l);
    if (notice) out.notice = notice;
  }
  if (l.state === "done" && l.via) out.via = l.via;
  if (l.error !== undefined) out.error = l.error;
  if (l.limit) out.reason = "device_limit";
  else if (l.state === "failed" && l.reason) out.reason = l.reason;
  return out;
}

/** A plain hint while nobody has answered yet, or undefined. */
function waitNotice(hub: RelayHub, l: Linking): string | undefined {
  const waited = hub.ms() - l.createdAt;
  if (!hub.linkReady && (hub.connState !== "connecting" || waited > CONNECT_GRACE_MS)) {
    return LINK_TEXT.relayDown;
  }
  return waited >= hub.times.hintMs ? LINK_TEXT.nothingYet : undefined;
}

export function linkAnswer(hub: RelayHub, q: IpcParams<"devices.linkAnswer">): LinkStatus {
  const l = hub.linking;
  if (!l || l.id !== q.linkId) {
    throw new ConvenoError(RpcErrorCode.NotFound, "No link with that id. Start one again.");
  }
  if (l.state === "done" || l.state === "failed") return linkStatus(hub, q);
  if (!q.accept) {
    const onNumber = l.state === "confirm";
    failLink(
      hub,
      onNumber ? LINK_TEXT.mismatchOwn : LINK_TEXT.cancelled,
      onNumber ? "mismatch" : "cancelled",
    );
    return linkStatus(hub, q);
  }
  if (l.state === "waiting_peer") return linkStatus(hub, q);
  if (l.state !== "confirm" || !l.peer) {
    throw new ConvenoError(
      RpcErrorCode.Conflict,
      "The other computer hasn't answered yet, so there is no number to check.",
    );
  }
  const confirm = l.flow.confirm();
  l.state = "waiting_peer";
  l.resend = { to: l.peer, message: confirm };
  sendPair(hub, confirm, l.peer);
  return linkStatus(hub, q);
}
