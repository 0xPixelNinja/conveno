/**
 * The signed device list: an append-only hash chain of signed operations, in the style of a
 * Keybase sigchain. Each entry names the previous entry's hash and is signed by a device that is
 * an active member at that point, so the list can only grow through a member's key. The relay and
 * the account server hold no device key, so they cannot add a device or undo a revocation.
 *
 * - Entry 0 (genesis) adds its own signer.
 * - `add` adds a new device (an id never seen before in the chain, with keys never seen before).
 * - `revoke` removes an active device for good; a revoked id cannot come back. The last active
 *   device cannot be revoked.
 *
 * The relay keeps the account's list and accepts only a strict extension of it (`isExtension`),
 * so the list is linear. Devices keep their own copy and only adopt a chain that extends it
 * (`isExtension`), so a relay that replays an old chain cannot roll back a revocation, and every
 * envelope carries the sender's head so two devices shown different lists notice (`headMatches`).
 *
 * Only `add` entries count against a cap (MAX_ADDS), so a stolen device cannot fill the list to
 * stop the owner from revoking it: there is always room for as many revocations as adds.
 */
import { DeviceId } from "@conveno/protocol";
import { z } from "zod";
import {
  bytesToHex,
  CryptoError,
  encodeFields,
  fromBase64,
  sha256Bytes,
  toBase64,
} from "./bytes.js";
import { type DeviceIdentity, DevicePublic, encodeDevice, sign, verify } from "./identity.js";

/** Most `add` entries a list may hold (genesis included). */
export const MAX_ADDS = 256;
/** A list has at most one revocation per add, so this bounds its length. */
export const MAX_CHAIN_LENGTH = 2 * MAX_ADDS;

export const ChainEntry = z.object({
  seq: z.number().int().min(0).max(MAX_CHAIN_LENGTH),
  /** Hex SHA-256 of the previous entry; empty for the genesis entry. */
  prev: z.string().regex(/^(?:[0-9a-f]{64})?$/),
  op: z.enum(["add", "revoke"]),
  /** For `add`: the device added. */
  device: DevicePublic.optional(),
  /** For `revoke`: the device removed. */
  target: DeviceId.optional(),
  /** The signing device. */
  by: DeviceId,
  /** Unix ms, informational. */
  ts: z.number().int().nonnegative(),
  /** Ed25519 signature by `by`, base64. */
  sig: z.string().regex(/^[A-Za-z0-9+/]{86}==$/),
});
export type ChainEntry = z.infer<typeof ChainEntry>;
export const DeviceChain = z.array(ChainEntry).min(1).max(MAX_CHAIN_LENGTH);

export interface ChainMember extends DevicePublic {
  addedAt: number;
  addedBy: string;
}

export interface ChainState {
  /** Active devices, keyed by device id. */
  members: Map<string, ChainMember>;
  /** Revoked devices with when and by whom. */
  revoked: Map<string, { device: DevicePublic; revokedAt: number; by: string }>;
  /** Hash of the last entry. */
  head: string;
  length: number;
}

function payloadBytes(e: Omit<ChainEntry, "sig">): Uint8Array {
  const subject =
    e.op === "add" && e.device ? encodeDevice(e.device) : encodeFields("target", e.target ?? "");
  return encodeFields("conveno/1 device-chain", e.seq, e.prev, e.op, subject, e.by, e.ts);
}

export function entryHash(e: ChainEntry): string {
  return bytesToHex(sha256Bytes(encodeFields(payloadBytes(e), e.sig)));
}

function fail(message: string): never {
  throw new CryptoError("bad_chain", message);
}

export interface VerifyOptions {
  /**
   * The first `trustedPrefix` entries were verified before (they are the list the caller already
   * stores, and the caller checked that the input starts with exactly those entries). Their
   * signatures are not checked again; their structure still is. Default 0.
   */
  trustedPrefix?: number;
}

/** Verify a whole chain from genesis and return the resulting member set. Throws on any defect. */
export function verifyChain(input: unknown, o: VerifyOptions = {}): ChainState {
  const trusted = o.trustedPrefix ?? 0;
  const parsed = DeviceChain.safeParse(input);
  if (!parsed.success) fail("The device list is malformed.");
  const chain = parsed.data;
  const members = new Map<string, ChainMember>();
  const revoked: ChainState["revoked"] = new Map();
  const seenKeys = new Set<string>();
  let adds = 0;
  let head = "";
  chain.forEach((e, i) => {
    if (e.seq !== i) fail(`Entry ${i} has sequence number ${e.seq}.`);
    if (e.prev !== head) fail(`Entry ${i} does not follow entry ${i - 1}.`);
    let signer: DevicePublic | undefined;
    if (i === 0) {
      if (e.op !== "add" || !e.device || e.device.deviceId !== e.by) {
        fail("The first entry must be a device adding itself.");
      }
      signer = e.device;
    } else {
      signer = members.get(e.by);
      if (!signer) fail(`Entry ${i} is signed by a device that is not an active member.`);
    }
    if (i >= trusted) {
      const ok = verify(fromBase64(signer.signingKey, 32), payloadBytes(e), fromBase64(e.sig, 64));
      if (!ok) fail(`Entry ${i} has an invalid signature.`);
    }
    if (e.op === "add") {
      const d = e.device;
      if (!d || e.target !== undefined) fail(`Entry ${i} is an add without exactly one device.`);
      if (++adds > MAX_ADDS) fail(`Entry ${i} adds more than ${MAX_ADDS} devices.`);
      if (members.has(d.deviceId) || revoked.has(d.deviceId)) {
        fail(`Entry ${i} adds device ${d.deviceId}, which was already in the list.`);
      }
      if (seenKeys.has(d.signingKey) || seenKeys.has(d.kxKey)) {
        fail(`Entry ${i} reuses a key already in the list.`);
      }
      seenKeys.add(d.signingKey);
      seenKeys.add(d.kxKey);
      members.set(d.deviceId, { ...d, addedAt: e.ts, addedBy: e.by });
    } else {
      const t = e.target;
      if (!t || e.device !== undefined) fail(`Entry ${i} is a revoke without exactly one target.`);
      const m = members.get(t);
      if (!m) fail(`Entry ${i} revokes ${t}, which is not an active member.`);
      if (members.size === 1) fail(`Entry ${i} revokes the last active device.`);
      members.delete(t);
      const { addedAt: _a, addedBy: _b, ...device } = m;
      revoked.set(t, { device, revokedAt: e.ts, by: e.by });
    }
    head = entryHash(e);
  });
  return { members, revoked, head, length: chain.length };
}

function signEntry(by: DeviceIdentity, e: Omit<ChainEntry, "sig">): ChainEntry {
  return { ...e, sig: toBase64(sign(by.signingSecretKey, payloadBytes(e))) };
}

/** Start a new device list with this device as its only member. */
export function createChain(self: DeviceIdentity, record: DevicePublic, ts: number): ChainEntry[] {
  if (record.deviceId !== self.deviceId) throw new Error("record is not this device");
  return [signEntry(self, { seq: 0, prev: "", op: "add", device: record, by: self.deviceId, ts })];
}

export type ChainOp = { op: "add"; device: DevicePublic } | { op: "revoke"; target: DeviceId };

/**
 * Append several operations signed by `self`, which must be an active member. The chain is
 * verified once before and once after, so the result is always a valid chain.
 */
export function appendOps(
  chain: ChainEntry[],
  self: DeviceIdentity,
  ops: readonly ChainOp[],
  ts: number,
): ChainEntry[] {
  const state = verifyChain(chain);
  if (!state.members.has(self.deviceId)) {
    throw new CryptoError("bad_chain", "This device is not an active member of the device list.");
  }
  const next = [...chain];
  let prev = state.head;
  for (const o of ops) {
    const e = signEntry(self, { seq: next.length, prev, by: self.deviceId, ts, ...o });
    next.push(e);
    prev = entryHash(e);
  }
  verifyChain(next);
  return next;
}

export function appendAdd(
  chain: ChainEntry[],
  self: DeviceIdentity,
  device: DevicePublic,
  ts: number,
): ChainEntry[] {
  return appendOps(chain, self, [{ op: "add", device }], ts);
}

export function appendRevoke(
  chain: ChainEntry[],
  self: DeviceIdentity,
  target: DeviceId,
  ts: number,
): ChainEntry[] {
  return appendOps(chain, self, [{ op: "revoke", target }], ts);
}

/** The first entry at which two chains differ, or -1 when one is a prefix of the other. */
export function forkPoint(a: ChainEntry[], b: ChainEntry[]): number {
  const common = Math.min(a.length, b.length);
  for (let i = 0; i < common; i++) {
    if (entryHash(a[i] as ChainEntry) !== entryHash(b[i] as ChainEntry)) return i;
  }
  return -1;
}

/**
 * Is `next` a verified strict extension of `stored`. The relay accepts a new list only on this
 * condition, so the account's list is linear: one history, in the order the relay accepted it.
 */
export function isExtension(stored: ChainEntry[], next: ChainEntry[]): boolean {
  return next.length > stored.length && forkPoint(stored, next) < 0;
}

/** Hash and length of a chain's last entry, as envelopes carry it. */
export function chainHead(chain: ChainEntry[]): { head: string; length: number } {
  return { head: entryHash(chain[chain.length - 1] as ChainEntry), length: chain.length };
}

/**
 * Is a list with this head and length consistent with `chain`: the same list or a prefix of it.
 * A list longer than `chain` cannot be checked and counts as inconsistent.
 */
export function headMatches(chain: ChainEntry[], head: string, length: number): boolean {
  if (length < 1 || length > chain.length) return false;
  return entryHash(chain[length - 1] as ChainEntry) === head;
}

/** Active member record, or undefined if the device is unknown or revoked. */
export function activeMember(state: ChainState, deviceId: string): ChainMember | undefined {
  return state.members.get(deviceId);
}
