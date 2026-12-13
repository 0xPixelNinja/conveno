import { ConvenoError } from "@conveno/core";
import { chainHead, headMatches, openEnvelope, sealEnvelope } from "@conveno/crypto";
import {
  type BounceReason,
  type DeviceId,
  type Message,
  type MessageId,
  type MessageStatus,
  newMessageId,
  OWNER_ALIAS,
  OWNER_SESSION_ID,
  type RelayEnvelope,
  RelayPayload,
  RpcErrorCode,
  type Session,
  type SessionId,
  safeParse,
} from "@conveno/protocol";
import type { RelayHub } from "./hub.js";
import { member, setConflict } from "./hub-chain.js";
import {
  DAILY_LIMIT_TEXT,
  flushPublish,
  lastListHas,
  relayDownMessage,
  remoteSessionName,
} from "./hub-sessions.js";
import { held, onKeep } from "./hub-web.js";

/** Most messages held per device while they wait for its session list. */
const HELD_MESSAGES_PER_DEVICE = 50;

/** Ids of messages sent to other devices, so only a bounce for one of them is accepted. */
const SENT_MAX = 1_000;

const SENT_MS = 24 * 3_600_000;

/** What the sender shows for each bounce reason. Peers send only the code. */
const BOUNCE_TEXT: Record<BounceReason, string> = {
  session_gone: "the session no longer exists",
  session_offline: "the session is offline",
  mailbox_full: "the session has too many unread messages",
  unknown_sender: "the receiving device did not recognize the sending session",
  not_allowed: "this kind of message is not carried between devices",
};

type MessagePayload = Extract<RelayPayload, { type: "message" }>;

export interface SentMessage {
  fromSession: SessionId;
  toDevice: DeviceId;
  /** The session id on the other device. */
  toSession: SessionId;
  toName: string;
  /** The alias the sender knows the target by. */
  toLocal: SessionId;
  at: number;
  state: "pending" | "delivered" | "bounced";
  reason?: BounceReason;
  settledAt?: number;
}

/**
 * `ephemeral`: the relay hands it to a connected recipient and keeps nothing; one for an offline
 * recipient is dropped. Only for payloads that are resent anyway, such as session lists.
 */
export function sendPayload(
  hub: RelayHub,
  to: DeviceId,
  payload: RelayPayload,
  ephemeral = false,
): boolean {
  const recipient = member(hub, to);
  if (!recipient || !hub.chain || !hub.link || !hub.linkReady || !hub.listReceived) {
    return false;
  }
  const env = sealEnvelope({
    sender: hub.identity,
    recipient,
    id: newMessageId(),
    plaintext: new TextEncoder().encode(JSON.stringify(payload)),
    ts: hub.ms(),
    list: chainHead(hub.chain),
  });
  return hub.link.send(ephemeral ? { ...env, eph: true } : env);
}

/**
 * An envelope from another device. It is acknowledged to the relay only after it was handled:
 * a message is in a local mailbox, or stored in relay.db to wait for its sender's session list.
 */
export function onEnvelope(hub: RelayHub, env: RelayEnvelope): void {
  let pt: Uint8Array;
  try {
    pt = openEnvelope(env, {
      self: hub.identity,
      sender: (d) => member(hub, d),
      replay: hub.state,
      now: hub.ms(),
      // Recorded below, in the same relay.db transaction as what the envelope leads to.
      record: false,
    });
  } catch {
    // Unknown sender, bad signature, replay, stale: none of these can ever succeed.
    ack(hub, env);
    return;
  }
  // The sender signed the head of its list. If it does not fit ours, the relay showed the two
  // devices different lists.
  if (hub.chain && !headMatches(hub.chain, env.head, env.len)) {
    const name = hub.chainState?.members.get(env.fromDevice)?.name ?? "another device";
    setConflict(
      hub,
      "split_view",
      `${name} holds a device list (length ${env.len}) that does not match this device's.`,
      { deviceId: env.fromDevice, name, head: env.head, length: env.len },
    );
    hub.state.add(env.id, env.ts);
    ack(hub, env);
    return;
  }
  try {
    const json: unknown = JSON.parse(new TextDecoder().decode(pt));
    const r = safeParse(RelayPayload, withLegacyWaiting(json));
    // A held message and the seen id are written together. A message delivered to a mailbox
    // lands in conveno.db first; if the daemon stops before the id is recorded, the relay sends
    // the envelope again and the mailbox drops the repeat by message id.
    hub.state.atomically(() => {
      if (r.ok) onPayload(hub, env.fromDevice, r.value, env.id);
      hub.state.add(env.id, env.ts);
    });
  } catch (e) {
    hub.o.host.log.error("relay: an envelope could not be handled", e);
  }
  ack(hub, env);
}

function ack(hub: RelayHub, env: RelayEnvelope): void {
  // A relay that kept the flag did not queue the envelope, so there is nothing to acknowledge.
  if (env.eph) return;
  hub.link?.send({ t: "ack", id: env.id });
}

/**
 * A session list from a peer that still publishes needs: the need is dropped and `waiting` says
 * what is left of it.
 */
function withLegacyWaiting(json: unknown): unknown {
  const p = json as { type?: unknown; sessions?: unknown } | null;
  if (p?.type !== "sessions" || !Array.isArray(p.sessions)) return json;
  return {
    ...p,
    sessions: p.sessions.map((s: unknown) => {
      const n = (s as { needsYou?: unknown } | null)?.needsYou;
      return Array.isArray(n) && n.length > 0 ? { ...(s as object), waiting: true } : s;
    }),
  };
}

/** Mark a computer signed out, or heard from again. */
export function setSignedOut(hub: RelayHub, device: DeviceId, out: boolean): void {
  if (hub.signedOut.has(device) === out) return;
  if (out) hub.signedOut.add(device);
  else hub.signedOut.delete(device);
  hub.state.setSignedOut([...hub.signedOut]);
}

/** Tell the linked computers this one's person signed out. Queued, so one that is offline hears it later. */
export function announceSignedOut(hub: RelayHub): void {
  for (const id of hub.chainState?.members.keys() ?? []) {
    if (id !== hub.identity.deviceId) sendPayload(hub, id as DeviceId, { type: "signed_out" });
  }
}

function onPayload(hub: RelayHub, from: DeviceId, p: RelayPayload, envelopeId: string): void {
  setSignedOut(hub, from, p.type === "signed_out");
  switch (p.type) {
    case "sessions": {
      // Envelopes can arrive out of order (a queued one after a live one): keep the newest.
      const last = hub.sessionSeq.get(from);
      if (last !== undefined && p.seq <= last) return;
      hub.sessionSeq.set(from, p.seq);
      hub.remote.set(from, {
        deviceName: p.deviceName,
        sessions: p.sessions.map((s) => ({ ...s, deviceId: from })),
        receivedAt: hub.ms(),
      });
      for (const h of hub.state.held(from)) {
        hub.state.unhold(h.id);
        const r = safeParse(RelayPayload, h.payload);
        if (r.ok && r.value.type === "message") onMessage(hub, from, r.value, h.id, h.since);
      }
      return;
    }
    case "message":
      onMessage(hub, from, p, envelopeId);
      return;
    case "signed_out":
      return;
    case "keep":
      onKeep(hub, from, p.deviceId);
      return;
    case "delivered": {
      const sent = sentTo(hub, from, p);
      if (sent?.state !== "pending") return;
      sent.state = "delivered";
      sent.settledAt = hub.ms();
      return;
    }
    case "bounce": {
      const sent = sentTo(hub, from, p);
      if (sent?.state !== "pending") return;
      sent.state = "bounced";
      sent.reason = p.reason;
      sent.settledAt = hub.ms();
      const device = hub.chainState?.members.get(from)?.name ?? "another device";
      hub.o.host.notify(
        sent.fromSession,
        "message.bounced",
        `Message ${p.messageId} to session "${sent.toName}" on ${device} was not delivered: ${BOUNCE_TEXT[p.reason]}.`,
      );
      return;
    }
  }
}

/** The message this device sent to that device and session, for a bounce or delivery notice. */
function sentTo(
  hub: RelayHub,
  from: DeviceId,
  p: { messageId: MessageId; toSession: SessionId; fromSession: SessionId },
): SentMessage | undefined {
  const sent = hub.sent.get(p.messageId);
  return sent &&
    sent.toDevice === from &&
    sent.toSession === p.toSession &&
    sent.fromSession === p.fromSession
    ? sent
    : undefined;
}

/** How far messages `from` sent to sessions on other devices got. */
export function sentStatuses(
  hub: RelayHub,
  from: SessionId,
  ids: readonly MessageId[],
): MessageStatus[] {
  const out: MessageStatus[] = [];
  for (const id of ids) {
    const m = hub.sent.get(id);
    if (m?.fromSession !== from) continue;
    const base = { id, to: m.toLocal, at: new Date(m.settledAt ?? m.at).toISOString() };
    out.push(
      m.state === "delivered"
        ? { ...base, state: "delivered" }
        : m.state === "bounced" && m.reason
          ? { ...base, state: "refused", detail: BOUNCE_TEXT[m.reason] }
          : { ...base, state: "held", detail: "sent to the other computer, no answer yet" },
    );
  }
  return out;
}

/**
 * A message from a session on another device. It is delivered only when `from` is one of the
 * sessions that device publishes, and it is shown with a local alias id and the name
 * `<device>:<session>`, with the device name from the signed list, whatever the sender put in
 * the message. One from a session the device's list does not have yet (a new session's list
 * follows its first message) is stored durably and waits for the next list, up to
 * `heldMessageMs`.
 */
function onMessage(
  hub: RelayHub,
  from: DeviceId,
  p: MessagePayload,
  id: string,
  since = hub.ms(),
): void {
  // A computer linked from the web is not heard until its hour is over or someone said Keep it.
  if (held(hub, from)) {
    bounce(hub, from, p, "not_allowed");
    return;
  }
  const r = hub.remote.get(from);
  // The owner (the user, typing on a paired device) is the same person on every paired device.
  // The envelope is signed by a device in the verified device list (openEnvelope), so a device
  // outside the pairing cannot reach this point.
  const isOwner = p.message.from === OWNER_SESSION_ID;
  const sender = isOwner ? undefined : r?.sessions.find((s) => s.id === p.message.from);
  if (!r || (!isOwner && !sender)) {
    if (hub.state.heldCount(from) >= HELD_MESSAGES_PER_DEVICE) {
      bounce(hub, from, p, "unknown_sender");
      return;
    }
    hub.state.hold(id, from, p, since);
    return;
  }
  if (p.message.kind === "system") {
    bounce(hub, from, p, "not_allowed");
    return;
  }
  const device = hub.chainState?.members.get(from)?.name ?? r.deviceName;
  const { fromCli: _c, ...rest } = p.message;
  const message = (
    sender
      ? {
          ...p.message,
          from: hub.state.alias(from, sender.id),
          to: p.toSession,
          fromName: remoteSessionName(sender.name, device),
          fromCli: sender.cli,
        }
      : {
          ...rest,
          from: OWNER_SESSION_ID,
          to: p.toSession,
          fromName: remoteSessionName(OWNER_ALIAS, device),
        }
  ) as Message;
  const reason = hub.o.host.deliverLocal(message, p.toSession, p.hops ?? 0);
  if (reason !== undefined) bounce(hub, from, p, reason);
  else {
    sendPayload(hub, from, {
      type: "delivered",
      messageId: p.message.id,
      toSession: p.toSession,
      fromSession: p.message.from,
    });
  }
}

function bounce(hub: RelayHub, to: DeviceId, p: MessagePayload, reason: BounceReason): void {
  sendPayload(hub, to, {
    type: "bounce",
    messageId: p.message.id,
    toSession: p.toSession,
    fromSession: p.message.from,
    reason,
  });
}

export function expireHeld(hub: RelayHub): void {
  const now = hub.ms();
  for (const h of hub.state.held()) {
    if (now - h.since <= hub.heldMessageMs) continue;
    hub.state.unhold(h.id);
    const r = safeParse(RelayPayload, h.payload);
    if (r.ok && r.value.type === "message") bounce(hub, h.from, r.value, "unknown_sender");
  }
  for (const [id, m] of hub.sent) if (now - m.at > SENT_MS) hub.sent.delete(id);
}

/** Send a message to a session on another device. Throws when that cannot be done now. */
export function sendRemote(hub: RelayHub, target: Session, message: Message, hops = 0): void {
  if (hub.conflict) {
    throw new ConvenoError(
      RpcErrorCode.Conflict,
      'The device list has a conflict, so nothing is sent to other devices. Run "conveno devices".',
      "list_conflict",
    );
  }
  if (hub.ms() < hub.dailyLimitUntil) {
    throw new ConvenoError(RpcErrorCode.LimitExceeded, DAILY_LIMIT_TEXT, "daily_limit");
  }
  const real = hub.state.unalias(target.id);
  if (!real) throw new ConvenoError(RpcErrorCode.NotFound, `No session "${target.name}".`);
  // The receiver checks the sender against the last list it got, which has to land first.
  if (message.from !== OWNER_SESSION_ID && !lastListHas(hub, message.from)) flushPublish(hub);
  const ok = sendPayload(hub, real.device, {
    type: "message",
    toSession: real.remote,
    message,
    ...(hops > 0 ? { hops } : {}),
  });
  if (!ok) {
    throw new ConvenoError(
      RpcErrorCode.NotFound,
      relayDownMessage(target.deviceName ?? "that computer"),
      "relay_offline",
    );
  }
  hub.sent.set(message.id, {
    fromSession: message.from,
    toDevice: real.device,
    toSession: real.remote,
    toName: target.name,
    toLocal: target.id,
    at: hub.ms(),
    state: "pending",
  });
  if (hub.sent.size > SENT_MAX) {
    const oldest = hub.sent.keys().next().value;
    if (oldest !== undefined) hub.sent.delete(oldest);
  }
}
