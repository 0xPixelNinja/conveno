// A free account links devices like any other: a signed-in device connects whatever its plan.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DeviceId } from "@conveno/protocol";
import { afterEach, describe, expect, it } from "vitest";
import { type RelayHost, RelayHub, type RelayLink } from "./hub.js";
import { evaluateOnce } from "./hub-link.js";
import { testToken } from "./test-relay.js";

const cleanup: (() => void)[] = [];
afterEach(() => {
  for (const f of cleanup.splice(0).reverse()) f();
});

const host: RelayHost = {
  log: { path: "", error: () => {}, note: () => {} },
  localSessions: () => [],
  deliverLocal: () => undefined,
  notify: () => {},
};

const silent: RelayLink = { start: () => {}, stop: () => {}, send: () => true };

const free = () => testToken({ sub: "u", plan: "free", exp: 4e9 });
const pro = () => testToken({ sub: "u", plan: "pro", exp: 4e9 });

function setup(renew: () => Promise<string | null>, first = free()) {
  const dir = mkdtempSync(join(tmpdir(), "conveno-hub-plan-"));
  let clock = 1_000_000;
  let stored = first;
  const calls = { stored: 0, bind: 0, renew: 0, connect: 0 };
  const hub = new RelayHub({
    dataDir: dir,
    platform: process.platform,
    host,
    now: () => new Date(clock),
    accessToken: async (refresh: boolean, _d: DeviceId) => {
      if (refresh) calls.bind++;
      calls.stored++;
      return stored;
    },
    renewToken: async () => {
      calls.renew++;
      const t = await renew();
      if (t) stored = t;
      return t;
    },
    renewIntervalMs: 60_000,
    connect: () => {
      calls.connect++;
      return silent;
    },
  });
  cleanup.push(() => {
    hub.stop();
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });
  return { hub, calls, tick: (ms: number) => (clock += ms) };
}

describe("a signed-in device and the plan", () => {
  it("connects on the free plan like on Pro, and asks the account server for no renewal", async () => {
    const { hub, calls } = setup(async () => pro());
    await evaluateOnce(hub);
    expect(calls.connect).toBe(1);
    expect(calls.renew).toBe(0);
    expect(hub.connState).toBe("connecting");
  });

  it("reports logged_out without a login, and does not connect", async () => {
    const { hub, calls } = setup(async () => null, "");
    await evaluateOnce(hub);
    expect((await hub.status()).state).toBe("logged_out");
    expect(calls.connect).toBe(0);
  });
});
