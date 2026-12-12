/**
 * Linking a new computer to an account's device list, with one number both people compare.
 *
 * The relay carries the messages, so it must be assumed to be an active attacker. The protocol is
 * the commit-then-reveal exchange used by ZRTP (RFC 6189 section 4.4.1) and Bluetooth numeric
 * comparison: the new computer commits to its key record and nonce before it sees the old
 * computer's, so a man in the middle has to fix its own values before it can learn the other
 * side's, and gets one guess at an 8-digit number (probability 1e-8). Both computers show the
 * same number and the person presses Yes on both; a Yes on only one side lets a fake "old
 * computer" hand the new one a list of its own.
 *
 *   new -> all : commit   { pairingId, commit = H(pairingId, newRecord, nJ), hint }
 *   old -> new : offer    { pairingId, oldRecord, nI, list: { head, length } }  after a person said yes
 *   new -> old : reveal   { pairingId, newRecord, nJ }       both now show the number
 *   new -> old : confirm  { pairingId, sig_new(transcript) } after the person confirms on the new one
 *   old -> new : welcome  { pairingId, chain + add(new) signed by old }  after confirming on the old one
 *
 * The transcript covers the offered list's head and length, so the comparison also confirms which
 * list the new computer joins; the welcome must extend exactly that list. An old computer that
 * has no list offers the genesis form (`GENESIS_LIST`) and its welcome starts the list.
 *
 * The `hint` in the commit is unchecked text that lets the old computer name the request before
 * it has seen the record; the reveal must carry the same name or the link stops.
 */
import { DevicePlatform, LinkAbortReason } from "@conveno/protocol";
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
  chainHead,
  createChain,
  DeviceChain,
  entryHash,
  verifyChain,
} from "./devicelist.js";
import { type DeviceIdentity, DevicePublic, encodeDevice, sign, verify } from "./identity.js";

const PairingId = z.string().regex(/^[0-9a-f]{32}$/);
const Nonce = z.string().regex(/^[A-Za-z0-9+/]{43}=$/);

/** Head and length of the device list the old computer holds. */
export const PairList = z
  .object({
    head: z.string().regex(/^(?:[0-9a-f]{64})?$/),
    length: z.number().int().min(0).max(512),
  })
  .refine((l) => (l.length === 0) === (l.head === ""), "An empty list has no head.");
export type PairList = z.infer<typeof PairList>;

/** The list an old computer with no list offers: nothing yet, so the welcome starts one. */
export const GENESIS_LIST: PairList = { head: "", length: 0 };

export const PairHint = z.object({ name: z.string().min(1).max(64), platform: DevicePlatform });
export type PairHint = z.infer<typeof PairHint>;

export const PairMessage = z.discriminatedUnion("type", [
  z.object({ type: z.literal("commit"), pairingId: PairingId, commit: Nonce, hint: PairHint }),
  z.object({
    type: z.literal("offer"),
    pairingId: PairingId,
    device: DevicePublic,
    nonce: Nonce,
    list: PairList,
  }),
  z.object({ type: z.literal("reveal"), pairingId: PairingId, device: DevicePublic, nonce: Nonce }),
  z.object({
    type: z.literal("confirm"),
    pairingId: PairingId,
    sig: z.string().regex(/^[A-Za-z0-9+/]{86}==$/),
  }),
  z.object({ type: z.literal("welcome"), pairingId: PairingId, chain: DeviceChain }),
  z.object({ type: z.literal("abort"), pairingId: PairingId, reason: LinkAbortReason }),
]);
export type PairMessage = z.infer<typeof PairMessage>;

/** Number of digits. 8 digits: a man in the middle succeeds with probability 1e-8. */
export const SAS_DIGITS = 8;

function commitment(pairingId: string, record: DevicePublic, nonce: string): Uint8Array {
  return sha256Bytes(
    encodeFields("conveno/1 pairing-commit", pairingId, encodeDevice(record), nonce),
  );
}

function transcript(
  pairingId: string,
  old: DevicePublic,
  fresh: DevicePublic,
  nI: string,
  nJ: string,
  list: PairList,
): Uint8Array {
  return encodeFields(
    "conveno/1 pairing-compare",
    pairingId,
    encodeDevice(old),
    encodeDevice(fresh),
    nI,
    nJ,
    list.head,
    list.length,
  );
}

/**
 * The number both computers show: SHA-256 over the transcript; bytes 0-7 as an unsigned integer,
 * modulo 10^`digits`, in groups of four. The modulo bias over a 64-bit value is below 2^-37.
 * `digits` is 8 outside tests.
 */
export function compareSas(t: Uint8Array, digits = SAS_DIGITS): string {
  const h = sha256Bytes(encodeFields("conveno/1 pairing-compare-sas", t));
  let n = 0n;
  for (let i = 0; i < 8; i++) n = (n << 8n) | BigInt(h[i] as number);
  const d = (n % 10n ** BigInt(digits)).toString().padStart(digits, "0");
  return (d.match(/.{1,4}/g) as string[]).join(" ");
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

/** The new computer's side. */
export class NewComputerPairing {
  readonly pairingId = bytesToHex(randomBytes(16));
  private readonly nonce = toBase64(randomBytes(32));
  private old?: DevicePublic;
  private list?: PairList;
  private t?: Uint8Array;

  constructor(
    private readonly self: DeviceIdentity,
    readonly record: DevicePublic,
    private readonly platform: DevicePlatform,
  ) {
    if (record.deviceId !== self.deviceId) throw new Error("record is not this device");
  }

  /** First message, broadcast to the account's linked computers. Safe to resend. */
  commit(): PairMessage {
    const c = commitment(this.pairingId, this.record, this.nonce);
    const hint = { name: this.record.name, platform: this.platform };
    return { type: "commit", pairingId: this.pairingId, commit: toBase64(c), hint };
  }

  /** An old computer's offer; returns the reveal to send back. Only the first offer is accepted. */
  onOffer(m: PairMessage): PairMessage {
    if (m.type !== "offer" || m.pairingId !== this.pairingId) badPairing("Unexpected message.");
    if (this.old) badPairing("An offer was already accepted for this pairing.");
    if (m.device.deviceId === this.record.deviceId) badPairing("The offer is from this device.");
    this.old = m.device;
    this.list = m.list;
    this.t = transcript(this.pairingId, m.device, this.record, m.nonce, this.nonce, m.list);
    return { type: "reveal", pairingId: this.pairingId, device: this.record, nonce: this.nonce };
  }

  get peer(): DevicePublic | undefined {
    return this.old;
  }

  /** The number to compare with the old computer's. */
  get sas(): string | undefined {
    return this.t ? compareSas(this.t) : undefined;
  }

  /** The transcript the number comes from. */
  get transcript(): Uint8Array | undefined {
    return this.t;
  }

  /** Call only after the person said the numbers are the same. */
  confirm(): PairMessage {
    if (!this.t) badPairing("No number to confirm yet.");
    const sig = sign(this.self.signingSecretKey, confirmBytes(this.t));
    return { type: "confirm", pairingId: this.pairingId, sig: toBase64(sig) };
  }

  /**
   * The old computer's welcome: the device list, which must be the offered list plus one entry
   * that adds exactly this device's record, signed by the old computer whose keys the number
   * covered.
   */
  onWelcome(m: PairMessage): { chain: ChainEntry[]; state: ChainState } {
    if (m.type !== "welcome" || m.pairingId !== this.pairingId) badPairing("Unexpected message.");
    const old = this.old;
    const list = this.list;
    if (!old || !list) badPairing("No offer accepted yet.");
    if (!extendsList(m.chain, list)) badPairing("The device list is not the one offered.");
    const state = verifyChain(m.chain);
    const last = m.chain[m.chain.length - 1] as ChainEntry;
    const added = last.device;
    if (
      last.op !== "add" ||
      last.by !== old.deviceId ||
      !added ||
      JSON.stringify(DevicePublic.parse(added)) !== JSON.stringify(this.record)
    ) {
      badPairing("The device list does not add this device by the confirmed computer.");
    }
    const signer = state.members.get(old.deviceId);
    if (!signer || signer.signingKey !== old.signingKey || signer.kxKey !== old.kxKey) {
      badPairing("The other computer's keys in the device list differ from the confirmed ones.");
    }
    return { chain: m.chain, state };
  }
}

/** Is `chain` the list `list` names plus the new computer's add (and, from nothing, the genesis). */
function extendsList(chain: ChainEntry[], list: PairList): boolean {
  if (list.length === 0) return chain.length === 2;
  return (
    chain.length === list.length + 1 &&
    entryHash(chain[list.length - 1] as ChainEntry) === list.head
  );
}

/** The old computer's side: a member of the device list. */
export class OldComputerPairing {
  private readonly nonce = toBase64(randomBytes(32));
  private pairingIdValue?: string;
  private commitValue?: Uint8Array;
  private hintValue?: PairHint;
  private list?: PairList;
  private fresh?: DevicePublic;
  private t?: Uint8Array;
  private newConfirmed = false;

  constructor(
    private readonly self: DeviceIdentity,
    readonly record: DevicePublic,
  ) {
    if (record.deviceId !== self.deviceId) throw new Error("record is not this device");
  }

  get pairingId(): string | undefined {
    return this.pairingIdValue;
  }

  /** The unchecked name and system the new computer gave, for the request. */
  get hint(): PairHint | undefined {
    return this.hintValue;
  }

  /** A new computer's commit. Only the first one is taken; nothing is sent until `offer`. */
  onCommit(m: PairMessage): void {
    if (m.type !== "commit") badPairing("Unexpected message.");
    if (this.pairingIdValue !== undefined) badPairing("Already linking another computer.");
    this.pairingIdValue = m.pairingId;
    this.commitValue = fromBase64(m.commit, 32);
    this.hintValue = m.hint;
  }

  /**
   * After the person said yes: the offer. `chain` is this computer's device list, or undefined
   * when it has none (the offer then has the genesis form).
   */
  offer(chain: ChainEntry[] | undefined): PairMessage {
    if (this.pairingIdValue === undefined) badPairing("No commit yet.");
    if (this.list) badPairing("The offer was already made.");
    this.list = chain ? chainHead(chain) : GENESIS_LIST;
    return {
      type: "offer",
      pairingId: this.pairingIdValue,
      device: this.record,
      nonce: this.nonce,
      list: this.list,
    };
  }

  /** The new computer's reveal: checks it against the commit and the hint, and fixes the number. */
  onReveal(m: PairMessage): void {
    if (m.type !== "reveal" || m.pairingId !== this.pairingIdValue)
      badPairing("Unexpected message.");
    if (!this.list) badPairing("No offer was made.");
    if (this.fresh) badPairing("The new computer already revealed.");
    const c = this.commitValue as Uint8Array;
    if (!bytesEqual(c, commitment(m.pairingId, m.device, m.nonce))) {
      badPairing("The new computer's reveal does not match its commitment.");
    }
    if (m.device.name !== this.hintValue?.name) badPairing("The name differs from the request.");
    if (m.device.deviceId === this.record.deviceId) badPairing("The new computer is this device.");
    this.fresh = m.device;
    this.t = transcript(m.pairingId, this.record, m.device, this.nonce, m.nonce, this.list);
  }

  get peer(): DevicePublic | undefined {
    return this.fresh;
  }

  /** The number to compare with the new computer's. */
  get sas(): string | undefined {
    return this.t ? compareSas(this.t) : undefined;
  }

  /** The transcript the number comes from. */
  get transcript(): Uint8Array | undefined {
    return this.t;
  }

  /** The new computer's confirmation, signed with the signing key the number covered. */
  onConfirm(m: PairMessage): void {
    if (m.type !== "confirm" || m.pairingId !== this.pairingIdValue)
      badPairing("Unexpected message.");
    if (!this.t || !this.fresh) badPairing("No number yet.");
    const ok = verify(
      fromBase64(this.fresh.signingKey, 32),
      confirmBytes(this.t),
      fromBase64(m.sig, 64),
    );
    if (!ok) badPairing("The new computer's confirmation signature is not valid.");
    this.newConfirmed = true;
  }

  get newHasConfirmed(): boolean {
    return this.newConfirmed;
  }

  /**
   * Call only after the person confirmed the number on this computer and the new computer
   * confirmed too. `chain` is this computer's list now, which must still be the offered one.
   * Appends the new computer (creating the list when this computer has none) and returns the new
   * chain and the welcome message.
   */
  welcome(
    chain: ChainEntry[] | undefined,
    ts: number,
  ): { chain: ChainEntry[]; message: PairMessage } {
    if (!this.fresh || !this.newConfirmed || this.pairingIdValue === undefined || !this.list) {
      badPairing("The new computer has not confirmed yet.");
    }
    const now = chain ? chainHead(chain) : GENESIS_LIST;
    if (now.head !== this.list.head || now.length !== this.list.length) {
      badPairing("The device list changed since the offer.");
    }
    const base = chain ?? createChain(this.self, this.record, ts);
    const next = appendAdd(base, this.self, this.fresh, ts);
    return {
      chain: next,
      message: { type: "welcome", pairingId: this.pairingIdValue, chain: next },
    };
  }
}
