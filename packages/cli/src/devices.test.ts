import { ConvenoError } from "@conveno/core";
import { type DeviceId, type LinkRequest, type LinkStatus, RpcErrorCode } from "@conveno/protocol";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Ctx } from "./ctx.js";
import { main } from "./main.js";
import { type TestCtx, testCtx } from "./test-utils.js";
import { LINK_TEXT } from "./tui/pair.js";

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

const PEER = { deviceId: B, name: "desktop" };
const status = (over: Partial<LinkStatus> = {}): LinkStatus => ({
  linkId: "L1",
  state: "waiting",
  ...over,
});
const request = (over: Partial<LinkRequest> = {}): LinkRequest => ({
  requestId: "R1",
  deviceId: "01KB0000000000000000000009" as DeviceId,
  name: "Dev-PC",
  platform: "windows",
  since: "2026-12-12T10:00:00.000Z",
  state: "new",
  ...over,
});

/**
 * A daemon client double. `link` answers `devices.link` and then each status poll in turn;
 * `requests` answers each `devices.requests` call in turn. Every call that changes something is
 * recorded in `calls`.
 */
function fakeClient(
  link: LinkStatus[],
  calls: string[],
  conflict = false,
  requests: LinkRequest[][] = [],
  answers: Record<string, LinkRequest> = {},
) {
  let i = 0;
  let r = 0;
  const next = () => link[Math.min(i++, link.length - 1)] as LinkStatus;
  return {
    "devices.link": async () => {
      calls.push("link");
      return next();
    },
    "devices.linkStatus": async () => next(),
    "devices.linkAnswer": async (p: { accept: boolean }) => {
      calls.push(`linkAnswer ${p.accept}`);
      return p.accept
        ? status({ state: "waiting_peer", peer: PEER })
        : status({ state: "failed", reason: "cancelled" });
    },
    "devices.requests": async () => ({
      requests: requests[Math.min(r++, requests.length - 1)] ?? [],
    }),
    "devices.requestAnswer": async (p: { requestId: string; answer: string }) => {
      calls.push(`requestAnswer ${p.answer}`);
      return (answers[p.answer] ?? request({ state: "failed", reason: "declined" })) as LinkRequest;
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
      approvers: [],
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

const flow: LinkStatus[] = [
  status(),
  status({ state: "confirm", sas: "4821 0937", peer: PEER }),
  status({ state: "waiting_peer", peer: PEER }),
  status({ state: "done", peer: PEER }),
];

async function ctxWith(
  link: LinkStatus[],
  over: Partial<Ctx> = {},
  conflict = false,
  requests: LinkRequest[][] = [],
  answers: Record<string, LinkRequest> = {},
) {
  const calls: string[] = [];
  const c = await testCtx({
    interactive: true,
    connect: (async () =>
      fakeClient(link, calls, conflict, requests, answers)) as unknown as Ctx["connect"],
    ...over,
  });
  ctxs.push(c);
  return { c, calls };
}

/** Run a command on fake timers, so the polls between steps cost nothing. */
async function run(c: TestCtx, argv: string[]): Promise<number> {
  const done = main(argv, c);
  await vi.advanceTimersByTimeAsync(5000);
  return done;
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
});
afterEach(() => {
  vi.useRealTimers();
});

describe("conveno devices link", () => {
  it("shows the number and links once the person says it is the same", async () => {
    const asked: string[] = [];
    const { c, calls } = await ctxWith(flow, {
      confirm: async (q) => {
        asked.push(q);
        return true;
      },
    });
    expect(await run(c, ["devices", "link"])).toBe(0);
    expect(c.outText()).toContain("4821 0937");
    expect(c.outText()).toContain("Linked.");
    expect(calls).toEqual(["link", "linkAnswer true"]);
    expect(asked).toHaveLength(1);
  });

  it("stops and says nothing got linked when the number is not the same", async () => {
    const { c, calls } = await ctxWith(flow, { confirm: async () => false });
    expect(await run(c, ["devices", "link"])).toBe(1);
    expect(calls).toEqual(["link", "linkAnswer false"]);
    expect(c.errText()).toContain("Linking did not finish");
    expect(c.errText()).toContain(LINK_TEXT.mismatchMine);
  });

  it("says when none of the other computers is on", async () => {
    const { c } = await ctxWith(
      [status({ online: 0 }), status({ state: "failed", reason: "timeout" })],
      {},
    );
    expect(await run(c, ["devices", "link"])).toBe(1);
    expect(c.outText()).toContain("None of your other computers is on");
  });

  it("says the plan's limit and where to change it when the relay turns a computer away", async () => {
    const { c } = await ctxWith([
      status({ state: "failed", reason: "device_limit", error: "Free links 2 computers." }),
    ]);
    expect(await run(c, ["devices", "link"])).toBe(1);
    expect(c.errText()).toContain(LINK_TEXT.limit);
    expect(c.errText()).toContain("/account");
  });

  it("says to sign in, not to check the relay, when nobody is signed in", async () => {
    const calls: string[] = [];
    const client = {
      ...fakeClient(flow, calls),
      "devices.link": async () => {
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
    expect(await run(c, ["devices", "link"])).toBe(1);
    expect(c.errText()).toContain("Sign in to link");
    expect(c.errText()).toContain("conveno login");
    expect(c.errText()).not.toContain("relay status");
  });

  it("needs a terminal and has no flag to skip the comparison", async () => {
    const { c, calls } = await ctxWith(flow, { interactive: false });
    expect(await run(c, ["devices", "link", "--yes"])).toBe(2);
    expect(calls).toEqual([]);
    expect(c.errText()).toContain("Linking needs a terminal");
  });

  it("no longer has pair or join", async () => {
    const { c, calls } = await ctxWith(flow);
    expect(await run(c, ["devices", "pair"])).toBe(2);
    expect(await run(c, ["devices", "join"])).toBe(2);
    expect(calls).toEqual([]);
  });
});

describe("conveno devices approve", () => {
  const checking = request({ state: "confirm", sas: "4821 0937" });
  const answers = {
    check: checking,
    yes: request({ state: "waiting_peer", sas: "4821 0937" }),
    no: request({ state: "failed", reason: "mismatch" }),
  };

  it("waits for a request, shows its name and number, and says yes after a typed y", async () => {
    const asked: string[] = [];
    const { c, calls } = await ctxWith(
      [status()],
      {
        confirm: async (q) => {
          asked.push(q);
          return true;
        },
      },
      false,
      [[], [request()], [request({ state: "done" })]],
      answers,
    );
    expect(await run(c, ["devices", "approve"])).toBe(0);
    expect(c.outText()).toContain("Dev-PC (Windows)");
    expect(c.outText()).toContain("4821 0937");
    expect(c.outText()).toContain("is linked");
    expect(calls).toEqual(["requestAnswer check", "requestAnswer yes"]);
    expect(asked).toHaveLength(2);
  });

  it("answers Not me when the person does not want to check it", async () => {
    const { c, calls } = await ctxWith(
      [status()],
      { confirm: async () => false },
      false,
      [[request()]],
      answers,
    );
    expect(await run(c, ["devices", "approve"])).toBe(0);
    expect(calls).toEqual(["requestAnswer notme"]);
    expect(c.outText()).toContain("Nothing got linked");
  });

  it("answers no when the number is not the same", async () => {
    let n = 0;
    const { c, calls } = await ctxWith(
      [status()],
      { confirm: async () => n++ === 0 },
      false,
      [[request()]],
      answers,
    );
    expect(await run(c, ["devices", "approve"])).toBe(1);
    expect(calls).toEqual(["requestAnswer check", "requestAnswer no"]);
    expect(c.errText()).toContain("Dev-PC");
    expect(c.errText()).toContain("Nothing got linked");
  });

  it("needs a terminal", async () => {
    const { c, calls } = await ctxWith([status()], { interactive: false });
    expect(await run(c, ["devices", "approve"])).toBe(2);
    expect(calls).toEqual([]);
  });
});

describe("conveno devices requests", () => {
  it("lists the computers waiting for a yes, and says when none is", async () => {
    const some = await ctxWith([status()], {}, false, [[request()]]);
    expect(await run(some.c, ["devices", "requests"])).toBe(0);
    expect(some.c.outText()).toContain("Dev-PC (Windows)");
    expect(some.c.outText()).toContain("conveno devices approve");
    const none = await ctxWith([status()], {}, false, [[]]);
    expect(await run(none.c, ["devices", "requests"])).toBe(0);
    expect(none.c.outText()).toContain("No computer is asking");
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
    expect(c.outText()).toContain("The relay refuses it");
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
    expect(c.errText()).toContain("Your computer list has");
    expect(c.errText()).toContain("different lists");
    expect(c.errText()).toContain("tablet");
    expect(c.errText()).toContain(OTHER.slice(0, 16));
    expect(c.errText()).toContain("conveno devices accept <head>");
    expect(c.errText()).toContain("conveno devices reset");
    const status = await ctxWith(flow, {}, true);
    expect(await main(["relay", "status"], status.c)).toBe(1);
    expect(status.c.errText()).toContain("Your computer list has");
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
    expect(c.outText()).toContain("set when you link");
    expect(c.outText()).not.toContain(FP);
  });

  it("says signed out for a computer whose person signed out", async () => {
    const { c } = await ctxWith(flow, {
      connect: (async () => ({
        ...fakeClient(flow, []),
        "devices.list": async () => ({
          devices: [
            { deviceId: A, name: "laptop", fingerprint: FP, self: true, online: true, sessions: 0 },
            {
              deviceId: B,
              name: "desktop",
              fingerprint: FP,
              self: false,
              online: false,
              signedOut: true,
              sessions: 0,
            },
          ],
          revoked: [],
          approvers: [],
          list: { head: HEAD, length: 4 },
        }),
      })) as unknown as Ctx["connect"],
    });
    expect(await main(["devices"], c)).toBe(0);
    expect(c.outText()).toContain("signed out");
    expect(c.outText()).not.toContain("offline");
  });

  it("prints the relay state", async () => {
    const { c } = await ctxWith(flow);
    expect(await main(["relay", "status"], c)).toBe(0);
    expect(c.outText()).toContain("relay: connected");
    expect(c.outText()).toContain("desktop");
    expect(c.outText()).toContain("online, 2 sessions");
  });
});
