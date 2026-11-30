import { DeviceId } from "@conveno/protocol";
import { ed25519, x25519 } from "@noble/curves/ed25519.js";
import { z } from "zod";
import { bytesToHex, encodeFields, fromBase64, sha256Bytes, toBase64 } from "./bytes.js";

/**
 * One machine's long-term keys. The Ed25519 key signs (envelope headers, relay hello, device-list
 * entries, pairing confirmation). The X25519 key receives HPKE-sealed envelopes and authenticates
 * the sender in HPKE auth mode. Two separate keys, so no key is used for two algorithms.
 */
export interface DeviceIdentity {
  deviceId: DeviceId;
  signingSecretKey: Uint8Array;
  signingPublicKey: Uint8Array;
  kxSecretKey: Uint8Array;
  kxPublicKey: Uint8Array;
}

const Key32 = z.string().regex(/^[A-Za-z0-9+/]{43}=$/, "expected 32 bytes as base64");

/** What other devices know about a device: its id, a display name and its two public keys. */
export const DevicePublic = z.object({
  deviceId: DeviceId,
  name: z.string().min(1).max(64),
  /** Ed25519 public key, base64. */
  signingKey: Key32,
  /** X25519 public key, base64. */
  kxKey: Key32,
});
export type DevicePublic = z.infer<typeof DevicePublic>;

/** On-disk form of an identity. Holds secret keys: store with mode 0600. */
export const IdentityFile = z.object({
  version: z.literal(1),
  deviceId: DeviceId,
  signingSecretKey: Key32,
  kxSecretKey: Key32,
});
export type IdentityFile = z.infer<typeof IdentityFile>;

export function generateIdentity(deviceId: DeviceId): DeviceIdentity {
  const sign = ed25519.keygen();
  const kx = x25519.keygen();
  return {
    deviceId,
    signingSecretKey: sign.secretKey,
    signingPublicKey: sign.publicKey,
    kxSecretKey: kx.secretKey,
    kxPublicKey: kx.publicKey,
  };
}

export function serializeIdentity(id: DeviceIdentity): IdentityFile {
  return {
    version: 1,
    deviceId: id.deviceId,
    signingSecretKey: toBase64(id.signingSecretKey),
    kxSecretKey: toBase64(id.kxSecretKey),
  };
}

/** Rebuild an identity from its file form; public keys are recomputed from the secret keys. */
export function parseIdentity(input: unknown): DeviceIdentity {
  const f = IdentityFile.parse(input);
  const signingSecretKey = fromBase64(f.signingSecretKey, 32);
  const kxSecretKey = fromBase64(f.kxSecretKey, 32);
  return {
    deviceId: f.deviceId,
    signingSecretKey,
    signingPublicKey: ed25519.getPublicKey(signingSecretKey),
    kxSecretKey,
    kxPublicKey: x25519.getPublicKey(kxSecretKey),
  };
}

export function publicRecord(id: DeviceIdentity, name: string): DevicePublic {
  return DevicePublic.parse({
    deviceId: id.deviceId,
    name,
    signingKey: toBase64(id.signingPublicKey),
    kxKey: toBase64(id.kxPublicKey),
  });
}

/** Canonical bytes of a device record, for signatures and transcripts. */
export function encodeDevice(d: DevicePublic): Uint8Array {
  return encodeFields("device", d.deviceId, d.name, d.signingKey, d.kxKey);
}

/**
 * A short, stable fingerprint of a device's keys (not its name), for display: the first 16 bytes
 * of SHA-256 over both public keys, as hex in groups of four.
 */
export function deviceFingerprint(d: Pick<DevicePublic, "signingKey" | "kxKey">): string {
  const h = bytesToHex(sha256Bytes(encodeFields("fingerprint", d.signingKey, d.kxKey)));
  return (h.slice(0, 32).match(/.{4}/g) as string[]).join(" ");
}

export const sign = (sk: Uint8Array, msg: Uint8Array): Uint8Array => ed25519.sign(msg, sk);

/**
 * Ed25519 verify with the strict RFC 8032 encoding rules (`zip215: false`: non-canonical point
 * encodings are refused, so signatures are not malleable). Malformed input verifies as false.
 */
export function verify(pk: Uint8Array, msg: Uint8Array, sig: Uint8Array): boolean {
  try {
    return ed25519.verify(sig, msg, pk, { zip215: false });
  } catch {
    return false;
  }
}
