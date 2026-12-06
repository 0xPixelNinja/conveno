// The hub's own access-token source: the account server saved with the login, never another one.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { dataPaths, devicePlatform, writeAccountTokens } from "@conveno/core";
import { type DeviceId, newDeviceId } from "@conveno/protocol";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type RelayHost, RelayHub } from "./hub.js";
import { accountAccessToken } from "./hub-account.js";
import { testToken } from "./test-relay.js";

const cleanup: (() => void)[] = [];
afterEach(() => {
  for (const f of cleanup.splice(0).reverse()) f();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const host: RelayHost = {
  log: { path: "", error: () => {}, note: () => {} },
  localSessions: () => [],
  deliverLocal: () => undefined,
  notify: () => {},
};

function hubIn(dir: string): RelayHub {
  const h = new RelayHub({ dataDir: dir, platform: process.platform, host });
  cleanup.push(() => h.stop());
  return h;
}

/** A fake account server that records every URL it is asked for. */
function fakeServer(did: DeviceId, bodies: unknown[] = []): string[] {
  const seen: string[] = [];
  let bound = false;
  vi.stubGlobal("fetch", async (u: string, init?: RequestInit) => {
    seen.push(u);
    if (init?.body) bodies.push(JSON.parse(String(init.body)));
    if (u.endsWith("/api/device/bind")) bound = true;
    const token = testToken({ sub: "u", plan: "pro", exp: 4e9, ...(bound ? { did } : {}) });
    return new Response(JSON.stringify({ token }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  });
  return seen;
}

const tokenOf = (h: RelayHub) =>
  (h as unknown as { accessToken: (r: boolean, d: DeviceId) => Promise<string | null> })
    .accessToken;

describe("the hub's account server", () => {
  it("renews and binds at the server saved with the login, not CONVENO_API_URL", async () => {
    const dir = mkdtempSync(join(tmpdir(), "conveno-hub-acct-"));
    cleanup.push(() =>
      rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }),
    );
    await writeAccountTokens(dataPaths(process.platform, dir).account, {
      accessToken: "old",
      refreshToken: "r",
      expiresAt: 0,
      apiBase: "https://acct.example.org",
    });
    vi.stubEnv("CONVENO_API_URL", "https://elsewhere.example");
    const did = newDeviceId();
    const seen = fakeServer(did);
    const token = await tokenOf(hubIn(dir))(true, did);
    expect(token).not.toBeNull();
    expect(seen).toContain("https://acct.example.org/api/device/bind");
    for (const u of seen) expect(u.startsWith("https://acct.example.org/")).toBe(true);
  });

  it("an old login with no saved server uses the default", async () => {
    const dir = mkdtempSync(join(tmpdir(), "conveno-hub-acct-"));
    cleanup.push(() =>
      rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }),
    );
    await writeAccountTokens(dataPaths(process.platform, dir).account, {
      accessToken: "old",
      refreshToken: "r",
      expiresAt: 0,
    });
    vi.stubEnv("CONVENO_API_URL", "");
    const did = newDeviceId();
    const seen = fakeServer(did);
    await tokenOf(hubIn(dir))(true, did);
    expect(seen.length).toBeGreaterThan(0);
    for (const u of seen) expect(u.startsWith("https://api.conveno.dev/")).toBe(true);
  });

  it("reports the computer's name and platform on the bind and on the renewal", async () => {
    const dir = mkdtempSync(join(tmpdir(), "conveno-hub-acct-"));
    cleanup.push(() =>
      rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }),
    );
    await writeAccountTokens(dataPaths(process.platform, dir).account, {
      accessToken: "old",
      refreshToken: "r",
      expiresAt: 0,
      apiBase: "https://acct.example.org",
    });
    const did = newDeviceId();
    const bodies: unknown[] = [];
    const seen = fakeServer(did, bodies);
    const h = hubIn(dir);
    await tokenOf(h)(true, did);
    const name = h.deviceName();
    expect(bodies).toEqual([
      { deviceId: did, name, ...(devicePlatform() ? { platform: devicePlatform() } : {}) },
    ]);
    const renewals = seen.filter((u) => u.includes("/api/auth/token"));
    expect(renewals.length).toBeGreaterThan(0);
    for (const u of renewals) {
      expect(new URL(u).searchParams.get("name")).toBe(name);
      expect(new URL(u).searchParams.get("platform")).toBe(devicePlatform() ?? null);
    }
  });

  it("accountAccessToken reads the details at each call", async () => {
    const dir = mkdtempSync(join(tmpdir(), "conveno-hub-acct-"));
    cleanup.push(() =>
      rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }),
    );
    const file = dataPaths(process.platform, dir).account;
    await writeAccountTokens(file, {
      accessToken: "old",
      refreshToken: "r",
      expiresAt: 0,
      apiBase: "https://acct.example.org",
    });
    const did = newDeviceId();
    const seen: string[] = [];
    vi.stubGlobal("fetch", async (u: string) => {
      seen.push(u);
      const token = testToken({ sub: "u", plan: "pro", exp: 4e9, did });
      return new Response(JSON.stringify({ token }), { status: 200 });
    });
    let name = "first";
    const get = accountAccessToken(file, () => ({ name }));
    await get(true, did);
    // The token is fresh now, so force a renewal by expiring it.
    await writeAccountTokens(file, {
      accessToken: "old",
      refreshToken: "r",
      expiresAt: 0,
      apiBase: "https://acct.example.org",
    });
    name = "second";
    await get(true, did);
    expect(seen.map((u) => new URL(u).searchParams.get("name"))).toEqual(["first", "second"]);
  });
});
