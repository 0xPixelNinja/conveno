import { z } from "zod";
import { DeviceId, MessageId, SessionId } from "./ids.js";
import { Message } from "./message.js";
import { Base64, SessionName } from "./primitives.js";
import { Session } from "./session.js";
import { RELAY_FRAME_VERSION } from "./version.js";

/** Max base64 length of an envelope ciphertext (~384 KiB of sealed payload). */
export const RELAY_CIPHERTEXT_MAX_CHARS = 512 * 1024;
/** Max base64 length of a pairing frame's data. Pairing messages hold public keys and nonces only. */
export const RELAY_PAIR_DATA_MAX_CHARS = 16 * 1024;
/** Most device ids a `ready` frame lists. */
export const RELAY_MAX_DEVICES = 64;
/**
 * How many computers a free account links. The account service sends the limit that applies in
 * the access token's `mdv` claim; a token without it gets this for `free` and
 * `RELAY_MAX_DEVICES` for `pro`.
 */
export const FREE_MAX_DEVICES = 2;
/** Most entries a device list may have (256 adds, each revoked at most once, 256 renames). */
export const RELAY_MAX_LIST_ENTRIES = 768;

const v = z.literal(RELAY_FRAME_VERSION);
/** Unix epoch milliseconds. */
const ts = z.number().int().nonnegative();
/** Base64 of exactly `n` bytes (padding fixes the length, the last character fixes the unused bits). */
const b64Bytes = (n: number) => {
  const full = Math.floor(n / 3) * 4;
  const tail =
    n % 3 === 0
      ? ""
      : n % 3 === 1
        ? "[A-Za-z0-9+/][AQgw]=="
        : "[A-Za-z0-9+/]{2}[AEIMQUYcgkosw048]=";
  return z
    .string()
    .regex(new RegExp(`^[A-Za-z0-9+/]{${full}}${tail}$`), `expected ${n} bytes as base64`);
};
/** A 32-byte public key (Ed25519 or X25519), base64. */
export const RelayKey32 = b64Bytes(32);
/** A 64-byte Ed25519 signature, base64. */
export const RelaySig = b64Bytes(64);

/** Relay to device, first frame: a fresh nonce the device signs in `hello`. */
export const RelayChallenge = z.object({ t: z.literal("challenge"), v, nonce: b64Bytes(32) });

/** What sent a `hello`: the program and its version. Not signed; the relay only reads it. */
export const RelayClientInfo = z.object({
  name: z.string().min(1).max(64),
  version: z.string().min(1).max(64),
});
export type RelayClientInfo = z.infer<typeof RelayClientInfo>;

/**
 * Device to relay, answering `challenge`: proves the device owns `signingKey`. The relay binds a
 * device id to the first signing key it sees for it (per account) and refuses a different key.
 * `client` is optional, and the relay accepts a hello without it (it may then refuse the version).
 */
export const RelayHello = z.object({
  t: z.literal("hello"),
  v,
  deviceId: DeviceId,
  /** Ed25519 public key, base64. */
  signingKey: RelayKey32,
  /** Ed25519 signature over the canonical hello bytes (PROTOCOL.md section 6.2). */
  sig: RelaySig,
  client: RelayClientInfo.optional(),
});

/** Relay to device after a good `hello`. `online` lists the account's other connected devices. */
export const RelayReady = z.object({
  t: z.literal("ready"),
  v,
  deviceId: DeviceId,
  online: z.array(DeviceId).max(RELAY_MAX_DEVICES),
});

/** Relay to device: another device of the account connected or went away. */
export const RelayPresence = z.object({
  t: z.literal("presence"),
  v,
  deviceId: DeviceId,
  online: z.boolean(),
});

/**
 * An end-to-end encrypted message addressed to one device. The relay never sees plaintext.
 * `enc` is the HPKE encapsulated key; `ciphertext` is the HPKE (auth mode) output; `sig` is the
 * sender's Ed25519 signature over the header and ciphertext. See PROTOCOL.md section 6.3.
 */
export const RelayEnvelope = z.object({
  t: z.literal("envelope"),
  v,
  id: MessageId,
  fromDevice: DeviceId,
  toDevice: DeviceId,
  ts,
  /** The sender's device list: hex SHA-256 of its last entry, and its length. Signed. */
  head: z.string().regex(/^[0-9a-f]{64}$/),
  len: z.number().int().min(1).max(RELAY_MAX_LIST_ENTRIES),
  enc: RelayKey32,
  ciphertext: Base64.min(1).max(RELAY_CIPHERTEXT_MAX_CHARS),
  sig: RelaySig,
  /**
   * Not signed. The relay sends it only to a connected recipient and never stores it; for one
   * that is offline it is dropped. The recipient does not ack it. An older relay ignores the
   * field and queues the envelope as usual.
   */
  eph: z.literal(true).optional(),
});

/** Device to relay: the envelope is processed; the relay drops it from the queue. */
export const RelayAck = z.object({ t: z.literal("ack"), id: MessageId });

/**
 * A pairing message, forwarded live (never queued) to `toDevice`, or to every other connected
 * device of the account when `toDevice` is absent. `data` is opaque to the relay.
 */
export const RelayPair = z.object({
  t: z.literal("pair"),
  v,
  fromDevice: DeviceId,
  toDevice: DeviceId.optional(),
  data: Base64.min(1).max(RELAY_PAIR_DATA_MAX_CHARS),
});

/**
 * The account's signed device list (PROTOCOL.md section 6.4). Device to relay: publish a new
 * version, which the relay stores only if it verifies and strictly extends the stored one.
 * Relay to device: sent after `ready` and to every connected device whenever the list changes.
 * An active member gets the whole list (`chain`; empty when the account has none). Any other
 * device gets `chain: []` with only the stored list's `head` and `length`, which is all a new
 * computer needs to check the list an old one sends it, plus `online`, the number of active
 * members connected. The entries are checked by @conveno/crypto.
 */
export const RelayList = z.object({
  t: z.literal("list"),
  v,
  chain: z.array(z.unknown()).max(RELAY_MAX_LIST_ENTRIES),
  head: z
    .string()
    .regex(/^[0-9a-f]{64}$/)
    .optional(),
  length: z.number().int().min(1).max(RELAY_MAX_LIST_ENTRIES).optional(),
  /** To a device outside the list only: how many active members are connected. */
  online: z.number().int().min(0).max(RELAY_MAX_DEVICES).optional(),
});

/**
 * A device outside the list asks to be added with an entry a web approval signed (PROTOCOL.md
 * section 6.4). The relay checks the entry, and if it extends the stored list stores it as
 * `list` would. `entry` is a device list entry, checked by @conveno/crypto.
 */
export const RelayJoin = z.object({
  t: z.literal("join"),
  v,
  entry: z.record(z.string(), z.unknown()),
});

export const RelayError = z.object({
  t: z.literal("error"),
  code: z.string().min(1).max(64),
  message: z.string().max(1_000),
  /** With `upgrade_required`: the oldest client version the relay accepts. */
  minVersion: z.string().min(1).max(64).optional(),
  /** With `device_limit`: how many computers the account may link. */
  maxDevices: z.number().int().min(1).max(RELAY_MAX_DEVICES).optional(),
  /** With `list_rejected`: a short token for why (see {@link RELAY_LIST_REJECT_REASONS}). */
  reason: z.string().min(1).max(64).optional(),
});

/**
 * Tokens of `list_rejected`'s `reason`. `stale`: the stored list moved on, so a `join` entry no
 * longer extends it; the sender builds it again. `invalid`: the list or entry does not verify.
 * `not_allowed`: the sender may not publish or join (not a member, revoked, wrong id or key).
 */
export const RELAY_LIST_REJECT_REASONS = ["stale", "invalid", "not_allowed"] as const;

export const RelayFrame = z.discriminatedUnion("t", [
  RelayChallenge,
  RelayHello,
  RelayReady,
  RelayPresence,
  RelayEnvelope,
  RelayAck,
  RelayPair,
  RelayList,
  RelayJoin,
  RelayError,
]);
export type RelayFrame = z.infer<typeof RelayFrame>;
export type RelayChallenge = z.infer<typeof RelayChallenge>;
export type RelayHello = z.infer<typeof RelayHello>;
export type RelayReady = z.infer<typeof RelayReady>;
export type RelayPresence = z.infer<typeof RelayPresence>;
export type RelayEnvelope = z.infer<typeof RelayEnvelope>;
export type RelayAck = z.infer<typeof RelayAck>;
export type RelayPair = z.infer<typeof RelayPair>;
export type RelayList = z.infer<typeof RelayList>;
export type RelayJoin = z.infer<typeof RelayJoin>;
export type RelayError = z.infer<typeof RelayError>;

/**
 * Error codes the relay sends in `error` frames and as HTTP status bodies before the upgrade.
 * Stable strings: clients branch on them.
 */
export const RELAY_ERROR_CODES = [
  "unauthorized",
  "token_expired",
  /** No longer sent: a free account connects, up to its device limit. Older relays sent it. */
  "plan_required",
  "bad_frame",
  "bad_hello",
  "device_key_mismatch",
  "not_ready",
  "wrong_sender",
  "rate_limited",
  "queue_full",
  "too_large",
  "unknown_device",
  "too_many_devices",
  /** A free account sent its day's envelopes; the cap resets at midnight UTC. */
  "daily_limit",
  /**
   * The account's plan links fewer computers than this one would make. The frame's `maxDevices`
   * says how many. Existing computers keep working; only a new one is refused.
   */
  "device_limit",
  /** The stored device list revokes this device. */
  "device_revoked",
  /** The access token's `did` is not the device id in `hello`. */
  "device_mismatch",
  /** The sender or recipient is not an active member of the stored device list. */
  "not_member",
  /** A published list or joined entry does not verify or does not strictly extend the stored one. */
  "list_rejected",
  /**
   * The client is older than the relay accepts (its hello's `client.version` is below the
   * minimum, or missing). The frame's `minVersion` names the minimum. Retrying cannot help.
   */
  "upgrade_required",
  /** The relay failed while handling a frame. Nothing was stored. */
  "internal",
] as const;
export type RelayErrorCode = (typeof RELAY_ERROR_CODES)[number];

/* ---------- sealed payloads (inside an envelope's ciphertext) ---------- */

export const RELAY_MAX_PUBLISHED_SESSIONS = 200;

/**
 * A session as published to the owner's other devices. Process ids stay on their machine, and so
 * do needs: only `waiting` says the session waits for the person there.
 */
export const PublishedSession = Session.omit({
  pid: true,
  hostPid: true,
  hostPids: true,
  nativeId: true,
  needsYou: true,
  startedByName: true,
  waitingForYou: true,
}).extend({
  name: SessionName,
  /** It waits for the person on its own computer. Nothing about the question is sent. */
  waiting: z.literal(true).optional(),
});
export type PublishedSession = z.infer<typeof PublishedSession>;

/**
 * Why a device could not deliver a message, as a fixed code: the sender shows its own text for
 * each, so a peer cannot put words into a system message.
 */
export const BOUNCE_REASONS = [
  "session_gone",
  "session_offline",
  "mailbox_full",
  "unknown_sender",
  "not_allowed",
] as const;
export type BounceReason = (typeof BOUNCE_REASONS)[number];

export const RelayPayload = z.discriminatedUnion("type", [
  /** The sender's full list of live sessions; replaces what the recipient had for that device. */
  z.object({
    type: z.literal("sessions"),
    deviceName: z.string().min(1).max(64),
    /** Grows with every publish from this device; a receiver drops one not above the last. */
    seq: z.number().int().nonnegative(),
    sessions: z.array(PublishedSession).max(RELAY_MAX_PUBLISHED_SESSIONS),
  }),
  /** A session-to-session message for one of the recipient device's sessions. */
  // `hops`: automatic turns behind the message on the sending device, so the wake limit holds
  // across devices. Absent from older daemons: 0.
  z.object({
    type: z.literal("message"),
    toSession: SessionId,
    message: Message,
    hops: z.number().int().min(0).max(1_000).optional(),
  }),
  /** The sender's person signed out there. Peers show it quietly until it sends anything again. */
  z.object({ type: z.literal("signed_out") }),
  /** A linked computer ends the hold on a computer that was linked from the web. */
  z.object({ type: z.literal("keep"), deviceId: DeviceId }),
  /** A message the recipient device put in a session's mailbox. */
  z.object({
    type: z.literal("delivered"),
    messageId: MessageId,
    toSession: SessionId,
    fromSession: SessionId,
  }),
  /** A message the recipient device could not deliver. */
  z.object({
    type: z.literal("bounce"),
    messageId: MessageId,
    toSession: SessionId,
    fromSession: SessionId,
    reason: z.enum(BOUNCE_REASONS),
  }),
]);
export type RelayPayload = z.infer<typeof RelayPayload>;
