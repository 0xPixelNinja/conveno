// A free account links devices like any other: an unpaired device is just unpaired.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DeviceId } from "@conveno/protocol";
import { afterEach, describe, expect, it } from "vitest";
import { type RelayHost, RelayHub } from "./hub.js";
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

const free = () => testToken({ sub: "u", plan: "free", exp: 4e9 });
const pro = () => testToken({ sub: "u", plan: "pro", exp: 4e9 });

function setup(renew: () => Promise<string | null>, first = free()) {
  const dir = mkdtempSync(join(tmpdir(), "conveno-hub-plan-"));
  let clock = 1_000_000;
  let stored = first;
  const calls = { stored: 0, bind: 0, renew: 0 };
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
  });
  cleanup.push(() => {
    hub.stop();
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });
  return { hub, calls, tick: (ms: number) => (clock += ms) };
}

describe("an unpaired device and the plan", () => {
  it("is just unpaired on the free plan, and asks the account server for nothing", async () => {
    const { hub, calls } = setup(async () => pro());
    await evaluateOnce(hub);
    await evaluateOnce(hub);
    expect((await hub.status()).state).toBe("unpaired");
    expect(calls.renew).toBe(0);
    expect(calls.bind).toBe(0);
  });

  it("is unpaired on Pro too", async () => {
    const { hub } = setup(async () => pro(), pro());
    await evaluateOnce(hub);
    expect((await hub.status()).state).toBe("unpaired");
  });

  it("reports logged_out without a login", async () => {
    const { hub } = setup(async () => null, "");
    await evaluateOnce(hub);
    expect((await hub.status()).state).toBe("logged_out");
  });
});
