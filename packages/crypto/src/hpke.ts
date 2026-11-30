/**
 * HPKE, RFC 9180, for exactly one cipher suite:
 *
 *   KEM  0x0020 DHKEM(X25519, HKDF-SHA256)
 *   KDF  0x0001 HKDF-SHA256
 *   AEAD 0x0003 ChaCha20Poly1305
 *
 * Modes `base` (0x00) and `auth` (0x02). The primitives (X25519, HKDF, SHA-256, ChaCha20-Poly1305)
 * come from the audited @noble libraries; this file only wires them together as the RFC specifies,
 * and the tests check it against the RFC's own test vectors (Appendix A.2).
 *
 * https://www.rfc-editor.org/rfc/rfc9180.html
 */
import { chacha20poly1305 } from "@noble/ciphers/chacha.js";
import { x25519 } from "@noble/curves/ed25519.js";
import { expand, extract } from "@noble/hashes/hkdf.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { CryptoError, concatBytes, i2osp, utf8ToBytes } from "./bytes.js";

const KEM_ID = 0x0020;
const KDF_ID = 0x0001;
const AEAD_ID = 0x0003;

/** Nsecret, Nenc, Npk, Nsk for DHKEM(X25519, HKDF-SHA256); Nk, Nn for ChaCha20Poly1305. */
const N_SECRET = 32;
const N_SK = 32;
const N_K = 32;
const N_N = 12;
const N_H = 32;

export const HPKE_MODE_BASE = 0x00;
export const HPKE_MODE_AUTH = 0x02;
export type HpkeMode = typeof HPKE_MODE_BASE | typeof HPKE_MODE_AUTH;

const HPKE_V1 = utf8ToBytes("HPKE-v1");
const SUITE_KEM = concatBytes(utf8ToBytes("KEM"), i2osp(KEM_ID, 2));
const SUITE_HPKE = concatBytes(
  utf8ToBytes("HPKE"),
  i2osp(KEM_ID, 2),
  i2osp(KDF_ID, 2),
  i2osp(AEAD_ID, 2),
);
const EMPTY = new Uint8Array(0);

/** RFC 9180 section 4: LabeledExtract. */
function labeledExtract(suite: Uint8Array, salt: Uint8Array, label: string, ikm: Uint8Array) {
  return extract(sha256, concatBytes(HPKE_V1, suite, utf8ToBytes(label), ikm), salt);
}

/** RFC 9180 section 4: LabeledExpand. */
function labeledExpand(
  suite: Uint8Array,
  prk: Uint8Array,
  label: string,
  info: Uint8Array,
  len: number,
) {
  const labeledInfo = concatBytes(i2osp(len, 2), HPKE_V1, suite, utf8ToBytes(label), info);
  return expand(sha256, prk, labeledInfo, len);
}

export interface X25519KeyPair {
  secretKey: Uint8Array;
  publicKey: Uint8Array;
}

/** RFC 9180 section 7.1.3: DeriveKeyPair for X25519. */
export function deriveKeyPair(ikm: Uint8Array): X25519KeyPair {
  const dkpPrk = labeledExtract(SUITE_KEM, EMPTY, "dkp_prk", ikm);
  const secretKey = labeledExpand(SUITE_KEM, dkpPrk, "sk", EMPTY, N_SK);
  return { secretKey, publicKey: x25519.getPublicKey(secretKey) };
}

export function generateKeyPair(): X25519KeyPair {
  return x25519.keygen();
}

/**
 * X25519 with the all-zero check RFC 9180 section 7.1.4 requires. noble already refuses
 * low-order points; the explicit check documents and guarantees it.
 */
function dh(sk: Uint8Array, pk: Uint8Array): Uint8Array {
  let out: Uint8Array;
  try {
    out = x25519.getSharedSecret(sk, pk);
  } catch {
    throw new CryptoError("decrypt_failed", "Invalid X25519 public key.");
  }
  if (out.every((b) => b === 0)) {
    throw new CryptoError("decrypt_failed", "Invalid X25519 public key.");
  }
  return out;
}

function extractAndExpand(dhBytes: Uint8Array, kemContext: Uint8Array): Uint8Array {
  const eaePrk = labeledExtract(SUITE_KEM, EMPTY, "eae_prk", dhBytes);
  return labeledExpand(SUITE_KEM, eaePrk, "shared_secret", kemContext, N_SECRET);
}

/** RFC 9180 section 4.1: Encap / AuthEncap (skS given). `ephemeral` is for test vectors only. */
function encap(
  pkR: Uint8Array,
  skS: Uint8Array | undefined,
  ephemeral: X25519KeyPair = generateKeyPair(),
): { sharedSecret: Uint8Array; enc: Uint8Array } {
  const enc = ephemeral.publicKey;
  if (skS === undefined) {
    const sharedSecret = extractAndExpand(dh(ephemeral.secretKey, pkR), concatBytes(enc, pkR));
    return { sharedSecret, enc };
  }
  const pkS = x25519.getPublicKey(skS);
  const dhBytes = concatBytes(dh(ephemeral.secretKey, pkR), dh(skS, pkR));
  return { sharedSecret: extractAndExpand(dhBytes, concatBytes(enc, pkR, pkS)), enc };
}

/** RFC 9180 section 4.1: Decap / AuthDecap (pkS given). */
function decap(enc: Uint8Array, skR: Uint8Array, pkS: Uint8Array | undefined): Uint8Array {
  const pkR = x25519.getPublicKey(skR);
  if (pkS === undefined) return extractAndExpand(dh(skR, enc), concatBytes(enc, pkR));
  const dhBytes = concatBytes(dh(skR, enc), dh(skR, pkS));
  return extractAndExpand(dhBytes, concatBytes(enc, pkR, pkS));
}

export interface HpkeKeySchedule {
  key: Uint8Array;
  baseNonce: Uint8Array;
  exporterSecret: Uint8Array;
}

/** RFC 9180 section 5.1: KeySchedule, with the default (empty) PSK, as modes base and auth use. */
function keySchedule(mode: HpkeMode, sharedSecret: Uint8Array, info: Uint8Array): HpkeKeySchedule {
  const pskIdHash = labeledExtract(SUITE_HPKE, EMPTY, "psk_id_hash", EMPTY);
  const infoHash = labeledExtract(SUITE_HPKE, EMPTY, "info_hash", info);
  const context = concatBytes(Uint8Array.of(mode), pskIdHash, infoHash);
  const secret = labeledExtract(SUITE_HPKE, sharedSecret, "secret", EMPTY);
  return {
    key: labeledExpand(SUITE_HPKE, secret, "key", context, N_K),
    baseNonce: labeledExpand(SUITE_HPKE, secret, "base_nonce", context, N_N),
    exporterSecret: labeledExpand(SUITE_HPKE, secret, "exp", context, N_H),
  };
}

/** An HPKE encryption context (RFC 9180 section 5.2). Sequence numbers start at 0. */
export class HpkeContext {
  private seq = 0;

  constructor(
    readonly schedule: HpkeKeySchedule,
    readonly sharedSecret: Uint8Array,
  ) {}

  private nonce(): Uint8Array {
    const n = this.schedule.baseNonce.slice();
    const s = i2osp(this.seq, N_N);
    for (let i = 0; i < N_N; i++) n[i] = (n[i] as number) ^ (s[i] as number);
    return n;
  }

  seal(aad: Uint8Array, plaintext: Uint8Array): Uint8Array {
    const ct = chacha20poly1305(this.schedule.key, this.nonce(), aad).encrypt(plaintext);
    this.seq++;
    return ct;
  }

  open(aad: Uint8Array, ciphertext: Uint8Array): Uint8Array {
    let pt: Uint8Array;
    try {
      pt = chacha20poly1305(this.schedule.key, this.nonce(), aad).decrypt(ciphertext);
    } catch {
      throw new CryptoError("decrypt_failed", "The envelope could not be decrypted.");
    }
    this.seq++;
    return pt;
  }
}

export interface SetupSenderOptions {
  mode: HpkeMode;
  pkR: Uint8Array;
  info: Uint8Array;
  /** Sender's static secret key; required for `auth` mode. */
  skS?: Uint8Array;
  /** Fixed ephemeral key pair. Only for known-answer tests; never set it otherwise. */
  ephemeral?: X25519KeyPair;
}

/** RFC 9180 section 5.1.1 / 5.1.3: SetupBaseS / SetupAuthS. */
export function setupSender(o: SetupSenderOptions): { enc: Uint8Array; ctx: HpkeContext } {
  if (o.mode === HPKE_MODE_AUTH && o.skS === undefined) throw new Error("auth mode needs skS");
  const skS = o.mode === HPKE_MODE_AUTH ? o.skS : undefined;
  const { sharedSecret, enc } = encap(o.pkR, skS, o.ephemeral);
  return { enc, ctx: new HpkeContext(keySchedule(o.mode, sharedSecret, o.info), sharedSecret) };
}

export interface SetupRecipientOptions {
  mode: HpkeMode;
  enc: Uint8Array;
  skR: Uint8Array;
  info: Uint8Array;
  /** Sender's static public key; required for `auth` mode. */
  pkS?: Uint8Array;
}

/** RFC 9180 section 5.1.1 / 5.1.3: SetupBaseR / SetupAuthR. */
export function setupRecipient(o: SetupRecipientOptions): HpkeContext {
  if (o.mode === HPKE_MODE_AUTH && o.pkS === undefined) throw new Error("auth mode needs pkS");
  const pkS = o.mode === HPKE_MODE_AUTH ? o.pkS : undefined;
  const sharedSecret = decap(o.enc, o.skR, pkS);
  return new HpkeContext(keySchedule(o.mode, sharedSecret, o.info), sharedSecret);
}
