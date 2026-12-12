import { newDeviceId } from "@conveno/protocol";
import { describe, expect, it } from "vitest";
import {
  appendAdd,
  appendApprover,
  appendOps,
  appendRename,
  appendRevoke,
  type ChainEntry,
  chainHead,
  createChain,
  entryHash,
  forkPoint,
  headMatches,
  isExtension,
  MAX_ADDS,
  MAX_APPROVERS,
  MAX_RENAMES,
  verifyChain,
  type WebAddRequest,
  webAddChallenge,
  webAddEntry,
} from "./devicelist.js";
import {
  type DeviceIdentity,
  type DevicePublic,
  generateIdentity,
  publicRecord,
} from "./identity.js";
import { type AssertOptions, softApprover } from "./test-webauthn.js";

const TS = 1_800_000_000_000;

function device(name: string): { id: DeviceIdentity; pub: DevicePublic } {
  const id = generateIdentity(newDeviceId());
  return { id, pub: publicRecord(id, name) };
}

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
      sig: `${e.sig?.startsWith("A") ? "B" : "A"}${e.sig?.slice(1)}`,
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

describe("approvers and web adds", () => {
  /** A list of one computer with one approver, and the entry a web approval would add. */
  function setup(alg: -7 | -8 = -7) {
    const a = device("a");
    const n = device("new");
    const ap = softApprover(alg);
    const base = appendApprover(createChain(a.id, a.pub, TS), a.id, ap.approver, TS + 1);
    const req = (chain: ChainEntry[]): WebAddRequest => ({
      seq: chain.length,
      prev: chainHead(chain).head,
      ts: TS + 2,
      device: n.pub,
    });
    const web = (chain: ChainEntry[], o?: AssertOptions, who = ap) => {
      const r = req(chain);
      return webAddEntry(r, who.approver.approverId, who.assert(webAddChallenge(r), o));
    };
    return { a, n, ap, base, req, web };
  }

  for (const alg of [-7, -8] as const) {
    it(`a web add by an ${alg === -7 ? "ES256" : "Ed25519"} approver verifies, and says it is from the web`, () => {
      const { base, web, n, ap } = setup(alg);
      const state = verifyChain([...base, web(base)]);
      const m = state.members.get(n.pub.deviceId);
      expect(m?.via).toBe("web");
      expect(m?.addedBy).toBe(ap.approver.approverId);
      expect(state.approvers.size).toBe(1);
      expect(state.members.size).toBe(2);
    });
  }

  it("a web add that fails a verify rule is refused", () => {
    const { base, web } = setup();
    const cases: [string, AssertOptions, RegExp][] = [
      ["wrong origin", { origin: "https://evil.example" }, /origin/],
      ["wrong rpId", { rpId: "evil.example" }, /relying party/],
      ["no user verification", { flags: 0x01 }, /not verified/],
      ["no user presence", { flags: 0x04 }, /not present/],
      ["wrong type", { type: "webauthn.create" }, /type/],
      ["cross-origin", { crossOrigin: true }, /cross-origin/],
    ];
    for (const [what, o, why] of cases) {
      expect(() => verifyChain([...base, web(base, o)]), what).toThrow(why);
    }
  });

  it("a web add whose challenge is for another position or another device is refused", () => {
    const { base, web, req, ap } = setup();
    const r = req(base);
    const sign = (x: WebAddRequest) => ap.assert(webAddChallenge(x));
    const entry = (x: WebAddRequest) => webAddEntry(r, ap.approver.approverId, sign(x));
    expect(() => verifyChain([...base, entry({ ...r, seq: r.seq + 1 })])).toThrow(/challenge/);
    expect(() => verifyChain([...base, entry({ ...r, prev: "ab".repeat(32) })])).toThrow(
      /challenge/,
    );
    expect(() => verifyChain([...base, entry({ ...r, device: device("other").pub })])).toThrow(
      /challenge/,
    );
    expect(() => verifyChain([...base, entry({ ...r, ts: r.ts + 1 })])).toThrow(/challenge/);
    expect(verifyChain([...base, web(base)]).length).toBe(3);
  });

  it("an assertion cannot be replayed at another position in the chain", () => {
    const { a, base, web, n } = setup();
    const entry = web(base);
    // The same assertion after one more entry, with seq and prev fixed up.
    const longer = appendAdd(base, a.id, device("x").pub, TS + 1);
    const moved = { ...entry, seq: longer.length, prev: chainHead(longer).head };
    expect(() => verifyChain([...longer, moved])).toThrow(/challenge/);
    // And a second add of the same device by the same assertion is refused.
    const first = [...base, entry];
    const again = { ...entry, seq: 3, prev: chainHead(first).head };
    expect(() => verifyChain([...first, again])).toThrow();
    expect(first.at(-1)?.device?.deviceId).toBe(n.pub.deviceId);
  });

  it("a revoked approver cannot approve any more", () => {
    const { a, base, web, ap } = setup();
    const revoked = appendRevoke(base, a.id, ap.approver.approverId, TS + 3);
    const state = verifyChain(revoked);
    expect(state.approvers.size).toBe(0);
    expect(state.revokedApprovers.has(ap.approver.approverId)).toBe(true);
    expect(state.members.size).toBe(1);
    const late = web(revoked);
    expect(() => verifyChain([...revoked, late])).toThrow(/not active/);
  });

  it("an approver cannot sign a revoke, an approver or a device add with a signature", () => {
    const { a, n, ap, base } = setup();
    const withDevice = appendAdd(base, a.id, n.pub, TS + 2);
    const hand = (e: Partial<ChainEntry>): ChainEntry => ({
      seq: withDevice.length,
      prev: chainHead(withDevice).head,
      op: "revoke",
      target: n.pub.deviceId,
      by: ap.approver.approverId,
      ts: TS + 3,
      sig: (withDevice[1] as ChainEntry).sig,
      ...e,
    });
    expect(() => verifyChain([...withDevice, hand({})])).toThrow(/not an active member/);
    const other = softApprover(-8, "Key").approver;
    expect(() =>
      verifyChain([...withDevice, hand({ op: "approver", target: undefined, approver: other })]),
    ).toThrow(/not an active member/);
    const rev = webEntryAs(hand({}), ap.assert(new Uint8Array(32)));
    expect(() => verifyChain([...withDevice, rev])).toThrow(/not an add/);
  });

  it("allows at most 4 active approvers, and room again after a revoke", () => {
    const { a, base } = setup();
    let chain = base;
    const extra = Array.from({ length: MAX_APPROVERS - 1 }, (_, i) => softApprover(-7, `k${i}`));
    for (const x of extra) chain = appendApprover(chain, a.id, x.approver, TS + 2);
    expect(verifyChain(chain).approvers.size).toBe(MAX_APPROVERS);
    expect(() => appendApprover(chain, a.id, softApprover(-8, "fifth").approver, TS + 3)).toThrow(
      /more than 4 approvers/,
    );
    chain = appendRevoke(
      chain,
      a.id,
      (extra[0] as (typeof extra)[number]).approver.approverId,
      TS + 3,
    );
    chain = appendApprover(chain, a.id, softApprover(-8, "again").approver, TS + 4);
    expect(verifyChain(chain).approvers.size).toBe(MAX_APPROVERS);
  });

  it("refuses an approver id or credential that is already in the list, and bad keys", () => {
    const { a, base, ap } = setup();
    expect(() => appendApprover(base, a.id, ap.approver, TS + 2)).toThrow(/already in the list/);
    const sameKey = { ...softApprover(-7).approver, credentialId: ap.approver.credentialId };
    expect(() => appendApprover(base, a.id, sameKey, TS + 2)).toThrow(/reuses a key/);
    const ofDevice = { ...softApprover(-7).approver, approverId: a.pub.deviceId };
    expect(() => appendApprover(base, a.id, ofDevice, TS + 2)).toThrow(/already in the list/);
    const badKey = { ...softApprover(-7).approver, alg: -8 as const };
    expect(() => appendApprover(base, a.id, badKey, TS + 2)).toThrow(/Ed25519/);
    const badOrigin = { ...softApprover(-7).approver, origin: "https://evil.test" };
    expect(() => appendApprover(base, a.id, badOrigin, TS + 2)).toThrow(/outside/);
  });

  it("an id of an approver cannot become a device", () => {
    const { a, base, ap } = setup();
    const imposter = { ...device("x").pub, deviceId: ap.approver.approverId };
    expect(() => appendAdd(base, a.id, imposter, TS + 2)).toThrow(/already in the list/);
  });

  it("the hash of a web add covers its assertion, and a trusted prefix skips only its check", () => {
    const { base, web } = setup();
    const entry = web(base);
    const other = { ...entry, web: { ...(entry.web as ChainEntry["web"] & object) } };
    other.web.signature = `${other.web.signature.startsWith("A") ? "B" : "A"}${other.web.signature.slice(1)}`;
    expect(entryHash(other)).not.toBe(entryHash(entry));
    expect(() => verifyChain([...base, other])).toThrow(/web approval/);
    expect(verifyChain([...base, other], { trustedPrefix: 3 }).length).toBe(3);
  });

  it("an add has a signature or a web approval, never both or none", () => {
    const { a, base, web } = setup();
    const entry = web(base);
    const signed = appendAdd(base, a.id, device("y").pub, TS + 2).at(-1) as ChainEntry;
    expect(() => verifyChain([...base, { ...entry, sig: signed.sig }])).toThrow(/exactly one/);
    expect(() => verifyChain([...base, { ...entry, web: undefined }])).toThrow(/exactly one/);
  });

  it("an approver does not count as the last active member", () => {
    const { a, base, ap } = setup();
    expect(() => appendRevoke(base, a.id, a.pub.deviceId, TS + 2)).toThrow(/last active device/);
    expect(verifyChain(appendRevoke(base, a.id, ap.approver.approverId, TS + 2))).toBeDefined();
  });
});

/** An entry with a `web` field in place of its signature, whatever its op. */
function webEntryAs(e: ChainEntry, web: NonNullable<ChainEntry["web"]>): ChainEntry {
  const { sig: _sig, ...rest } = e;
  return { ...rest, web };
}

describe("rename", () => {
  const pair = () => {
    const a = device("a");
    const b = device("b");
    return { a, b, chain: appendAdd(createChain(a.id, a.pub, TS), a.id, b.pub, TS + 1) };
  };

  it("a computer's new name shows in the member and stays through a revoke", () => {
    const { a, b, chain } = pair();
    const named = appendRename(chain, b.id, "Desk 2", TS + 2);
    expect(verifyChain(named).members.get(b.pub.deviceId)?.name).toBe("Desk 2");
    const gone = appendRevoke(named, a.id, b.pub.deviceId, TS + 3);
    expect(verifyChain(gone).revoked.get(b.pub.deviceId)?.device.name).toBe("Desk 2");
  });

  it("refuses a rename of another computer, a name that is not clean, or a non-member", () => {
    const { a, b, chain } = pair();
    expect(() =>
      appendOps(chain, a.id, [{ op: "rename", target: b.pub.deviceId, name: "Mine" }], TS + 2),
    ).toThrow(/other than its signer/);
    for (const name of ["<b>x</b>", " pad", "x\ny", "a".repeat(65)]) {
      expect(() => appendRename(chain, a.id, name, TS + 2), name).toThrow();
    }
    const gone = appendRevoke(chain, a.id, b.pub.deviceId, TS + 2);
    expect(() => appendRename(gone, b.id, "Late", TS + 3)).toThrow(/not an active member/);
  });

  it("the signature covers the name", () => {
    const { b, chain } = pair();
    const named = appendRename(chain, b.id, "Desk 2", TS + 2);
    const forged = [...named.slice(0, -1), { ...(named.at(-1) as ChainEntry), name: "Desk 3" }];
    expect(() => verifyChain(forged)).toThrow(/invalid signature/);
  });

  it("counts against its own cap, so renames cannot crowd out revokes", { timeout: 60_000 }, () => {
    const { a, b, chain } = pair();
    const ops = Array.from({ length: MAX_RENAMES }, (_, i) => ({
      op: "rename" as const,
      target: b.pub.deviceId,
      name: `n${i}`,
    }));
    const full = appendOps(chain, b.id, ops, TS + 2);
    expect(() => appendRename(full, b.id, "one more", TS + 3)).toThrow(/renames more than/);
    expect(verifyChain(appendRevoke(full, a.id, b.pub.deviceId, TS + 3)).members.size).toBe(1);
  });
});
