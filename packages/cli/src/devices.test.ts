import { ConvenoError } from "@conveno/core";
import { type DeviceId, type PairStatus, RpcErrorCode } from "@conveno/protocol";
import { afterEach, describe, expect, it } from "vitest";
import type { Ctx } from "./ctx.js";
import { main } from "./main.js";
import { type TestCtx, testCtx } from "./test-utils.js";

const A = "01KB0000000000000000000001";
const B = "01KB0000000000000000000002" as DeviceId;
const FP = "0a1b 2c3d 4e5f 6a7b 8c9d 0e1f 2a3b 4c5d";

const ctxs: TestCtx[] = [];
afterEach(async () => {
  for (const c of ctxs.splice(0)) await c.cleanup();
});

const HEAD = "ab".repeat(32);
const OTHER = "cd".repeat(32);
const CONFLICT = {
  kind: "split_view" as const,
  detail: "tablet holds a device list (length 5) that does not match this device's.",
  local: { head: HEAD, length: 4 },
  relay: { head: HEAD, length: 4 },
  peer: {
    deviceId: "01KB0000000000000000000003" as DeviceId,
    name: "tablet",
    head: OTHER,
    length: 5,
  },
  at: "2026-11-30T10:00:00.000Z",
};

/**
 * A daemon client double: each pairStatus call returns the next state in `states`. The other
 * device's code is "8765 4321"; a wrong one keeps the pairing in `confirm` with an error.
 */
function fakeClient(states: PairStatus[], calls: string[], conflict = false) {
  let i = 0;
  const next = () => states[Math.min(i++, states.length - 1)] as PairStatus;
  return {
    "devices.pair": async (p: { role: string }) => {
      calls.push(`pair ${p.role}`);
      return next();
    },
    "devices.pairStatus": async () => next(),
    "devices.pairConfirm": async (p: { accept: boolean; code?: string }) => {
      calls.push(`confirm ${p.accept}${p.code ? ` ${p.code}` : ""}`);
      if (!p.accept) return { ...next(), state: "failed", error: "declined" };
      if (p.code !== "8765 4321") {
        return { pairingId: "P1", role: "invite", state: "confirm", error: "wrong code" };
      }
      return next();
    },
    "devices.accept": async (p: { head: string }) => {
      calls.push(`accept ${p.head}`);
      return { list: { head: p.head, length: 5 }, member: true };
    },
    "devices.list": async () => ({
      devices: [
        { deviceId: A, name: "laptop", fingerprint: FP, self: true, online: true, sessions: 0 },
        { deviceId: B, name: "desktop", fingerprint: FP, self: false, online: true, sessions: 2 },
      ],
      revoked: [],
      list: { head: HEAD, length: 4 },
      ...(conflict ? { conflict: CONFLICT } : {}),
    }),
    "devices.revoke": async (p: { device: string }) => {
      calls.push(`revoke ${p.device}`);
      return { revoked: { deviceId: B, name: "desktop" } };
    },
    "devices.reset": async () => {
      calls.push("reset");
      return { reset: true as const };
    },
    "relay.status": async () => ({
      state: "connected",
      relayUrl: "wss://relay.conveno.dev/v1/connect",
      device: { deviceId: A, name: "laptop", fingerprint: FP },
      peers: [
        { deviceId: B, name: "desktop", fingerprint: FP, self: false, online: true, sessions: 2 },
      ],
      list: { head: HEAD, length: 4 },
      ...(conflict ? { conflict: CONFLICT } : {}),
    }),
    close: async () => undefined,
  };
}

const base = { pairingId: "P1", role: "invite" as const };
const flow: PairStatus[] = [
  { ...base, state: "waiting" },
  {
    ...base,
    state: "confirm",
    sas: "1234 5678",
    peer: { deviceId: B, name: "desktop", fingerprint: FP },
  },
  { ...base, state: "waiting_peer" },
  { ...base, state: "done", peer: { deviceId: B, name: "desktop", fingerprint: FP } },
];

async function ctxWith(states: PairStatus[], over: Partial<Ctx> = {}, conflict = false) {
  const calls: string[] = [];
  const c = await testCtx({
    interactive: true,
    connect: (async () => fakeClient(states, calls, conflict)) as unknown as Ctx["connect"],
    ...over,
  });
  ctxs.push(c);
  return { c, calls };
}

describe("conveno devices pair", () => {
  it("shows this device's code and pairs once the other device's code is typed", async () => {
    const answers = ["1234 5678", "8765 4321"];
    const questions: string[] = [];
    const { c, calls } = await ctxWith(flow, {
      confirm: async () => {
        throw new Error("no yes/no question in pairing");
      },
      prompt: async (q) => {
        questions.push(q);
        return answers.shift() ?? "";
      },
    });
    expect(await main(["devices", "pair"], c)).toBe(0);
    expect(c.outText()).toContain("Type this code on the other computer");
    expect(c.outText()).toContain("1234 5678");
    expect(c.outText()).toContain("Paired.");
    // Typing this device's own code is refused; the other device's code is accepted.
    expect(c.errText()).toContain("wrong code");
    expect(questions).toHaveLength(2);
    expect(calls).toEqual(["pair invite", "confirm true 1234 5678", "confirm true 8765 4321"]);
  });

  it("stops when the owner leaves the code empty", async () => {
    const { c, calls } = await ctxWith(flow, { prompt: async () => "" });
    expect(await main(["devices", "join"], c)).toBe(1);
    expect(calls).toEqual(["pair join", "confirm false"]);
    expect(c.errText()).toContain("Pairing did not finish");
  });

  it("says the plan's limit and where to change it when the relay turns a computer away", async () => {
    const text = "Free links 2 computers. Pro links as many as you like.";
    const { c } = await ctxWith([
      { pairingId: "P1", role: "join", state: "failed", error: text, reason: "device_limit" },
    ]);
    expect(await main(["devices", "join"], c)).toBe(1);
    expect(c.errText()).toContain(text);
    expect(c.errText()).toContain("/account");
    expect(c.errText()).not.toContain("Pairing did not finish");
  });

  it("says to sign in, not to check the relay, when nobody is signed in", async () => {
    const calls: string[] = [];
    const client = {
      ...fakeClient(flow, calls),
      "devices.pair": async () => {
        throw new ConvenoError(
          RpcErrorCode.PermissionRequired,
          'Not logged in. Run "conveno login".',
          "signed_out",
        );
      },
    };
    const c = await testCtx({
      interactive: true,
      connect: (async () => client) as unknown as Ctx["connect"],
    });
    ctxs.push(c);
    expect(await main(["devices", "pair"], c)).toBe(1);
    expect(c.errText()).toContain("Sign in to link your computers");
    expect(c.errText()).toContain("conveno login");
    expect(c.errText()).not.toContain("relay status");
  });

  it("needs a terminal and has no flag to skip the comparison", async () => {
    const { c, calls } = await ctxWith(flow, { interactive: false });
    expect(await main(["devices", "pair", "--yes"], c)).toBe(2);
    expect(calls).toEqual([]);
    expect(c.errText()).toContain("Pairing needs a terminal");
  });
});

describe("conveno devices and relay status", () => {
  it("lists devices", async () => {
    const { c } = await ctxWith(flow);
    expect(await main(["devices"], c)).toBe(0);
    expect(c.outText()).toContain("laptop (this computer)");
    expect(c.outText()).toContain("desktop");
    expect(c.outText()).toContain(FP);
  });

  it("revokes with --yes, and asks without it", async () => {
    const { c, calls } = await ctxWith(flow, { interactive: false });
    expect(await main(["devices", "revoke", "desktop"], c)).toBe(2);
    expect(calls).toEqual([]);
    expect(await main(["devices", "revoke", "desktop", "--yes"], c)).toBe(0);
    expect(calls).toEqual(["revoke desktop"]);
    expect(c.outText()).toContain("The relay refuses it from now on");
  });

  it("resets this device's list only with a confirmation", async () => {
    const { c, calls } = await ctxWith(flow, { interactive: false }, true);
    expect(await main(["devices", "reset"], c)).toBe(2);
    expect(calls).toEqual([]);
    expect(await main(["devices", "reset", "--yes"], c)).toBe(0);
    expect(calls).toEqual(["reset"]);
    expect(c.outText()).toContain("forgot its list");
  });

  it("shows the device list head, and alerts loudly on a conflict", async () => {
    const quiet = await ctxWith(flow);
    expect(await main(["devices"], quiet.c)).toBe(0);
    expect(quiet.c.outText()).toContain(HEAD);
    const { c } = await ctxWith(flow, {}, true);
    expect(await main(["devices"], c)).toBe(1);
    expect(c.errText()).toContain("Your computer list has a conflict");
    expect(c.errText()).toContain("different lists");
    expect(c.errText()).toContain("tablet");
    expect(c.errText()).toContain(OTHER.slice(0, 16));
    expect(c.errText()).toContain("conveno devices accept <head>");
    expect(c.errText()).toContain("conveno devices reset");
    const status = await ctxWith(flow, {}, true);
    expect(await main(["relay", "status"], status.c)).toBe(1);
    expect(status.c.errText()).toContain("Your computer list has a conflict");
  });

  it("accepts the relay's list only with a full head and a confirmation", async () => {
    const { c, calls } = await ctxWith(flow, { interactive: false }, true);
    expect(await main(["devices", "accept"], c)).toBe(2);
    expect(await main(["devices", "accept", OTHER.slice(0, 16), "--yes"], c)).toBe(2);
    expect(await main(["devices", "accept", OTHER], c)).toBe(2);
    expect(calls).toEqual([]);
    expect(await main(["devices", "accept", OTHER, "--yes"], c)).toBe(0);
    expect(calls).toEqual([`accept ${OTHER}`]);
    expect(c.outText()).toContain("Accepted.");
  });

  it("says how to update when the relay wants a newer Conveno", async () => {
    const detail = "Update Conveno to keep using your other computers: npm i -g @conveno/cli@next";
    const { c } = await ctxWith(flow, {
      connect: (async () => ({
        ...fakeClient(flow, []),
        "relay.status": async () => ({
          state: "upgrade_required",
          detail,
          relayUrl: "wss://relay.conveno.dev/v1/connect",
          device: { deviceId: A, name: "laptop", fingerprint: FP },
          peers: [],
        }),
      })) as unknown as Ctx["connect"],
    });
    expect(await main(["relay", "status"], c)).toBe(0);
    expect(c.outText()).toContain("off, Conveno needs an update");
    expect(c.outText()).toContain(detail);
  });

  it("shows no fingerprint for a device that has not paired, since it can still change", async () => {
    const { c } = await ctxWith(flow, {
      connect: (async () => ({
        ...fakeClient(flow, []),
        "devices.list": async () => ({
          devices: [
            { deviceId: A, name: "laptop", fingerprint: FP, self: true, online: true, sessions: 0 },
          ],
          revoked: [],
        }),
        "relay.status": async () => ({
          state: "connected",
          relayUrl: "wss://relay.conveno.dev/v1/connect",
          device: { deviceId: A, name: "laptop", fingerprint: FP },
          peers: [],
        }),
      })) as unknown as Ctx["connect"],
    });
    expect(await main(["devices"], c)).toBe(0);
    expect(await main(["relay", "status"], c)).toBe(0);
    expect(c.outText()).toContain("set when you pair");
    expect(c.outText()).not.toContain(FP);
  });

  it("prints the relay state", async () => {
    const { c } = await ctxWith(flow);
    expect(await main(["relay", "status"], c)).toBe(0);
    expect(c.outText()).toContain("relay: connected");
    expect(c.outText()).toContain("desktop");
    expect(c.outText()).toContain("online, 2 sessions");
  });
});
