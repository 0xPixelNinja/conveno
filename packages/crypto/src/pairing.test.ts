import { newDeviceId } from "@conveno/protocol";
import { describe, expect, it } from "vitest";
import {
  appendAdd,
  appendOps,
  appendRevoke,
  type ChainEntry,
  chainHead,
  createChain,
  entryHash,
  forkPoint,
  headMatches,
  isExtension,
  MAX_ADDS,
  verifyChain,
} from "./devicelist.js";
import {
  type DeviceIdentity,
  type DevicePublic,
  generateIdentity,
  publicRecord,
} from "./identity.js";
import {
  computeSas,
  decodePairMessage,
  encodePairMessage,
  InviterPairing,
  JoinerPairing,
  type PairMessage,
  sasMatches,
} from "./pairing.js";

const TS = 1_800_000_000_000;

function device(name: string): { id: DeviceIdentity; pub: DevicePublic } {
  const id = generateIdentity(newDeviceId());
  return { id, pub: publicRecord(id, name) };
}

/** Send a message through an encode/decode round trip, as the relay would carry it. */
const wire = (m: PairMessage): PairMessage => decodePairMessage(encodePairMessage(m));

describe("device list", () => {
  it("genesis, add and revoke verify", () => {
    const a = device("a");
    const b = device("b");
    const c = device("c");
    let chain = createChain(a.id, a.pub, TS);
    chain = appendAdd(chain, a.id, b.pub, TS + 1);
    chain = appendAdd(chain, b.id, c.pub, TS + 2);
    chain = appendRevoke(chain, c.id, a.pub.deviceId, TS + 3);
    const state = verifyChain(chain);
    expect([...state.members.keys()].sort()).toEqual([b.pub.deviceId, c.pub.deviceId].sort());
    expect(state.revoked.has(a.pub.deviceId)).toBe(true);
    expect(state.length).toBe(4);
  });

  it("skips signatures only in a trusted prefix, never in new entries", () => {
    const a = device("a");
    const b = device("b");
    const base = appendAdd(createChain(a.id, a.pub, TS), a.id, b.pub, TS + 1);
    const next = appendRevoke(base, a.id, b.pub.deviceId, TS + 2);
    const badSig = (e: ChainEntry): ChainEntry => ({
      ...e,
      sig: `${e.sig.startsWith("A") ? "B" : "A"}${e.sig.slice(1)}`,
    });
    // Each entry's hash covers its signature and the next entry links to that hash, so a caller
    // that compared the prefix with its verified copy may skip those signatures.
    expect(verifyChain(next, { trustedPrefix: 2 }).length).toBe(3);
    // A broken signature in a new entry is always refused.
    const newBroken = [...next.slice(0, 2), badSig(next[2] as ChainEntry)];
    expect(() => verifyChain(newBroken, { trustedPrefix: 2 })).toThrow(/invalid signature/);
  });

  it("a revoked device cannot sign further entries", () => {
    const a = device("a");
    const b = device("b");
    let chain = appendAdd(createChain(a.id, a.pub, TS), a.id, b.pub, TS);
    chain = appendRevoke(chain, b.id, a.pub.deviceId, TS);
    expect(() => appendAdd(chain, a.id, device("x").pub, TS)).toThrow(/not an active member/);
  });

  it("a revoked device cannot be added again", () => {
    const a = device("a");
    const b = device("b");
    let chain = appendAdd(createChain(a.id, a.pub, TS), a.id, b.pub, TS);
    chain = appendRevoke(chain, a.id, b.pub.deviceId, TS);
    expect(() => appendAdd(chain, a.id, b.pub, TS)).toThrow(/already in the list/);
  });

  it("refuses revoking the last device", () => {
    const a = device("a");
    expect(() => appendRevoke(createChain(a.id, a.pub, TS), a.id, a.pub.deviceId, TS)).toThrow(
      /last active device/,
    );
  });

  it("detects tampering, reordering and foreign signatures", () => {
    const a = device("a");
    const b = device("b");
    const c = device("c");
    const chain = appendAdd(
      appendAdd(createChain(a.id, a.pub, TS), a.id, b.pub, TS),
      a.id,
      c.pub,
      TS,
    );
    const renamed = structuredClone(chain);
    (renamed[1] as ChainEntry).device = { ...b.pub, name: "evil" };
    expect(() => verifyChain(renamed)).toThrow(/invalid signature/);
    expect(() => verifyChain([chain[0], chain[2], chain[1]])).toThrow();
    expect(() => verifyChain(chain.slice(1))).toThrow();
    // An entry signed by a device that is not a member.
    const m = device("mallory");
    const foreign = appendAdd(createChain(m.id, m.pub, TS), m.id, device("x").pub, TS);
    const spliced = [
      ...chain,
      { ...(foreign[1] as ChainEntry), seq: 3, prev: entryHash(chain[2] as ChainEntry) },
    ];
    expect(() => verifyChain(spliced)).toThrow();
  });

  it("adopts only extensions: no rollback, and no fork from either side", () => {
    const a = device("a");
    const b = device("b");
    const base = appendAdd(createChain(a.id, a.pub, TS), a.id, b.pub, TS);
    const longer = appendRevoke(base, a.id, b.pub.deviceId, TS + 1);
    expect(isExtension(base, longer)).toBe(true);
    // A relay replaying the old chain cannot undo the revocation.
    expect(isExtension(longer, base)).toBe(false);
    expect(isExtension(longer, longer)).toBe(false);
    const fork = appendAdd(base, b.id, device("c").pub, TS + 1);
    expect(forkPoint(longer, fork)).toBe(2);
    expect(isExtension(longer, fork)).toBe(false);
    expect(isExtension(fork, longer)).toBe(false);
  });

  it("the relay's rule: only strict extensions, so two branches cannot both be published", () => {
    const h1 = device("h1");
    const h2 = device("h2");
    const s = device("stolen");
    let base = createChain(h1.id, h1.pub, TS);
    base = appendAdd(base, h1.id, h2.pub, TS);
    base = appendAdd(base, h1.id, s.pub, TS);
    // The owner on h1 revokes s; s races with a revoke of h1 at the same position.
    const owner = appendRevoke(base, h1.id, s.pub.deviceId, TS + 1);
    const thief = appendRevoke(base, s.id, h1.pub.deviceId, TS + 1);
    expect(isExtension(base, owner)).toBe(true);
    expect(isExtension(base, thief)).toBe(true);
    // Whichever the relay stores first, the other no longer extends it.
    expect(isExtension(owner, thief)).toBe(false);
    expect(isExtension(thief, owner)).toBe(false);
    // And s cannot sign anything after its revocation.
    expect(() => appendRevoke(owner, s.id, h2.pub.deviceId, TS + 2)).toThrow(
      /not an active member/,
    );
    expect(isExtension(owner, owner)).toBe(false);
  });

  it("heads: a shorter consistent list matches, a different one does not", () => {
    const a = device("a");
    const b = device("b");
    const one = createChain(a.id, a.pub, TS);
    const two = appendAdd(one, a.id, b.pub, TS);
    const h1 = chainHead(one);
    const h2 = chainHead(two);
    expect(h2.length).toBe(2);
    expect(headMatches(two, h1.head, h1.length)).toBe(true);
    expect(headMatches(two, h2.head, h2.length)).toBe(true);
    expect(headMatches(one, h2.head, h2.length)).toBe(false);
    const other = appendAdd(one, a.id, device("c").pub, TS);
    expect(headMatches(two, chainHead(other).head, 2)).toBe(false);
  });

  it("caps adds but always leaves room to revoke", { timeout: 60_000 }, () => {
    const a = device("a");
    let chain = createChain(a.id, a.pub, TS);
    const added = Array.from({ length: MAX_ADDS - 1 }, (_, i) => device(`d${i}`).pub);
    chain = appendOps(
      chain,
      a.id,
      added.map((device) => ({ op: "add", device })),
      TS,
    );
    expect(() => appendAdd(chain, a.id, device("one-more").pub, TS)).toThrow(/adds more than/);
    const revokes = added.map((x) => ({ op: "revoke" as const, target: x.deviceId }));
    chain = appendOps(chain, a.id, revokes, TS);
    expect(verifyChain(chain).members.size).toBe(1);
    expect(chain.length).toBe(2 * MAX_ADDS - 1);
  });
});

function pair(opts: { tamper?: (m: PairMessage, step: string) => PairMessage } = {}) {
  const t = opts.tamper ?? ((m) => m);
  const a = device("laptop");
  const b = device("desktop");
  const inviter = new InviterPairing(a.id, a.pub);
  const joiner = new JoinerPairing(b.id, b.pub);
  const offer = inviter.onCommit(t(wire(joiner.commit()), "commit"));
  const reveal = joiner.onOffer(t(wire(offer), "offer"));
  inviter.onReveal(t(wire(reveal), "reveal"));
  return { a, b, inviter, joiner };
}

describe("pairing", () => {
  it("both sides compute the same 8-digit SAS and the joiner ends up in the list", () => {
    const { a, b, inviter, joiner } = pair();
    expect(inviter.sas).toMatch(/^\d{4} \d{4}$/);
    expect(joiner.sas).toMatch(/^\d{4} \d{4}$/);
    // Each device shows its own code and expects the other one's.
    expect(joiner.sas).not.toBe(inviter.sas);
    expect(joiner.peerSas).toBe(inviter.sas);
    expect(inviter.peerSas).toBe(joiner.sas);
    expect(inviter.peer).toEqual(b.pub);
    expect(joiner.peer).toEqual(a.pub);
    inviter.onConfirm(wire(joiner.confirm()));
    expect(inviter.joinerHasConfirmed).toBe(true);
    const { chain, message } = inviter.welcome(undefined, TS);
    const got = joiner.onWelcome(wire(message));
    expect(got.chain).toEqual(chain);
    expect([...got.state.members.keys()].sort()).toEqual([a.pub.deviceId, b.pub.deviceId].sort());
  });

  it("a man in the middle relaying between two separate runs gets different SAS values", () => {
    const a = device("laptop");
    const b = device("desktop");
    const m = device("mallory");
    // Mallory poses as a joiner to A and as an inviter to B.
    const inviterA = new InviterPairing(a.id, a.pub);
    const malloryAsJoiner = new JoinerPairing(m.id, m.pub);
    const malloryAsInviter = new InviterPairing(m.id, m.pub);
    const joinerB = new JoinerPairing(b.id, b.pub);
    inviterA.onReveal(malloryAsJoiner.onOffer(inviterA.onCommit(malloryAsJoiner.commit())));
    const offerToB = malloryAsInviter.onCommit(joinerB.commit());
    malloryAsInviter.onReveal(joinerB.onOffer(offerToB));
    expect(inviterA.sas).toBeDefined();
    expect(joinerB.sas).toBeDefined();
    // The owner types A's code on B and B's code on A: both checks fail.
    expect(sasMatches(joinerB.peerSas as string, inviterA.sas as string)).toBe(false);
    expect(sasMatches(inviterA.peerSas as string, joinerB.sas as string)).toBe(false);
    expect(inviterA.peer?.deviceId).toBe(m.pub.deviceId);
  });

  it("refuses a reveal that does not match the commitment", () => {
    const a = device("laptop");
    const b = device("desktop");
    const m = device("mallory");
    const inviter = new InviterPairing(a.id, a.pub);
    const joiner = new JoinerPairing(b.id, b.pub);
    const reveal = joiner.onOffer(inviter.onCommit(joiner.commit()));
    expect(() => inviter.onReveal({ ...reveal, device: m.pub } as PairMessage)).toThrow(
      /does not match its commitment/,
    );
  });

  it("refuses a confirm not signed by the joiner's key", () => {
    const { inviter, joiner } = pair();
    const m = device("mallory");
    const imposter = new JoinerPairing(m.id, m.pub);
    const forged = { ...joiner.confirm(), sig: confirmSigOf(imposter, joiner) };
    expect(() => inviter.onConfirm(forged)).toThrow(/confirmation signature/);
    expect(() => inviter.welcome(undefined, TS)).toThrow(/has not confirmed/);
  });

  it("the joiner refuses a welcome from anyone but the confirmed inviter", () => {
    const { joiner, inviter } = pair();
    inviter.onConfirm(joiner.confirm());
    const m = device("mallory");
    // Mallory builds its own list adding the joiner's record.
    const chain = appendAdd(createChain(m.id, m.pub, TS), m.id, joiner.record, TS);
    const message: PairMessage = { type: "welcome", pairingId: joiner.pairingId, chain };
    expect(() => joiner.onWelcome(message)).toThrow(/confirmed inviter/);
  });

  it("the joiner refuses a welcome that adds different keys", () => {
    const { joiner, inviter, a } = pair();
    inviter.onConfirm(joiner.confirm());
    const other = device("desktop");
    const chain = appendAdd(createChain(a.id, a.pub, TS), a.id, other.pub, TS);
    expect(() => joiner.onWelcome({ type: "welcome", pairingId: joiner.pairingId, chain })).toThrow(
      /does not add this device/,
    );
  });

  it("refuses malformed pairing data", () => {
    expect(() => decodePairMessage("bm90IGpzb24=")).toThrow(/malformed/);
    expect(() =>
      decodePairMessage(
        encodePairMessage({ type: "abort", pairingId: "x", reason: "" } as PairMessage),
      ),
    ).toThrow(/malformed/);
  });

  it("the SAS is deterministic and depends on every input", () => {
    const x = computeSas(new Uint8Array([1, 2, 3]), "inviter");
    expect(computeSas(new Uint8Array([1, 2, 3]), "inviter")).toBe(x);
    expect(computeSas(new Uint8Array([1, 2, 3]), "joiner")).not.toBe(x);
    expect(computeSas(new Uint8Array([1, 2, 4]), "inviter")).not.toBe(x);
    expect(sasMatches("1234 5678", "12345678")).toBe(true);
    expect(sasMatches("1234 5678", " 1234-5678 ")).toBe(true);
    expect(sasMatches("1234 5678", "1234 5679")).toBe(false);
    expect(sasMatches("1234 5678", "1234567")).toBe(false);
    expect(sasMatches("1234 5678", "y")).toBe(false);
    expect(sasMatches("1234 5678", "")).toBe(false);
  });
});

/* helpers for the negative tests above */

function confirmSigOf(imposter: JoinerPairing, joiner: JoinerPairing): string {
  // A signature by the imposter over the real transcript.
  const t = (joiner as unknown as { t: Uint8Array }).t;
  (imposter as unknown as { t: Uint8Array }).t = t;
  return (imposter.confirm() as Extract<PairMessage, { type: "confirm" }>).sig;
}
