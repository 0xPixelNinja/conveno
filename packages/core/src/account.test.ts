import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  AccountError,
  type AccountTokens,
  APP_URL,
  approveOrigin,
  appUrl,
  bindAccountDevice,
  clearAccountTokens,
  completeLogin,
  currentAccessToken,
  devicePlatform,
  fetchAccountStatus,
  jwtClaim,
  jwtExpiry,
  localDeviceDetails,
  loginAccountApi,
  logoutAccount,
  pollDeviceCode,
  RESET_FINISHING,
  readAccountTokens,
  relayUrl,
  requestAccessToken,
  requestDeviceCode,
  signedInAccountApi,
  writeAccountTokens,
} from "./account.js";

const NOW = 1_800_000_000_000;

/** A JWT-shaped string with the given `exp` (seconds). The signature is not checked here. */
const jwt = (expSeconds: number) =>
  `${Buffer.from('{"alg":"EdDSA"}').toString("base64url")}.${Buffer.from(
    JSON.stringify({ sub: "u1", plan: "pro", exp: expSeconds }),
  ).toString("base64url")}.sig`;

const reply = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });

let dir: string;
let file: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "conveno-account-"));
  file = join(dir, "data", "account.json");
});
afterEach(() => rm(dir, { recursive: true, force: true }));

const saved = (over: Partial<AccountTokens> = {}): AccountTokens => ({
  accessToken: jwt(NOW / 1000 + 900),
  refreshToken: "session-token",
  expiresAt: NOW + 900_000,
  ...over,
});

describe("token file", () => {
  it("round-trips and creates the folder", async () => {
    await writeAccountTokens(file, saved());
    expect(await readAccountTokens(file)).toEqual(saved());
  });

  it.skipIf(process.platform === "win32")("is readable by the owner only", async () => {
    await writeAccountTokens(file, saved());
    expect((await stat(file)).mode & 0o777).toBe(0o600);
    // An old file with looser permissions is tightened by the next write.
    await writeAccountTokens(file, saved({ expiresAt: 1 }));
    expect((await stat(file)).mode & 0o777).toBe(0o600);
  });

  it("writes exactly the documented shape", async () => {
    await writeAccountTokens(file, { ...saved(), extra: "dropped" } as AccountTokens);
    expect(Object.keys(JSON.parse(await readFile(file, "utf8"))).sort()).toEqual([
      "accessToken",
      "expiresAt",
      "refreshToken",
    ]);
  });

  it("reads null for a missing, broken or wrongly shaped file", async () => {
    expect(await readAccountTokens(file)).toBeNull();
    await writeAccountTokens(file, saved());
    await writeFile(file, "{not json");
    expect(await readAccountTokens(file)).toBeNull();
    await writeFile(file, JSON.stringify({ accessToken: "a", refreshToken: "", expiresAt: 1 }));
    expect(await readAccountTokens(file)).toBeNull();
  });

  it("clears the file", async () => {
    await writeAccountTokens(file, saved());
    expect(await clearAccountTokens(file)).toBe(true);
    expect(await clearAccountTokens(file)).toBe(false);
  });
});

describe("jwtExpiry", () => {
  it("reads exp in milliseconds", () =>
    expect(jwtExpiry(jwt(1_800_000_900))).toBe(1_800_000_900_000));
  it("is null for something that is not a JWT", () => {
    expect(jwtExpiry("nope")).toBeNull();
    expect(jwtExpiry("a.b.c")).toBeNull();
  });
});

describe("currentAccessToken", () => {
  it("is null when not logged in", async () => {
    expect(await currentAccessToken(file, { now: () => NOW })).toBeNull();
  });

  it("returns a fresh token without calling the server", async () => {
    await writeAccountTokens(file, saved());
    const fetchFn = (() => {
      throw new Error("no network expected");
    }) as unknown as typeof fetch;
    expect(await currentAccessToken(file, { now: () => NOW, fetch: fetchFn })).toBe(
      saved().accessToken,
    );
  });

  it("renews a token that expires within a minute, keeps the refresh token, and saves", async () => {
    await writeAccountTokens(file, saved({ expiresAt: NOW + 30_000 }));
    const next = jwt(NOW / 1000 + 900);
    const seen: { url: string; auth: string | null }[] = [];
    const fetchFn = (async (url: string, init?: RequestInit) => {
      seen.push({ url, auth: new Headers(init?.headers).get("authorization") });
      return reply(200, { token: next });
    }) as unknown as typeof fetch;
    const got = await currentAccessToken(file, {
      now: () => NOW,
      fetch: fetchFn,
      apiBase: "https://account.test",
    });
    expect(got).toBe(next);
    expect(seen).toEqual([
      { url: "https://account.test/api/auth/token", auth: "Bearer session-token" },
    ]);
    expect(await readAccountTokens(file)).toEqual({
      accessToken: next,
      refreshToken: "session-token",
      expiresAt: NOW + 900_000,
    });
  });

  it("says session_expired when the server no longer knows the login", async () => {
    await writeAccountTokens(file, saved({ expiresAt: NOW - 1 }));
    const fetchFn = (async () =>
      reply(401, { message: "Unauthorized" })) as unknown as typeof fetch;
    await expect(
      currentAccessToken(file, { now: () => NOW, fetch: fetchFn }),
    ).rejects.toMatchObject({
      code: "session_expired",
    });
    // The file stays: the user may be offline, and `conveno logout` removes it.
    expect(await readAccountTokens(file)).not.toBeNull();
  });

  it("says network when the server cannot be reached", async () => {
    await writeAccountTokens(file, saved({ expiresAt: NOW - 1 }));
    const fetchFn = (async () => {
      throw new TypeError("fetch failed");
    }) as unknown as typeof fetch;
    await expect(
      currentAccessToken(file, { now: () => NOW, fetch: fetchFn }),
    ).rejects.toMatchObject({
      code: "network",
    });
  });
});

describe("relay device binding", () => {
  const DID = "01KB0000000000000000000001";

  it("binds the login to the device id and renews the token", async () => {
    await writeAccountTokens(file, saved());
    const calls: string[] = [];
    const bound = `x.${Buffer.from(JSON.stringify({ did: DID, exp: NOW / 1000 + 900 })).toString("base64url")}.s`;
    const fetch = (async (url: string, init?: RequestInit) => {
      calls.push(`${init?.method ?? "GET"} ${new URL(url).pathname} ${init?.body ?? ""}`);
      expect(new Headers(init?.headers).get("authorization")).toBe("Bearer session-token");
      return url.endsWith("/api/auth/token")
        ? reply(200, { token: bound })
        : reply(200, { ok: true, deviceId: DID });
    }) as typeof globalThis.fetch;
    const token = await bindAccountDevice(file, DID, { fetch, now: () => NOW });
    expect(jwtClaim(token, "did")).toBe(DID);
    expect(calls).toEqual([`POST /api/device/bind {"deviceId":"${DID}"}`, "GET /api/auth/token "]);
    expect((await readAccountTokens(file))?.accessToken).toBe(bound);
  });

  it("says a reset is still finishing when the server cannot bind yet", async () => {
    await writeAccountTokens(file, saved());
    const fetch = (async () =>
      reply(503, { error: RESET_FINISHING })) as unknown as typeof globalThis.fetch;
    await expect(bindAccountDevice(file, DID, { fetch })).rejects.toMatchObject({
      code: "server",
      message: RESET_FINISHING,
    });
  });

  it("says device_revoked for a revoked id, and session_expired for a login bound elsewhere", async () => {
    await writeAccountTokens(file, saved());
    for (const [status, code] of [
      [403, "device_revoked"],
      [409, "session_expired"],
    ] as const) {
      const fetch = (async () => reply(status, {})) as unknown as typeof globalThis.fetch;
      await expect(bindAccountDevice(file, DID, { fetch })).rejects.toMatchObject({ code });
    }
  });
});

describe("device login", () => {
  const code = {
    device_code: "dev-code",
    user_code: "ABCD1234",
    verification_uri: "https://account.test/device",
    verification_uri_complete: "https://account.test/device?user_code=ABCD1234",
    interval: 5,
    expires_in: 900,
  };

  it("requests a code with the CLI client id", async () => {
    let body = "";
    const fetchFn = (async (_u: string, init?: RequestInit) => {
      body = String(init?.body);
      return reply(200, code);
    }) as unknown as typeof fetch;
    const got = await requestDeviceCode({ fetch: fetchFn, apiBase: "https://account.test" });
    const platform = devicePlatform();
    expect(JSON.parse(body)).toEqual({
      client_id: "conveno-cli",
      ...(platform ? { platform } : {}),
    });
    expect(got).toMatchObject({ userCode: "ABCD1234", interval: 5, expiresIn: 900 });
  });

  const dc = {
    deviceCode: "dev-code",
    userCode: "ABCD1234",
    verificationUri: "u",
    verificationUriComplete: "u",
    interval: 5,
    expiresIn: 900,
  };

  /** A server that answers the polls from `answers`, in order. */
  const poller = (answers: (() => Response)[]) => {
    const sleeps: number[] = [];
    let i = 0;
    const fetchFn = (async () => answers[i++]?.() ?? reply(500, {})) as unknown as typeof fetch;
    return { sleeps, fetchFn, sleep: async (ms: number) => void sleeps.push(ms), calls: () => i };
  };
  const pending = () => reply(400, { error: "authorization_pending" });

  it("waits through pending answers and returns the session token", async () => {
    const p = poller([pending, pending, () => reply(200, { access_token: "session-1" })]);
    const token = await pollDeviceCode(dc, { fetch: p.fetchFn, sleep: p.sleep, now: () => NOW });
    expect(token).toBe("session-1");
    expect(p.sleeps).toEqual([5000, 5000, 5000]);
  });

  it("adds five seconds after slow_down", async () => {
    const p = poller([
      () => reply(400, { error: "slow_down" }),
      pending,
      () => reply(200, { access_token: "s" }),
    ]);
    await pollDeviceCode(dc, { fetch: p.fetchFn, sleep: p.sleep, now: () => NOW });
    expect(p.sleeps).toEqual([5000, 10_000, 10_000]);
  });

  it("keeps polling while a reset of the computers is still finishing", async () => {
    const p = poller([
      () => reply(503, { error: "temporarily_unavailable" }),
      pending,
      () => reply(200, { access_token: "s" }),
    ]);
    const token = await pollDeviceCode(dc, { fetch: p.fetchFn, sleep: p.sleep, now: () => NOW });
    expect(token).toBe("s");
  });

  it("treats a 429 like slow_down and keeps polling", async () => {
    const p = poller([
      () => reply(429, { message: "rate limited" }),
      pending,
      () => reply(200, { access_token: "s" }),
    ]);
    const token = await pollDeviceCode(dc, { fetch: p.fetchFn, sleep: p.sleep, now: () => NOW });
    expect(token).toBe("s");
    expect(p.sleeps).toEqual([5000, 10_000, 10_000]);
  });

  it("waits for Retry-After on a 429 when it is longer, then goes back to the interval", async () => {
    const p = poller([
      () => reply(429, {}, { "retry-after": "30" }),
      pending,
      () => reply(200, { access_token: "s" }),
    ]);
    await pollDeviceCode(dc, { fetch: p.fetchFn, sleep: p.sleep, now: () => NOW });
    expect(p.sleeps).toEqual([5000, 30_000, 10_000]);
  });

  it("ignores a Retry-After it cannot read, and caps a huge one", async () => {
    const p = poller([
      () => reply(429, {}, { "retry-after": "Wed, 21 Oct 2026 07:28:00 GMT" }),
      () => reply(429, {}, { "retry-after": "99999" }),
      () => reply(200, { access_token: "s" }),
    ]);
    await pollDeviceCode(dc, { fetch: p.fetchFn, sleep: p.sleep, now: () => NOW });
    expect(p.sleeps).toEqual([5000, 10_000, 120_000]);
  });

  it("still stops at its own deadline while rate limited", async () => {
    let now = NOW;
    const p = poller(Array.from({ length: 100 }, () => () => reply(429, {})));
    await expect(
      pollDeviceCode(dc, {
        fetch: p.fetchFn,
        now: () => now,
        sleep: async (ms) => {
          now += ms;
        },
      }),
    ).rejects.toMatchObject({ code: "expired" });
  });

  it("retries the device code request once after a 429, as Retry-After says", async () => {
    const answers = [() => reply(429, {}, { "retry-after": "7" }), () => reply(200, code)];
    let i = 0;
    const fetchFn = (async () => answers[i++]?.()) as unknown as typeof fetch;
    const sleeps: number[] = [];
    const got = await requestDeviceCode({
      fetch: fetchFn,
      apiBase: "https://account.test",
      sleep: async (ms) => void sleeps.push(ms),
    });
    expect(got.userCode).toBe("ABCD1234");
    expect(sleeps).toEqual([7000]);
  });

  it("says so plainly when the device code request stays rate limited", async () => {
    let calls = 0;
    const fetchFn = (async () => {
      calls += 1;
      return reply(429, {});
    }) as unknown as typeof fetch;
    await expect(
      requestDeviceCode({ fetch: fetchFn, apiBase: "https://account.test", sleep: async () => {} }),
    ).rejects.toMatchObject({
      code: "server",
      message: "Too many sign-in attempts from this network. Try again in a minute.",
    });
    expect(calls).toBe(2);
  });

  it("does not wait out a long Retry-After on the device code request", async () => {
    let calls = 0;
    const fetchFn = (async () => {
      calls += 1;
      return reply(429, {}, { "retry-after": "90" });
    }) as unknown as typeof fetch;
    await expect(
      requestDeviceCode({ fetch: fetchFn, apiBase: "https://account.test", sleep: async () => {} }),
    ).rejects.toThrow(/Too many sign-in attempts/);
    expect(calls).toBe(1);
  });

  it("stops when the user denies", async () => {
    const p = poller([pending, () => reply(400, { error: "access_denied" })]);
    await expect(
      pollDeviceCode(dc, { fetch: p.fetchFn, sleep: p.sleep, now: () => NOW }),
    ).rejects.toMatchObject({ code: "denied" });
  });

  it("stops when the server says the code expired", async () => {
    const p = poller([() => reply(400, { error: "expired_token" })]);
    await expect(
      pollDeviceCode(dc, { fetch: p.fetchFn, sleep: p.sleep, now: () => NOW }),
    ).rejects.toMatchObject({ code: "expired" });
  });

  it("stops at its own deadline even if the server never answers", async () => {
    let now = NOW;
    const p = poller(Array.from({ length: 1000 }, () => pending));
    await expect(
      pollDeviceCode(dc, {
        fetch: p.fetchFn,
        now: () => now,
        sleep: async (ms) => {
          now += ms;
        },
      }),
    ).rejects.toMatchObject({ code: "expired" });
    expect(p.calls()).toBeLessThan(200);
  });

  it("keeps polling through a dropped connection", async () => {
    let n = 0;
    const fetchFn = (async () => {
      n += 1;
      if (n === 1) throw new TypeError("fetch failed");
      return reply(200, { access_token: "s" });
    }) as unknown as typeof fetch;
    expect(
      await pollDeviceCode(dc, { fetch: fetchFn, sleep: async () => {}, now: () => NOW }),
    ).toBe("s");
  });

  it("fails on an answer it does not know", async () => {
    const p = poller([() => reply(500, { error: "server_error" })]);
    await expect(
      pollDeviceCode(dc, { fetch: p.fetchFn, sleep: p.sleep, now: () => NOW }),
    ).rejects.toBeInstanceOf(AccountError);
  });

  it("completes the login: the session token is kept as the refresh token", async () => {
    const access = jwt(NOW / 1000 + 900);
    const fetchFn = (async () => reply(200, { token: access })) as unknown as typeof fetch;
    const tokens = await completeLogin(file, "session-9", { fetch: fetchFn, now: () => NOW });
    expect(tokens).toEqual({
      accessToken: access,
      refreshToken: "session-9",
      expiresAt: NOW + 900_000,
      apiBase: "https://api.conveno.dev",
    });
    expect(await readAccountTokens(file)).toEqual(tokens);
  });

  it("signing in again ends the old login on the server", async () => {
    const access = jwt(NOW / 1000 + 900);
    const calls: { url: string; auth: string | null }[] = [];
    const fetchFn = (async (u: string, init?: RequestInit) => {
      calls.push({ url: String(u), auth: new Headers(init?.headers).get("authorization") });
      return String(u).endsWith("/sign-out") ? reply(200, {}) : reply(200, { token: access });
    }) as unknown as typeof fetch;
    await completeLogin(file, "session-old", { fetch: fetchFn, now: () => NOW });
    expect(calls.some((c) => c.url.endsWith("/sign-out"))).toBe(false);
    await completeLogin(file, "session-new", { fetch: fetchFn, now: () => NOW });
    const out = calls.filter((c) => c.url.endsWith("/sign-out"));
    expect(out).toEqual([
      { url: "https://api.conveno.dev/api/auth/sign-out", auth: "Bearer session-old" },
    ]);
    expect((await readAccountTokens(file))?.refreshToken).toBe("session-new");
  });

  it("a failed sign-out of the old login does not fail the new one", async () => {
    const access = jwt(NOW / 1000 + 900);
    let fail = false;
    const fetchFn = (async (u: string) => {
      if (String(u).endsWith("/sign-out") && fail) throw new Error("offline");
      return reply(200, { token: access });
    }) as unknown as typeof fetch;
    await completeLogin(file, "session-a", { fetch: fetchFn, now: () => NOW });
    fail = true;
    const tokens = await completeLogin(file, "session-b", { fetch: fetchFn, now: () => NOW });
    expect(tokens.refreshToken).toBe("session-b");
  });
});

describe("status and logout", () => {
  it("reads the plan with the refresh token", async () => {
    let auth: string | null = null;
    const fetchFn = (async (_u: string, init?: RequestInit) => {
      auth = new Headers(init?.headers).get("authorization");
      return reply(200, {
        user: { id: "u1", name: "U" },
        plan: "pro",
        status: "trialing",
        trialEnd: 1,
        trialDaysLeft: 9,
        currentPeriodEnd: null,
        cancelAtPeriodEnd: false,
        paymentFailed: false,
      });
    }) as unknown as typeof fetch;
    const s = await fetchAccountStatus("session-1", { fetch: fetchFn });
    expect(s.plan).toBe("pro");
    expect(auth).toBe("Bearer session-1");
  });

  it("revokes on the server and deletes the file", async () => {
    await writeAccountTokens(file, saved());
    const urls: string[] = [];
    const fetchFn = (async (u: string) => {
      urls.push(u);
      return reply(200, { success: true });
    }) as unknown as typeof fetch;
    const r = await logoutAccount(file, { fetch: fetchFn, apiBase: "https://account.test" });
    expect(r).toEqual({ hadLogin: true, revoked: true });
    expect(urls).toEqual(["https://account.test/api/auth/sign-out"]);
    expect(await readAccountTokens(file)).toBeNull();
  });

  it("deletes the file even when offline", async () => {
    await writeAccountTokens(file, saved());
    const fetchFn = (async () => {
      throw new TypeError("offline");
    }) as unknown as typeof fetch;
    expect(await logoutAccount(file, { fetch: fetchFn })).toEqual({
      hadLogin: true,
      revoked: false,
    });
    expect(await readAccountTokens(file)).toBeNull();
  });

  it("does nothing when there was no login", async () => {
    expect(await logoutAccount(file, {})).toEqual({ hadLogin: false, revoked: false });
  });
});

describe("the account server a login came from", () => {
  const seen: string[] = [];
  const fetchFn = (async (u: string) => {
    seen.push(u);
    if (u.endsWith("/api/device/bind"))
      return reply(200, { ok: true, deviceId: "01KB0000000000000000000001" });
    return reply(200, { token: jwt(NOW / 1000 + 900) });
  }) as unknown as typeof fetch;
  beforeEach(() => {
    seen.length = 0;
  });

  it("saves the server a login used, from CONVENO_API_URL", async () => {
    const apiBase = loginAccountApi({ CONVENO_API_URL: "https://acct.example.org/" });
    expect(apiBase).toBe("https://acct.example.org");
    await completeLogin(file, "session-1", { apiBase, fetch: fetchFn, now: () => NOW });
    expect((await readAccountTokens(file))?.apiBase).toBe("https://acct.example.org");
    expect(JSON.parse(await readFile(file, "utf8")).apiBase).toBe("https://acct.example.org");
    expect(signedInAccountApi(file, {})).toBe("https://acct.example.org");
    expect(signedInAccountApi(file, { CONVENO_API_URL: "https://other.example" })).toBe(
      "https://acct.example.org",
    );
  });

  it("sends the refresh token only to the saved server, whatever the caller passes", async () => {
    await writeAccountTokens(file, {
      accessToken: jwt(NOW / 1000 - 10),
      refreshToken: "r",
      expiresAt: NOW - 10_000,
      apiBase: "https://acct.example.org",
    });
    const io = { apiBase: "https://api.conveno.dev", fetch: fetchFn, now: () => NOW };
    await currentAccessToken(file, io);
    await bindAccountDevice(file, "01KB0000000000000000000001", io);
    await logoutAccount(file, io);
    expect(seen.length).toBeGreaterThan(0);
    for (const u of seen) expect(u.startsWith("https://acct.example.org/")).toBe(true);
  });

  it("keeps the saved server when the access token is renewed", async () => {
    await writeAccountTokens(file, {
      accessToken: "a",
      refreshToken: "r",
      expiresAt: NOW - 10_000,
      apiBase: "https://acct.example.org",
    });
    await currentAccessToken(file, { fetch: fetchFn, now: () => NOW });
    expect((await readAccountTokens(file))?.apiBase).toBe("https://acct.example.org");
  });

  it("an old file with no saved server uses CONVENO_API_URL, else the default", async () => {
    await writeAccountTokens(file, { accessToken: "a", refreshToken: "r", expiresAt: NOW - 1 });
    expect(JSON.parse(await readFile(file, "utf8")).apiBase).toBeUndefined();
    expect(signedInAccountApi(file, {})).toBe("https://api.conveno.dev");
    expect(signedInAccountApi(file, { CONVENO_API_URL: "https://acct.example.org" })).toBe(
      "https://acct.example.org",
    );
    await currentAccessToken(file, {
      apiBase: signedInAccountApi(file, {}),
      fetch: fetchFn,
      now: () => NOW,
    });
    expect(seen).toEqual(["https://api.conveno.dev/api/auth/token"]);
  });

  it("no login: the login server", () => {
    expect(signedInAccountApi(join(dir, "missing.json"), {})).toBe("https://api.conveno.dev");
  });

  it("the relay: CONVENO_RELAY_URL, else the production relay", () => {
    expect(relayUrl({})).toBe("wss://relay.conveno.dev/v1/connect");
    expect(relayUrl({ CONVENO_RELAY_URL: "wss://relay.example.org/v1/connect" })).toBe(
      "wss://relay.example.org/v1/connect",
    );
  });
});

describe("approveOrigin", () => {
  it("is the hosted page unless the daemon's own env says another", () => {
    expect(approveOrigin({})).toBe("https://approve.conveno.dev");
    expect(approveOrigin({ CONVENO_APPROVE_ORIGIN: "https://approve.example.org/" })).toBe(
      "https://approve.example.org",
    );
  });
});

describe("appUrl", () => {
  it("defaults to production and follows CONVENO_APP_URL", () => {
    expect(appUrl({})).toBe(APP_URL);
    expect(appUrl({ CONVENO_APP_URL: "" })).toBe(APP_URL);
    expect(appUrl({ CONVENO_APP_URL: "http://localhost:5173/" })).toBe("http://localhost:5173");
  });
});

describe("localDeviceDetails", () => {
  it("cleans the host name and names the platform", () => {
    expect(localDeviceDetails("Studio's Mac!.local", "darwin")).toEqual({
      name: "Studios Mac.local",
      platform: "macos",
    });
    expect(localDeviceDetails("\u{1F600}", "freebsd")).toEqual({ name: "device" });
    expect(localDeviceDetails("x".repeat(100), "win32").name).toHaveLength(64);
  });
});

describe("the computer reports itself", () => {
  const tokenReply = () => reply(200, { token: jwt(NOW / 1000 + 900) });
  /** A fetch that records the URL and body of every request. */
  const spy = (answer: () => Response) => {
    const calls: { url: string; body?: unknown }[] = [];
    const fetchFn = (async (url: string, init?: RequestInit) => {
      calls.push({ url, ...(init?.body ? { body: JSON.parse(String(init.body)) } : {}) });
      return answer();
    }) as unknown as typeof fetch;
    return { calls, fetchFn };
  };
  const api = "https://account.test";

  it("maps process.platform to the platform names", () => {
    expect(devicePlatform("darwin")).toBe("macos");
    expect(devicePlatform("win32")).toBe("windows");
    expect(devicePlatform("linux")).toBe("linux");
    expect(devicePlatform("freebsd")).toBeUndefined();
  });

  it("sends name and platform as query parameters when it renews the token", async () => {
    await writeAccountTokens(file, saved({ expiresAt: NOW - 1 }));
    const s = spy(tokenReply);
    await currentAccessToken(file, {
      fetch: s.fetchFn,
      apiBase: api,
      now: () => NOW,
      device: { name: "Work laptop", platform: "macos" },
    });
    expect(s.calls).toHaveLength(1);
    const url = new URL(s.calls[0]?.url ?? "");
    expect(url.pathname).toBe("/api/auth/token");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      name: "Work laptop",
      platform: "macos",
    });
  });

  it("sends no query when there are no details (an older caller)", async () => {
    const s = spy(tokenReply);
    await requestAccessToken("r", { fetch: s.fetchFn, apiBase: api });
    expect(s.calls[0]?.url).toBe(`${api}/api/auth/token`);
  });

  it("puts name and platform in the bind body next to the device id", async () => {
    await writeAccountTokens(file, saved({ expiresAt: NOW - 1 }));
    const s = spy(() => reply(200, { ok: true }));
    // The bind answers 200 and the renewal then gets the same body: the token check fails after.
    await bindAccountDevice(file, "01KB0000000000000000000001", {
      fetch: s.fetchFn,
      apiBase: api,
      now: () => NOW,
      device: { name: "Work laptop", platform: "windows" },
    }).catch(() => undefined);
    expect(s.calls[0]?.body).toEqual({
      deviceId: "01KB0000000000000000000001",
      name: "Work laptop",
      platform: "windows",
    });
  });

  it("binds with only the device id when there are no details", async () => {
    await writeAccountTokens(file, saved({ expiresAt: NOW - 1 }));
    const s = spy(() => reply(200, { ok: true }));
    await bindAccountDevice(file, "01KB0000000000000000000001", {
      fetch: s.fetchFn,
      apiBase: api,
    }).catch(() => undefined);
    expect(s.calls[0]?.body).toEqual({ deviceId: "01KB0000000000000000000001" });
  });

  it("sends the platform with the device code, and lets io.device override it", async () => {
    const code = {
      device_code: "d",
      user_code: "ABCD1234",
      verification_uri: "https://account.test/device",
    };
    const s = spy(() => reply(200, code));
    await requestDeviceCode({ fetch: s.fetchFn, apiBase: api, device: { platform: "windows" } });
    expect(s.calls[0]?.body).toEqual({ client_id: "conveno-cli", platform: "windows" });
    await requestDeviceCode({ fetch: s.fetchFn, apiBase: api, device: {} });
    expect(s.calls[1]?.body).toEqual({ client_id: "conveno-cli" });
  });

  it("never sends an invalid name or platform", async () => {
    const bad = {
      name: "  \u0007bell ",
      platform: "beos" as unknown as "linux",
    };
    const s = spy(tokenReply);
    await requestAccessToken("r", { fetch: s.fetchFn, apiBase: api, device: bad });
    expect(s.calls[0]?.url).toBe(`${api}/api/auth/token`);
    for (const name of ["", "   ", "x".repeat(65)]) {
      await requestAccessToken("r", { fetch: s.fetchFn, apiBase: api, device: { name } });
      expect(s.calls.at(-1)?.url).toBe(`${api}/api/auth/token`);
    }
    // A name with spaces around it is sent trimmed.
    await requestAccessToken("r", { fetch: s.fetchFn, apiBase: api, device: { name: " Mac " } });
    expect(new URL(s.calls.at(-1)?.url ?? "").searchParams.get("name")).toBe("Mac");
  });
});
