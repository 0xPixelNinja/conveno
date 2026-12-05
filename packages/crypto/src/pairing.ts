/**
 * Device pairing with a short authentication string (SAS).
 *
 * The relay carries the pairing messages, so it must be assumed to be an active attacker. The
 * protocol is the commit-then-reveal SAS exchange used by ZRTP (RFC 6189 section 4.4.1) and
 * Bluetooth numeric comparison: the joiner commits to its key record and nonce before it sees
 * the inviter's, so a man in the middle has to fix its own values before it can learn the other
 * side's, and gets one guess at an 8-digit SAS (probability 1e-8).
 *
 * Two 8-digit codes come from the one transcript hash: the inviter shows one, the joiner the
 * other, and the owner types each device's code into the other device, which checks it. A device
 * never asks for the code it shows, so the owner has to read the other screen; a "yes" typed out
 * of habit cannot confirm a pairing. With a man in the middle the two sides hold different
 * transcripts, so each side's check fails except with probability 1e-8.
 *
 *   joiner  -> all : commit   { pairingId, commit = H(pairingId, joinerRecord, nJ) }
 *   inviter -> J   : offer    { pairingId, inviterRecord, nI }
 *   joiner  -> I   : reveal   { pairingId, joinerRecord, nJ }       both now show their code
 *   joiner  -> I   : confirm  { pairingId, sig_J(transcript) }      after the owner confirms on J
 *   inviter -> J   : welcome  { pairingId, chain + add(joiner) signed by I }  after confirming on I
 *
 * Key confirmation: the joiner's confirm signature and the inviter's signed chain entry prove each
 * side holds the signing key the SAS covered. The X25519 keys are covered by the SAS itself.
 */
import { z } from "zod";
import {
  bytesEqual,
  bytesToHex,
  CryptoError,
  encodeFields,
  fromBase64,
  randomBytes,
  sha256Bytes,
  toBase64,
} from "./bytes.js";
import {
  appendAdd,
  type ChainEntry,
  type ChainState,
  createChain,
  DeviceChain,
  verifyChain,
} from "./devicelist.js";
import { type DeviceIdentity, DevicePublic, encodeDevice, sign, verify } from "./identity.js";

const PairingId = z.string().regex(/^[0-9a-f]{32}$/);
const Nonce = z.string().regex(/^[A-Za-z0-9+/]{43}=$/);

export const PairMessage = z.discriminatedUnion("type", [
  z.object({ type: z.literal("commit"), pairingId: PairingId, commit: Nonce }),
  z.object({ type: z.literal("offer"), pairingId: PairingId, device: DevicePublic, nonce: Nonce }),
  z.object({ type: z.literal("reveal"), pairingId: PairingId, device: DevicePublic, nonce: Nonce }),
  z.object({
    type: z.literal("confirm"),
    pairingId: PairingId,
    sig: z.string().regex(/^[A-Za-z0-9+/]{86}==$/),
  }),
  z.object({ type: z.literal("welcome"), pairingId: PairingId, chain: DeviceChain }),
  z.object({ type: z.literal("abort"), pairingId: PairingId, reason: z.string().max(200) }),
  /**
   * An inviter that has no candidate yet tells the other connected devices outside its list, so a
   * device that is inviting too can tell its owner that both are waiting. A hint only: it starts
   * nothing and carries nothing secret. Older versions fail to decode it and drop it.
   */
  z.object({ type: z.literal("invite") }),
]);
export type PairMessage = z.infer<typeof PairMessage>;

/** Number of SAS digits. 8 digits: a man in the middle succeeds with probability 1e-8. */
export const SAS_DIGITS = 8;

function commitment(pairingId: string, joiner: DevicePublic, nonce: string): Uint8Array {
  return sha256Bytes(
    encodeFields("conveno/1 pairing-commit", pairingId, encodeDevice(joiner), nonce),
  );
}

function transcript(
  pairingId: string,
  inviter: DevicePublic,
  joiner: DevicePublic,
  nI: string,
  nJ: string,
): Uint8Array {
  return encodeFields(
    "conveno/1 pairing",
    pairingId,
    encodeDevice(inviter),
    encodeDevice(joiner),
    nI,
    nJ,
  );
}

export type PairRole = "inviter" | "joiner";

/**
 * The code a device shows: SHA-256 over the transcript; bytes 0-7 (inviter) or 8-15 (joiner) as
 * an unsigned integer, modulo 10^8, shown as two groups of four digits. The modulo bias over a
 * 64-bit value is below 2^-37.
 */
export function computeSas(t: Uint8Array, role: PairRole): string {
  const h = sha256Bytes(encodeFields("conveno/1 pairing-sas", t));
  const at = role === "inviter" ? 0 : 8;
  let n = 0n;
  for (let i = at; i < at + 8; i++) n = (n << 8n) | BigInt(h[i] as number);
  const digits = (n % 10n ** BigInt(SAS_DIGITS)).toString().padStart(SAS_DIGITS, "0");
  return `${digits.slice(0, 4)} ${digits.slice(4)}`;
}

/** Does a code the owner typed (spaces and dashes allowed) equal `expected`. Constant time. */
export function sasMatches(expected: string, typed: string): boolean {
  const want = expected.replace(/\D/g, "");
  const got = typed.replace(/[\s-]/g, "");
  if (!/^\d+$/.test(got) || got.length !== want.length) return false;
  const enc = new TextEncoder();
  return bytesEqual(enc.encode(want), enc.encode(got));
}

const confirmBytes = (t: Uint8Array) => encodeFields("conveno/1 pairing-confirm", t);

function badPairing(message: string): never {
  throw new CryptoError("bad_pairing", message);
}

/** Encode a pairing message for a relay `pair` frame's `data`. */
export function encodePairMessage(m: PairMessage): string {
  return toBase64(new TextEncoder().encode(JSON.stringify(m)));
}

/** Decode a relay `pair` frame's `data`. Throws CryptoError on anything malformed. */
export function decodePairMessage(data: string): PairMessage {
  try {
    return PairMessage.parse(JSON.parse(new TextDecoder().decode(fromBase64(data))));
  } catch {
    return badPairing("The pairing message is malformed.");
  }
}

/** The new device's side. */
export class JoinerPairing {
  readonly pairingId = bytesToHex(randomBytes(16));
  private readonly nonce = toBase64(randomBytes(32));
  private inviter?: DevicePublic;
  private inviterNonce?: string;
  private t?: Uint8Array;

  constructor(
    private readonly self: DeviceIdentity,
    readonly record: DevicePublic,
  ) {
    if (record.deviceId !== self.deviceId) throw new Error("record is not this device");
  }

  /** First message, broadcast to the account's other devices. Safe to resend. */
  commit(): PairMessage {
    const c = commitment(this.pairingId, this.record, this.nonce);
    return { type: "commit", pairingId: this.pairingId, commit: toBase64(c) };
  }

  /** The inviter's offer; returns the reveal to send back. Only the first offer is accepted. */
  onOffer(m: PairMessage): PairMessage {
    if (m.type !== "offer" || m.pairingId !== this.pairingId) badPairing("Unexpected message.");
    if (this.inviter) badPairing("An offer was already accepted for this pairing.");
    if (m.device.deviceId === this.record.deviceId) badPairing("The offer is from this device.");
    this.inviter = m.device;
    this.inviterNonce = m.nonce;
    this.t = transcript(this.pairingId, m.device, this.record, m.nonce, this.nonce);
    return { type: "reveal", pairingId: this.pairingId, device: this.record, nonce: this.nonce };
  }

  get peer(): DevicePublic | undefined {
    return this.inviter;
  }

  /** The code this device shows, for the owner to type on the other device. */
  get sas(): string | undefined {
    return this.t ? computeSas(this.t, "joiner") : undefined;
  }

  /** The code the other device shows, which the owner types here. */
  get peerSas(): string | undefined {
    return this.t ? computeSas(this.t, "inviter") : undefined;
  }

  /** Call only after the owner typed the inviter's code here and it matched (`peerSas`). */
  confirm(): PairMessage {
    if (!this.t) badPairing("No SAS to confirm yet.");
    const sig = sign(this.self.signingSecretKey, confirmBytes(this.t));
    return { type: "confirm", pairingId: this.pairingId, sig: toBase64(sig) };
  }

  /**
   * The inviter's welcome: the device list, whose last entry must add exactly this device's
   * record and be signed by the inviter whose keys the SAS covered.
   */
  onWelcome(m: PairMessage): { chain: ChainEntry[]; state: ChainState } {
    if (m.type !== "welcome" || m.pairingId !== this.pairingId) badPairing("Unexpected message.");
    const inviter = this.inviter;
    if (!inviter || this.inviterNonce === undefined) badPairing("No offer accepted yet.");
    const state = verifyChain(m.chain);
    const last = m.chain[m.chain.length - 1] as ChainEntry;
    const added = last.device;
    if (
      last.op !== "add" ||
      last.by !== inviter.deviceId ||
      !added ||
      JSON.stringify(DevicePublic.parse(added)) !== JSON.stringify(this.record)
    ) {
      badPairing("The device list does not add this device by the confirmed inviter.");
    }
    const signer = state.members.get(inviter.deviceId);
    if (!signer || signer.signingKey !== inviter.signingKey || signer.kxKey !== inviter.kxKey) {
      badPairing("The inviter's keys in the device list differ from the confirmed ones.");
    }
    return { chain: m.chain, state };
  }
}

/** The existing device's side. */
export class InviterPairing {
  private readonly nonce = toBase64(randomBytes(32));
  private pairingIdValue?: string;
  private commitValue?: Uint8Array;
  private joiner?: DevicePublic;
  private t?: Uint8Array;
  private joinerConfirmed = false;

  constructor(
    private readonly self: DeviceIdentity,
    readonly record: DevicePublic,
  ) {
    if (record.deviceId !== self.deviceId) throw new Error("record is not this device");
  }

  get pairingId(): string | undefined {
    return this.pairingIdValue;
  }

  /** A joiner's commit; returns the offer. Only the first commit is taken. */
  onCommit(m: PairMessage): PairMessage {
    if (m.type !== "commit") badPairing("Unexpected message.");
    if (this.pairingIdValue !== undefined) badPairing("Already pairing with another device.");
    this.pairingIdValue = m.pairingId;
    this.commitValue = fromBase64(m.commit, 32);
    return { type: "offer", pairingId: m.pairingId, device: this.record, nonce: this.nonce };
  }

  /** The joiner's reveal: checks it against the commit and fixes the SAS. */
  onReveal(m: PairMessage): void {
    if (m.type !== "reveal" || m.pairingId !== this.pairingIdValue)
      badPairing("Unexpected message.");
    if (this.joiner) badPairing("The joiner already revealed.");
    const c = this.commitValue as Uint8Array;
    if (!bytesEqual(c, commitment(m.pairingId, m.device, m.nonce))) {
      badPairing("The joiner's reveal does not match its commitment.");
    }
    if (m.device.deviceId === this.record.deviceId) badPairing("The joiner is this device.");
    this.joiner = m.device;
    this.t = transcript(m.pairingId, this.record, m.device, this.nonce, m.nonce);
  }

  get peer(): DevicePublic | undefined {
    return this.joiner;
  }

  /** The code this device shows, for the owner to type on the other device. */
  get sas(): string | undefined {
    return this.t ? computeSas(this.t, "inviter") : undefined;
  }

  /** The code the other device shows, which the owner types here. */
  get peerSas(): string | undefined {
    return this.t ? computeSas(this.t, "joiner") : undefined;
  }

  /** The joiner's confirmation, signed with the signing key the SAS covered. */
  onConfirm(m: PairMessage): void {
    if (m.type !== "confirm" || m.pairingId !== this.pairingIdValue)
      badPairing("Unexpected message.");
    if (!this.t || !this.joiner) badPairing("No SAS yet.");
    const ok = verify(
      fromBase64(this.joiner.signingKey, 32),
      confirmBytes(this.t),
      fromBase64(m.sig, 64),
    );
    if (!ok) badPairing("The joiner's confirmation signature is not valid.");
    this.joinerConfirmed = true;
  }

  get joinerHasConfirmed(): boolean {
    return this.joinerConfirmed;
  }

  /**
   * Call only after the owner confirmed the SAS on this device and the joiner confirmed too.
   * Appends the joiner to the device list (creating the list if this device has none yet) and
   * returns the new chain and the welcome message.
   */
  welcome(
    chain: ChainEntry[] | undefined,
    ts: number,
  ): { chain: ChainEntry[]; message: PairMessage } {
    if (!this.joiner || !this.joinerConfirmed || this.pairingIdValue === undefined) {
      badPairing("The joiner has not confirmed yet.");
    }
    const base = chain ?? createChain(this.self, this.record, ts);
    const next = appendAdd(base, this.self, this.joiner, ts);
    return {
      chain: next,
      message: { type: "welcome", pairingId: this.pairingIdValue, chain: next },
    };
  }
}
