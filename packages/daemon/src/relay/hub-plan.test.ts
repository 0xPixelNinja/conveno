// An unpaired device notices a plan bought after login, without pairing or restarting.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AccountError } from "@conveno/core";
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
    renewProIntervalMs: 900_000,
  });
  cleanup.push(() => {
    hub.stop();
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });
  return { hub, calls, tick: (ms: number) => (clock += ms) };
}

describe("an unpaired device and the plan", () => {
  it("leaves not_pro once the account server says pro, without binding", async () => {
    let server = free();
    const { hub, calls } = setup(async () => server);
    await evaluateOnce(hub);
    expect((await hub.status()).state).toBe("not_pro");
    server = pro();
    expect(calls.renew).toBe(1);
    expect(calls.bind).toBe(0);
  });

  it("renews at most once per interval", async () => {
    let server = free();
    const { hub, calls, tick } = setup(async () => server);
    await evaluateOnce(hub);
    server = pro();
    await evaluateOnce(hub);
    await evaluateOnce(hub);
    expect(calls.renew).toBe(1);
    expect((await hub.status()).state).toBe("not_pro");
    tick(60_000);
    await evaluateOnce(hub);
    expect(calls.renew).toBe(2);
    expect((await hub.status()).state).toBe("unpaired");
    expect(calls.bind).toBe(0);
  });

  it("checks a Pro token less often, and sees a cancellation", async () => {
    let server = pro();
    const { hub, calls, tick } = setup(async () => server, pro());
    await evaluateOnce(hub);
    expect(calls.renew).toBe(1);
    expect((await hub.status()).state).toBe("unpaired");
    tick(120_000);
    await evaluateOnce(hub);
    expect(calls.renew).toBe(1);
    server = free();
    tick(900_000);
    await evaluateOnce(hub);
    expect(calls.renew).toBe(2);
    expect((await hub.status()).state).toBe("not_pro");
    expect(calls.bind).toBe(0);
  });

  it("renews an expired Pro token on the short interval", async () => {
    const old = testToken({ sub: "u", plan: "pro", exp: 1 });
    const { hub, calls } = setup(async () => pro(), old);
    await evaluateOnce(hub);
    expect(calls.renew).toBe(1);
  });

  it("keeps its state when the account server is unreachable", async () => {
    const { hub, calls } = setup(async () => {
      throw new AccountError("network", "offline");
    });
    await evaluateOnce(hub);
    expect((await hub.status()).state).toBe("not_pro");
    expect(calls.bind).toBe(0);
  });

  it("reports logged_out when the login is no longer valid", async () => {
    const { hub } = setup(async () => {
      throw new AccountError("session_expired", "Your login has expired.");
    });
    await evaluateOnce(hub);
    expect((await hub.status()).state).toBe("logged_out");
  });
});
