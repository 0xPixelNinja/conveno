import { newDeviceId } from "@conveno/protocol";
import { describe, expect, it } from "vitest";
import { encodeFields } from "./bytes.js";
import { appendAdd, type ChainEntry, createChain, verifyChain } from "./devicelist.js";
import {
  type DeviceIdentity,
  type DevicePublic,
  encodeDevice,
  generateIdentity,
  publicRecord,
} from "./identity.js";
import {
  compareSas,
  decodePairMessage,
  encodePairMessage,
  GENESIS_LIST,
  NewComputerPairing,
  OldComputerPairing,
  type PairMessage,
} from "./pairing.js";

const TS = 1_800_000_000_000;

function device(name: string): { id: DeviceIdentity; pub: DevicePublic } {
  const id = generateIdentity(newDeviceId());
  return { id, pub: publicRecord(id, name) };
}

/** Send a message through an encode/decode round trip, as the relay would carry it. */
const wire = (m: PairMessage): PairMessage => decodePairMessage(encodePairMessage(m));

/** The first four steps; the old computer holds `chain` (a one-entry list unless "none"). */
function link(chainOption?: "none") {
  const a = device("laptop");
  const b = device("desktop");
  const chain = chainOption === "none" ? undefined : createChain(a.id, a.pub, TS);
  const old = new OldComputerPairing(a.id, a.pub);
  const fresh = new NewComputerPairing(b.id, b.pub, "windows");
  old.onCommit(wire(fresh.commit()));
  const offer = wire(old.offer(chain)) as Extract<PairMessage, { type: "offer" }>;
  const reveal = wire(fresh.onOffer(offer)) as Extract<PairMessage, { type: "reveal" }>;
  old.onReveal(reveal);
  return { a, b, old, fresh, chain: chain as ChainEntry[], offer, reveal };
}

const welcomeOf = (fresh: NewComputerPairing, chain: ChainEntry[]): PairMessage => ({
  type: "welcome",
  pairingId: fresh.pairingId,
  chain,
});

describe("linking", () => {
  it("both sides show the same 8-digit number and the new computer ends up in the list", () => {
    const { a, b, old, fresh, chain } = link();
    expect(old.sas).toMatch(/^\d{4} \d{4}$/);
    expect(fresh.sas).toBe(old.sas);
    expect(old.peer).toEqual(b.pub);
    expect(fresh.peer).toEqual(a.pub);
    old.onConfirm(wire(fresh.confirm()));
    expect(old.newHasConfirmed).toBe(true);
    const done = old.welcome(chain, TS + 1);
    const got = fresh.onWelcome(wire(done.message));
    expect(got.chain).toEqual(done.chain);
    expect([...got.state.members.keys()].sort()).toEqual([a.pub.deviceId, b.pub.deviceId].sort());
    expect(got.state.members.get(b.pub.deviceId)?.addedBy).toBe(a.pub.deviceId);
  });

  it("the old computer sees the hint before it offers anything", () => {
    const a = device("laptop");
    const b = device("desktop");
    const old = new OldComputerPairing(a.id, a.pub);
    const fresh = new NewComputerPairing(b.id, b.pub, "macos");
    expect(() => old.offer(undefined)).toThrow(/No commit/);
    old.onCommit(wire(fresh.commit()));
    expect(old.hint).toEqual({ name: "desktop", platform: "macos" });
    expect(() => old.onCommit(fresh.commit())).toThrow(/another computer/);
  });

  it("an old computer with no list offers the genesis form and the welcome starts the list", () => {
    const { a, b, old, fresh, offer } = link("none");
    expect(offer.list).toEqual(GENESIS_LIST);
    old.onConfirm(fresh.confirm());
    const got = fresh.onWelcome(old.welcome(undefined, TS).message);
    expect(got.chain.length).toBe(2);
    expect(got.state.members.has(a.pub.deviceId)).toBe(true);
    expect(got.state.members.has(b.pub.deviceId)).toBe(true);
  });

  describe("the number", () => {
    it("is the documented transcript through SHA-256, as 8 digits", () => {
      const { a, b, old, fresh, offer, reveal } = link();
      const expected = encodeFields(
        "conveno/1 pairing-compare",
        offer.pairingId,
        encodeDevice(a.pub),
        encodeDevice(b.pub),
        offer.nonce,
        reveal.nonce,
        offer.list.head,
        offer.list.length,
      );
      expect(old.transcript).toEqual(expected);
      expect(fresh.transcript).toEqual(expected);
    });

    it("has fixed vectors", () => {
      const vectors: [string, string][] = [
        ["", "2597 5281"],
        ["conveno", "5781 3379"],
        ["conveno/1 pairing-compare", "4714 7279"],
      ];
      for (const [text, number] of vectors) {
        expect(compareSas(new TextEncoder().encode(text))).toBe(number);
      }
    });

    it("is separated from the other hashes made over the same transcript", async () => {
      const t = new TextEncoder().encode("transcript");
      const digits = (bytes: Uint8Array) => {
        let n = 0n;
        for (let i = 0; i < 8; i++) n = (n << 8n) | BigInt(bytes[i] as number);
        const d = (n % 10n ** 8n).toString().padStart(8, "0");
        return `${d.slice(0, 4)} ${d.slice(4)}`;
      };
      const sha = async (b: Uint8Array) =>
        new Uint8Array(await crypto.subtle.digest("SHA-256", b as Uint8Array<ArrayBuffer>));
      const under = (label: string) => sha(encodeFields(label, t));
      expect(compareSas(t)).toBe(digits(await under("conveno/1 pairing-compare-sas")));
      expect(compareSas(t)).not.toBe(digits(await sha(t)));
      expect(compareSas(t)).not.toBe(digits(await under("conveno/1 pairing-sas")));
      expect(compareSas(t)).not.toBe(digits(await under("conveno/1 pairing-confirm")));
    });
  });

  it("a man in the middle running two sessions matches only by luck", () => {
    const a = device("laptop");
    const b = device("desktop");
    const m = device("mallory");
    const chainA = createChain(a.id, a.pub, TS);
    const chainM = createChain(m.id, m.pub, TS);
    const runs = 2_000;
    let same = 0;
    let full = 0;
    for (let i = 0; i < runs; i++) {
      const oldA = new OldComputerPairing(a.id, a.pub);
      const mAsNew = new NewComputerPairing(m.id, m.pub, "linux");
      const mAsOld = new OldComputerPairing(m.id, m.pub);
      const newB = new NewComputerPairing(b.id, b.pub, "windows");
      // Toward the old computer, Mallory is a new computer; toward the new one, an old one.
      oldA.onCommit(mAsNew.commit());
      oldA.onReveal(mAsNew.onOffer(oldA.offer(chainA)));
      mAsOld.onCommit(newB.commit());
      mAsOld.onReveal(newB.onOffer(mAsOld.offer(chainM)));
      const ta = oldA.transcript as Uint8Array;
      const tb = newB.transcript as Uint8Array;
      if (compareSas(ta, 2) === compareSas(tb, 2)) same++;
      if (compareSas(ta) === compareSas(tb)) full++;
    }
    // One in 100 for two digits: about 20 of 2,000, with a standard deviation of about 4.5.
    expect(same).toBeGreaterThan(4);
    expect(same).toBeLessThan(42);
    expect(full).toBe(0);
  });

  it("refuses a reveal whose name differs from the hint", () => {
    const a = device("laptop");
    const b = device("desktop");
    const old = new OldComputerPairing(a.id, a.pub);
    const fresh = new NewComputerPairing(b.id, b.pub, "linux");
    const commit = fresh.commit() as Extract<PairMessage, { type: "commit" }>;
    old.onCommit({ ...commit, hint: { ...commit.hint, name: "Admin console" } });
    const reveal = fresh.onOffer(old.offer(undefined));
    expect(() => old.onReveal(reveal)).toThrow(/differs from the request/);
    expect(old.sas).toBeUndefined();
  });

  it("refuses a reveal that does not match the commitment", () => {
    const a = device("laptop");
    const b = device("desktop");
    const m = { ...device("mallory").pub, name: b.pub.name };
    const old = new OldComputerPairing(a.id, a.pub);
    const fresh = new NewComputerPairing(b.id, b.pub, "linux");
    old.onCommit(fresh.commit());
    const reveal = fresh.onOffer(old.offer(undefined));
    expect(() => old.onReveal({ ...reveal, device: m } as PairMessage)).toThrow(
      /does not match its commitment/,
    );
  });

  it("refuses a reveal before an offer", () => {
    const a = device("laptop");
    const b = device("desktop");
    const old = new OldComputerPairing(a.id, a.pub);
    const fresh = new NewComputerPairing(b.id, b.pub, "linux");
    const stray = new OldComputerPairing(a.id, a.pub);
    old.onCommit(fresh.commit());
    stray.onCommit(fresh.commit());
    expect(() => old.onReveal(fresh.onOffer(stray.offer(undefined)))).toThrow(/No offer/);
  });

  it("the new computer takes the first offer only", () => {
    const { fresh, offer } = link();
    expect(() => fresh.onOffer(offer)).toThrow(/already accepted/);
  });

  it("refuses a confirm not signed by the new computer's key", () => {
    const { old, fresh, chain } = link();
    const m = device("mallory");
    // The same transcript, signed by another key.
    const imposter = new NewComputerPairing(m.id, m.pub, "linux");
    (imposter as unknown as { t: Uint8Array }).t = fresh.transcript as Uint8Array;
    expect(() => old.onConfirm({ ...imposter.confirm(), pairingId: fresh.pairingId })).toThrow(
      /confirmation signature/,
    );
    expect(() => old.welcome(chain, TS)).toThrow(/has not confirmed/);
  });

  describe("the welcome", () => {
    it("is refused when its list is not the offered one (wrong head)", () => {
      const { a, b, old, fresh } = link();
      old.onConfirm(fresh.confirm());
      // A list of the offered length, with another history.
      const chain = appendAdd(createChain(a.id, a.pub, TS + 5), a.id, b.pub, TS + 7);
      expect(chain.length).toBe(2);
      expect(() => fresh.onWelcome(welcomeOf(fresh, chain))).toThrow(/not the one offered/);
    });

    it("is refused when it has more entries than the offer allows", () => {
      const { a, b, old, fresh, chain } = link();
      old.onConfirm(fresh.confirm());
      const longer = appendAdd(
        appendAdd(chain, a.id, device("c").pub, TS + 1),
        a.id,
        b.pub,
        TS + 2,
      );
      expect(() => fresh.onWelcome(welcomeOf(fresh, longer))).toThrow(/not the one offered/);
    });

    it("is refused after a genesis offer when it carries a longer list", () => {
      const { a, b, old, fresh } = link("none");
      old.onConfirm(fresh.confirm());
      const two = appendAdd(createChain(a.id, a.pub, TS), a.id, device("c").pub, TS);
      const chain = appendAdd(two, a.id, b.pub, TS);
      expect(() => fresh.onWelcome(welcomeOf(fresh, chain))).toThrow(/not the one offered/);
    });

    it("is refused from anyone but the confirmed old computer", () => {
      const { old, fresh } = link();
      old.onConfirm(fresh.confirm());
      const m = device("mallory");
      const lead = appendAdd(createChain(m.id, m.pub, TS), m.id, device("x").pub, TS);
      const chain = appendAdd(lead.slice(0, 1), m.id, fresh.record, TS);
      expect(() => fresh.onWelcome(welcomeOf(fresh, chain))).toThrow();
    });

    it("is refused when it adds different keys", () => {
      const { a, old, fresh, chain } = link();
      old.onConfirm(fresh.confirm());
      const other = appendAdd(chain, a.id, device("desktop").pub, TS);
      expect(() => fresh.onWelcome(welcomeOf(fresh, other))).toThrow(/does not add this device/);
    });

    it("is not built when the old computer's list moved since the offer", () => {
      const { a, old, fresh, chain } = link();
      old.onConfirm(fresh.confirm());
      const moved = appendAdd(chain, a.id, device("x").pub, TS + 1);
      expect(() => old.welcome(moved, TS + 2)).toThrow(/changed since the offer/);
      expect(() => old.welcome(undefined, TS + 2)).toThrow(/changed since the offer/);
    });

    it("builds a list that verifies", () => {
      const { old, fresh, chain } = link();
      old.onConfirm(fresh.confirm());
      expect(verifyChain(old.welcome(chain, TS + 1).chain).members.size).toBe(2);
    });
  });

  it("abort carries only a known reason", () => {
    const pairingId = "ab".repeat(16);
    const ok = decodePairMessage(encodePairMessage({ type: "abort", pairingId, reason: "busy" }));
    expect(ok.type).toBe("abort");
    for (const reason of ["outdated", "", "wrong_code"]) {
      expect(() =>
        decodePairMessage(encodePairMessage({ type: "abort", pairingId, reason } as never)),
      ).toThrow(/malformed/);
    }
  });

  it("refuses commits without a hint and offers without a (consistent) list", () => {
    const { fresh, offer } = link();
    const { hint: _h, ...commit } = fresh.commit() as Extract<PairMessage, { type: "commit" }>;
    expect(() => decodePairMessage(encodePairMessage(commit as never))).toThrow(/malformed/);
    const { list: _l, ...noList } = offer;
    expect(() => decodePairMessage(encodePairMessage(noList as never))).toThrow(/malformed/);
    const lie = { ...offer, list: { head: "ab".repeat(32), length: 0 } };
    expect(() => decodePairMessage(encodePairMessage(lie as never))).toThrow(/malformed/);
  });

  it("refuses malformed pairing data", () => {
    expect(() => decodePairMessage("bm90IGpzb24=")).toThrow(/malformed/);
  });
});
