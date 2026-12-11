import type { PairStatus } from "@conveno/protocol";
import { describe, expect, it } from "vitest";
import { cancelPair, confirmPair, pairStatus, startPair, wordsOf } from "./pair.js";

const status = (over: Partial<PairStatus>): PairStatus => ({
  pairingId: "p1",
  role: "invite",
  state: "waiting",
  ...over,
});

function fake(script: PairStatus[]) {
  const calls: string[] = [];
  const seen: unknown[] = [];
  let i = 0;
  const next = () => script[Math.min(i++, script.length - 1)] as PairStatus;
  const record = (name: string, p: unknown): PairStatus => {
    calls.push(name);
    seen.push(p);
    return next();
  };
  return {
    calls,
    seen,
    client: {
      "devices.pair": async (p: unknown) => record("pair", p),
      "devices.pairStatus": async (p: unknown) => record("status", p),
      "devices.pairConfirm": async (p: unknown) => record("confirm", p),
    } as never,
  };
}

describe("pair", () => {
  it("splits the code into groups", () => {
    expect(wordsOf("1234 5678")).toEqual(["1234", "5678"]);
  });

  it("starts as the joining side when asked", async () => {
    const { client, seen } = fake([status({ role: "join", state: "confirm", sas: "1234 5678" })]);
    await startPair(client, { pollMs: 1, role: "join" });
    expect(seen[0]).toEqual({ role: "join" });
  });

  it("waits for the other machine, then gives the code and an expiry", async () => {
    const { client, seen } = fake([
      status({}),
      status({
        state: "confirm",
        sas: "1234 5678",
        peer: { deviceId: "d" as never, name: "laptop", fingerprint: "f" },
      }),
    ]);
    const r = await startPair(client, { pollMs: 1, now: () => 1_000_000 });
    expect(r.words).toEqual(["1234", "5678"]);
    expect(r.peerName).toBe("laptop");
    expect(r.expiresAt).toBe(new Date(1_000_000 + 300_000).toISOString());
    expect(seen[0]).toEqual({ role: "invite" });
  });

  it("fails with the daemon's words", async () => {
    const { client } = fake([status({ state: "failed", error: "Not on Pro" })]);
    await expect(startPair(client, { pollMs: 1 })).rejects.toThrow("Not on Pro");
  });

  it("gives up when nobody joins", async () => {
    let t = 0;
    const { client } = fake([status({})]);
    await expect(startPair(client, { pollMs: 1, now: () => (t += 200_000) })).rejects.toThrow(
      "Nobody joined",
    );
  });

  it("confirms with the typed code, and throws on a wrong one", async () => {
    const f = fake([
      status({ state: "confirm", sas: "1111 2222" }),
      status({ state: "confirm", sas: "1111 2222", error: "That is not the code. 2 tries left." }),
      status({ state: "waiting_peer" }),
      status({ state: "done" }),
    ]);
    await startPair(f.client, { pollMs: 1 });
    await expect(confirmPair(f.client, true, "0000 0000")).rejects.toThrow("2 tries left");
    expect((await confirmPair(f.client, true, "3333 4444")).state).toBe("waiting_peer");
    expect(f.seen.at(-1)).toEqual({ pairingId: "p1", accept: true, code: "3333 4444" });
    expect((await pairStatus(f.client))?.state).toBe("done");
  });

  it("declining sends accept false and forgets the pairing", async () => {
    const f = fake([status({ state: "confirm", sas: "1 2" }), status({ state: "failed" })]);
    await startPair(f.client, { pollMs: 1 });
    await confirmPair(f.client, false).catch(() => undefined);
    expect(f.seen.at(-1)).toEqual({ pairingId: "p1", accept: false });
    expect(await pairStatus(f.client)).toBeUndefined();
    await expect(confirmPair(f.client, true, "x")).rejects.toThrow("No pairing");
  });

  it("reports each status while waiting, with its notice", async () => {
    const f = fake([
      status({ notice: "Both computers are waiting." }),
      status({ state: "confirm", sas: "1 2" }),
    ]);
    const seen: (string | undefined)[] = [];
    await startPair(f.client, { pollMs: 1, onStatus: (s) => seen.push(s.notice) });
    expect(seen).toEqual(["Both computers are waiting."]);
  });

  it("stops while still waiting, and says when it had already linked", async () => {
    const f = fake([status({}), status({ state: "failed" })]);
    const started = startPair(f.client, { pollMs: 50 }).catch((e: Error) => e);
    await new Promise((r) => setTimeout(r, 5));
    expect(await cancelPair(f.client)).toBe("stopped");
    expect(f.seen.at(-1)).toEqual({ pairingId: "p1", accept: false });
    await started;
    const g = fake([status({ state: "confirm", sas: "1 2" }), status({ state: "done" })]);
    await startPair(g.client, { pollMs: 1 });
    expect(await cancelPair(g.client)).toBe("linked");
  });

  it("passes on the daemon's refusal to stop", async () => {
    const f = fake([status({ state: "confirm", sas: "1 2" })]);
    await startPair(f.client, { pollMs: 1 });
    (f.client as Record<string, unknown>)["devices.pairConfirm"] = async () => {
      throw new Error("Linking is almost done, so it can't be stopped now.");
    };
    await expect(cancelPair(f.client)).rejects.toThrow("almost done");
  });
});
