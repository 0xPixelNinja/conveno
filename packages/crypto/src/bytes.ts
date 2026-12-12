import { randomBytes as nobleRandomBytes } from "@noble/ciphers/utils.js";
import { equalBytes } from "@noble/curves/utils.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, concatBytes, hexToBytes, utf8ToBytes } from "@noble/hashes/utils.js";

export { bytesToHex, concatBytes, hexToBytes, utf8ToBytes };

/** Cryptographically secure random bytes (`crypto.getRandomValues`). */
export const randomBytes = (n: number): Uint8Array => nobleRandomBytes(n);

/** Constant-time comparison of two byte arrays. */
export const bytesEqual = (a: Uint8Array, b: Uint8Array): boolean => equalBytes(a, b);

export const sha256Bytes = (data: Uint8Array): Uint8Array => sha256(data);

const B64_RE = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

/** Standard base64 with padding. */
export function toBase64(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(s);
}

/** Strict base64 decode: standard alphabet, padding required. Throws on anything else. */
export function fromBase64(s: string, expectedLength?: number): Uint8Array {
  if (!B64_RE.test(s)) throw new CryptoError("bad_encoding", "Value is not valid base64.");
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  if (expectedLength !== undefined && out.length !== expectedLength) {
    throw new CryptoError(
      "bad_encoding",
      `Expected ${expectedLength} bytes, got ${out.length} bytes.`,
    );
  }
  return out;
}

/** Big-endian unsigned integer of `len` bytes (RFC 8017 I2OSP). */
export function i2osp(n: number, len: number): Uint8Array {
  if (!Number.isSafeInteger(n) || n < 0) throw new RangeError("i2osp: not a non-negative integer");
  const out = new Uint8Array(len);
  let v = n;
  for (let i = len - 1; i >= 0; i--) {
    out[i] = v % 256;
    v = Math.floor(v / 256);
  }
  if (v !== 0) throw new RangeError("i2osp: integer too large");
  return out;
}

/**
 * Unambiguous encoding of a list of fields for signing and hashing: each field is a 4-byte
 * big-endian length followed by its bytes. Strings are UTF-8. Two different field lists never
 * encode to the same bytes, so a signature over one cannot be replayed as a signature over another.
 */
export function encodeFields(...fields: (string | Uint8Array | number)[]): Uint8Array {
  const parts: Uint8Array[] = [];
  for (const f of fields) {
    const b = typeof f === "string" ? utf8ToBytes(f) : typeof f === "number" ? i2osp(f, 8) : f;
    parts.push(i2osp(b.length, 4), b);
  }
  return concatBytes(...parts);
}

export type CryptoErrorCode =
  | "bad_encoding"
  | "bad_signature"
  | "decrypt_failed"
  | "wrong_recipient"
  | "unknown_sender"
  | "replay"
  | "stale"
  | "bad_chain"
  | "chain_conflict"
  | "bad_pairing"
  | "bad_webauthn";

/** Every verification failure in this package. `code` is stable; `message` is for people. */
export class CryptoError extends Error {
  constructor(
    readonly code: CryptoErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "CryptoError";
  }
}
