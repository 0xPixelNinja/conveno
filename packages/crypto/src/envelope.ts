/**
 * Sealed envelopes between the owner's devices.
 *
 * Construction:
 * - Confidentiality and sender authentication: HPKE (RFC 9180) in auth mode with
 *   DHKEM(X25519, HKDF-SHA256), HKDF-SHA256 and ChaCha20Poly1305. The recipient's X25519 key is
 *   pkR, the sender's X25519 key is skS, a fresh ephemeral key is generated per envelope.
 *   `info` is a fixed domain string; the AAD is the canonical header, so the ciphertext is bound to
 *   its id, sender, recipient and timestamp.
 * - Signature: the sender's Ed25519 key signs the header and the ciphertext. HPKE auth mode alone
 *   is not resistant to key-compromise impersonation (RFC 9180 section 9.1.1): someone holding the
 *   recipient's X25519 secret could forge auth-mode envelopes to it. The signature closes that gap
 *   and binds every envelope to the signing key listed in the signed device list.
 * - Replay: the receiver refuses an envelope outside the accepted time window and remembers every
 *   id it accepted for longer than that window (`ReplayGuard`).
 * - List head: the header carries the hash and length of the sender's device list (`head`, `len`),
 *   signed with everything else, so two devices that talk compare the lists the relay gave them.
 */
import type { RelayEnvelope } from "@conveno/protocol";
import { RELAY_FRAME_VERSION } from "@conveno/protocol";
import {
  CryptoError,
  concatBytes,
  encodeFields,
  fromBase64,
  toBase64,
  utf8ToBytes,
} from "./bytes.js";
import { HPKE_MODE_AUTH, setupRecipient, setupSender } from "./hpke.js";
import { type DeviceIdentity, type DevicePublic, sign, verify } from "./identity.js";

const HPKE_INFO = utf8ToBytes("conveno/1 envelope");
const SIG_DOMAIN = "conveno/1 envelope-sig";

/** Envelopes older than this are refused. Matches the relay's offline-queue TTL plus slack. */
export const ENVELOPE_MAX_AGE_MS = 7 * 24 * 3_600_000 + 3_600_000;
/** Envelopes dated further in the future than this are refused (clock skew allowance). */
export const ENVELOPE_MAX_FUTURE_MS = 5 * 60_000;

type Header = Pick<
  RelayEnvelope,
  "v" | "id" | "fromDevice" | "toDevice" | "ts" | "head" | "len" | "enc"
>;

function headerBytes(h: Header): Uint8Array {
  return encodeFields(
    "conveno/1 envelope-header",
    h.v,
    h.id,
    h.fromDevice,
    h.toDevice,
    h.ts,
    h.head,
    h.len,
    h.enc,
  );
}

function signedBytes(h: Header, ciphertext: Uint8Array): Uint8Array {
  return concatBytes(encodeFields(SIG_DOMAIN), headerBytes(h), encodeFields(ciphertext));
}

/**
 * Remembers envelope ids already accepted. `has` and `add` must be durable across restarts for
 * at least ENVELOPE_MAX_AGE_MS + ENVELOPE_MAX_FUTURE_MS, or a replay after a restart would pass.
 */
export interface ReplayGuard {
  has(id: string): boolean;
  add(id: string, ts: number): void;
}

/** In-memory ReplayGuard, for tests and short-lived tools. */
export class MemoryReplayGuard implements ReplayGuard {
  private readonly seen = new Map<string, number>();
  has(id: string): boolean {
    return this.seen.has(id);
  }
  add(id: string, ts: number): void {
    this.seen.set(id, ts);
  }
  /** Forget ids whose timestamp is before `beforeMs`. */
  prune(beforeMs: number): void {
    for (const [id, ts] of this.seen) if (ts < beforeMs) this.seen.delete(id);
  }
}

export interface SealOptions {
  sender: DeviceIdentity;
  recipient: DevicePublic;
  /** A fresh MessageId (ULID). */
  id: RelayEnvelope["id"];
  plaintext: Uint8Array;
  /** Unix ms. */
  ts: number;
  /** The sender's device list: hex hash of its last entry, and its length. */
  list: { head: string; length: number };
}

export function sealEnvelope(o: SealOptions): RelayEnvelope {
  const { enc, ctx } = setupSender({
    mode: HPKE_MODE_AUTH,
    pkR: fromBase64(o.recipient.kxKey, 32),
    skS: o.sender.kxSecretKey,
    info: HPKE_INFO,
  });
  const header: Header = {
    v: RELAY_FRAME_VERSION,
    id: o.id,
    fromDevice: o.sender.deviceId,
    toDevice: o.recipient.deviceId,
    ts: o.ts,
    head: o.list.head,
    len: o.list.length,
    enc: toBase64(enc),
  };
  const ct = ctx.seal(headerBytes(header), o.plaintext);
  const sig = sign(o.sender.signingSecretKey, signedBytes(header, ct));
  return { t: "envelope", ...header, ciphertext: toBase64(ct), sig: toBase64(sig) };
}

export interface OpenOptions {
  self: DeviceIdentity;
  /** Looks up an active device of the signed device list. Unknown or revoked: undefined. */
  sender: (deviceId: string) => DevicePublic | undefined;
  replay: ReplayGuard;
  /** Unix ms. */
  now: number;
  /**
   * Record the id as seen once the envelope opens (default true). A caller that stores what the
   * envelope carries passes false and records the id itself in the same transaction, so a crash
   * in between can neither lose the message nor accept it twice.
   */
  record?: boolean;
}

/**
 * Check and decrypt an envelope. Order: recipient, sender membership, time window, replay,
 * signature, decryption. The replay check comes before the signature so a replayed envelope costs
 * a lookup, not a signature verification and a key agreement; refusing an id already seen cannot
 * hurt, since that id was accepted once. The id is recorded as seen only after decryption
 * succeeds, so a forged envelope cannot burn a real id. Throws CryptoError on every failure.
 */
export function openEnvelope(env: RelayEnvelope, o: OpenOptions): Uint8Array {
  if (env.v !== RELAY_FRAME_VERSION) {
    throw new CryptoError("bad_encoding", `Unsupported envelope version ${env.v}.`);
  }
  if (env.toDevice !== o.self.deviceId) {
    throw new CryptoError("wrong_recipient", "The envelope is addressed to another device.");
  }
  const sender = o.sender(env.fromDevice);
  if (!sender || sender.deviceId !== env.fromDevice) {
    throw new CryptoError("unknown_sender", "The sender is not in this device list.");
  }
  if (env.ts < o.now - ENVELOPE_MAX_AGE_MS || env.ts > o.now + ENVELOPE_MAX_FUTURE_MS) {
    throw new CryptoError("stale", "The envelope timestamp is outside the accepted window.");
  }
  if (o.replay.has(env.id)) throw new CryptoError("replay", "The envelope was already received.");
  const ct = fromBase64(env.ciphertext);
  const header: Header = {
    v: env.v,
    id: env.id,
    fromDevice: env.fromDevice,
    toDevice: env.toDevice,
    ts: env.ts,
    head: env.head,
    len: env.len,
    enc: env.enc,
  };
  const sigOk = verify(
    fromBase64(sender.signingKey, 32),
    signedBytes(header, ct),
    fromBase64(env.sig, 64),
  );
  if (!sigOk) throw new CryptoError("bad_signature", "The envelope signature is not valid.");
  const ctx = setupRecipient({
    mode: HPKE_MODE_AUTH,
    enc: fromBase64(env.enc, 32),
    skR: o.self.kxSecretKey,
    pkS: fromBase64(sender.kxKey, 32),
    info: HPKE_INFO,
  });
  const pt = ctx.open(headerBytes(header), ct);
  if (o.record !== false) o.replay.add(env.id, env.ts);
  return pt;
}
