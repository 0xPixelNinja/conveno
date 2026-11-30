import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  AccountError,
  type AccountTokens,
  bindAccountDevice,
  clearAccountTokens,
  completeLogin,
  currentAccessToken,
  fetchAccountStatus,
  jwtClaim,
  jwtExpiry,
  logoutAccount,
  pollDeviceCode,
  readAccountTokens,
  requestDeviceCode,
  revokeAccountDevice,
  writeAccountTokens,
} from "./account.js";

const NOW = 1_800_000_000_000;

/** A JWT-shaped string with the given `exp` (seconds). The signature is not checked here. */
const jwt = (expSeconds: number) =>
  `${Buffer.from('{"alg":"EdDSA"}').toString("base64url")}.${Buffer.from(
    JSON.stringify({ sub: "u1", plan: "pro", exp: expSeconds }),
  ).toString("base64url")}.sig`;

const reply = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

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
      return url.endsWith("/api/auth/token") ? reply(200, { token: bound }) : reply(200, {});
    }) as typeof globalThis.fetch;
    const token = await bindAccountDevice(file, DID, { fetch, now: () => NOW });
    expect(jwtClaim(token, "did")).toBe(DID);
    expect(calls).toEqual([`POST /api/device/bind {"deviceId":"${DID}"}`, "GET /api/auth/token "]);
    expect((await readAccountTokens(file))?.accessToken).toBe(bound);
  });

  it("says session_expired for a revoked id or a login bound elsewhere", async () => {
    await writeAccountTokens(file, saved());
    for (const status of [403, 409]) {
      const fetch = (async () => reply(status, {})) as unknown as typeof globalThis.fetch;
      await expect(bindAccountDevice(file, DID, { fetch })).rejects.toMatchObject({
        code: "session_expired",
      });
    }
  });

  it("reports a revocation to the account server", async () => {
    await writeAccountTokens(file, saved());
    const paths: string[] = [];
    const fetch = (async (url: string) => {
      paths.push(new URL(url).pathname);
      return reply(200, { ok: true });
    }) as unknown as typeof globalThis.fetch;
    await revokeAccountDevice(file, DID, { fetch });
    expect(paths).toEqual(["/api/device/revoke"]);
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
    expect(JSON.parse(body)).toEqual({ client_id: "conveno-cli" });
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
    });
    expect(await readAccountTokens(file)).toEqual(tokens);
  });
});

describe("status and logout", () => {
  it("reads the plan with the refresh token", async () => {
    let auth: string | null = null;
    const fetchFn = (async (_u: string, init?: RequestInit) => {
      auth = new Headers(init?.headers).get("authorization");
      return reply(200, { plan: "pro", trialDaysLeft: 9 });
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
