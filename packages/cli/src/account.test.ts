import { mkdir, readFile, stat } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { dirname } from "node:path";
import { dataPaths, devicePlatform, readAccountTokens, writeAccountTokens } from "@conveno/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runAccount, runLogin, runLogout } from "./account.js";
import { main } from "./main.js";
import { testCtx } from "./test-utils.js";

// 1_800_000_000 is far in the future of the clock the tests pin, so tokens look fresh.
const jwt = (exp: number) =>
  `${Buffer.from("{}").toString("base64url")}.${Buffer.from(JSON.stringify({ sub: "u1", plan: "pro", exp })).toString("base64url")}.sig`;

interface Fake {
  server: Server;
  url: string;
  /** How many /device/token polls happened. */
  polls: number;
  requests: { method: string; path: string; auth: string | undefined; body: string }[];
  /** Answers for /device/token, in order. */
  tokenAnswers: [number, unknown][];
  me: [number, unknown];
}

async function fakeAccountServer(): Promise<Fake> {
  const fake: Fake = {
    server: createServer(),
    url: "",
    polls: 0,
    requests: [],
    tokenAnswers: [],
    me: [200, {}],
  };
  fake.server.on("request", async (req: IncomingMessage, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    const path = req.url ?? "";
    fake.requests.push({
      method: req.method ?? "",
      path,
      auth: req.headers.authorization,
      body,
    });
    const send = (status: number, payload: unknown) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(payload));
    };
    if (path === "/api/auth/device/code") {
      return send(200, {
        device_code: "dev-1",
        user_code: "ABCD1234",
        verification_uri: `${fake.url}/device`,
        verification_uri_complete: `${fake.url}/device?user_code=ABCD1234`,
        expires_in: 900,
        interval: 5,
      });
    }
    if (path === "/api/auth/device/token") {
      fake.polls += 1;
      const [status, payload] = fake.tokenAnswers.shift() ?? [
        400,
        { error: "authorization_pending" },
      ];
      return send(status, payload);
    }
    if (path.split("?")[0] === "/api/auth/token") {
      return send(200, { token: jwt(1_800_000_000 + 900) });
    }
    if (path === "/api/account/me") return send(...fake.me);
    if (path === "/api/auth/sign-out") return send(200, { success: true });
    return send(404, {});
  });
  await new Promise<void>((r) => fake.server.listen(0, "127.0.0.1", r));
  fake.url = `http://127.0.0.1:${(fake.server.address() as AddressInfo).port}`;
  return fake;
}

let fake: Fake;
beforeEach(async () => {
  fake = await fakeAccountServer();
});
afterEach(() => new Promise<void>((r) => fake.server.close(() => r())));

const pending: [number, unknown] = [400, { error: "authorization_pending" }];

describe("conveno login", () => {
  it("shows the code, polls until approved and saves the tokens", async () => {
    fake.tokenAnswers = [pending, pending, [200, { access_token: "session-abc" }]];
    fake.me = [
      200,
      {
        user: { id: "u1", name: "Ada" },
        plan: "pro",
        status: "trialing",
        trialEnd: 1_800_800_000,
        trialDaysLeft: 9,
        currentPeriodEnd: null,
        cancelAtPeriodEnd: false,
        paymentFailed: false,
      },
    ];
    const ctx = await testCtx({ env: { CONVENO_API_URL: fake.url } });
    const sleeps: number[] = [];
    try {
      const code = await runLogin(ctx, [], { sleep: async (ms) => void sleeps.push(ms) });
      expect(code).toBe(0);
      expect(fake.polls).toBe(3);
      expect(sleeps).toEqual([5000, 5000, 5000]);

      // The sign-in link and the code go to stderr, the result to stdout.
      expect(ctx.errText()).toContain(`${fake.url}/device?user_code=ABCD1234`);
      expect(ctx.errText()).toContain("ABCD-1234");
      expect(ctx.outText()).toContain("Signed in.");
      expect(ctx.outText()).toContain("Pro (trial)");

      const file = dataPaths("linux", ctx.dataDir).account;
      // The server from CONVENO_API_URL is saved, so the daemon uses it too.
      expect(await readAccountTokens(file)).toMatchObject({
        refreshToken: "session-abc",
        apiBase: fake.url,
      });
      if (process.platform !== "win32") expect((await stat(file)).mode & 0o777).toBe(0o600);

      // The device code request names the CLI client and this machine's platform.
      const asked = fake.requests.find((r) => r.path === "/api/auth/device/code");
      const platform = devicePlatform();
      expect(JSON.parse(asked?.body ?? "{}")).toEqual({
        client_id: "conveno-cli",
        ...(platform ? { platform } : {}),
      });
      // The first token request reports this computer, so the web app lists it at once.
      const renewed = fake.requests.find((r) => r.path.startsWith("/api/auth/token"));
      const query = new URL(renewed?.path ?? "", "http://x").searchParams;
      expect(query.get("name")).toBeTruthy();
      expect(query.get("platform")).toBe(platform ?? null);
      // The token request uses the code.
      const polled = fake.requests.find((r) => r.path === "/api/auth/device/token");
      expect(JSON.parse(polled?.body ?? "{}")).toMatchObject({
        grant_type: "urn:ietf:params:oauth:grant-type:device_code",
        device_code: "dev-1",
        client_id: "conveno-cli",
      });
    } finally {
      await ctx.cleanup();
    }
  });

  it("slows down when the server asks", async () => {
    fake.tokenAnswers = [
      [400, { error: "slow_down" }],
      [200, { access_token: "s" }],
    ];
    const ctx = await testCtx({ env: { CONVENO_API_URL: fake.url } });
    const sleeps: number[] = [];
    try {
      expect(await runLogin(ctx, [], { sleep: async (ms) => void sleeps.push(ms) })).toBe(0);
      expect(sleeps).toEqual([5000, 10_000]);
    } finally {
      await ctx.cleanup();
    }
  });

  it("opens the browser in a terminal, unless told not to", async () => {
    const opened: string[] = [];
    fake.tokenAnswers = [
      [200, { access_token: "s" }],
      [200, { access_token: "s" }],
    ];
    const ctx = await testCtx({ env: { CONVENO_API_URL: fake.url }, interactive: true });
    try {
      const io = { sleep: async () => {}, open: (u: string) => void opened.push(u) };
      await runLogin(ctx, [], io);
      expect(opened).toEqual([`${fake.url}/device?user_code=ABCD1234`]);
      await runLogin(ctx, ["--no-browser"], io);
      expect(opened).toHaveLength(1);
    } finally {
      await ctx.cleanup();
    }
  });

  it("does not open a browser without a terminal", async () => {
    const opened: string[] = [];
    fake.tokenAnswers = [[200, { access_token: "s" }]];
    const ctx = await testCtx({ env: { CONVENO_API_URL: fake.url }, interactive: false });
    try {
      await runLogin(ctx, [], { sleep: async () => {}, open: (u) => void opened.push(u) });
      expect(opened).toEqual([]);
    } finally {
      await ctx.cleanup();
    }
  });

  it("exits 1 with a fix when the user denies", async () => {
    fake.tokenAnswers = [[400, { error: "access_denied" }]];
    const ctx = await testCtx({ env: { CONVENO_API_URL: fake.url } });
    try {
      expect(await runLogin(ctx, [], { sleep: async () => {} })).toBe(1);
      expect(ctx.errText()).toContain("denied");
      expect(ctx.errText()).toContain("conveno login");
      expect(await readAccountTokens(dataPaths("linux", ctx.dataDir).account)).toBeNull();
    } finally {
      await ctx.cleanup();
    }
  });

  it("says so when the server is down", async () => {
    const ctx = await testCtx({ env: { CONVENO_API_URL: "http://127.0.0.1:9" } });
    try {
      expect(await runLogin(ctx, [], { sleep: async () => {} })).toBe(1);
      expect(ctx.errText()).toContain("Could not reach");
    } finally {
      await ctx.cleanup();
    }
  });

  it("is a registered command with help", async () => {
    const ctx = await testCtx();
    try {
      expect(await main(["login", "--help"], ctx)).toBe(0);
      expect(ctx.outText()).toContain("conveno login [--no-browser]");
      expect(await main(["login", "--nope"], ctx)).toBe(2);
    } finally {
      await ctx.cleanup();
    }
  });
});

async function loggedIn(ctx: Awaited<ReturnType<typeof testCtx>>) {
  const file = dataPaths("linux", ctx.dataDir).account;
  await mkdir(dirname(file), { recursive: true });
  await writeAccountTokens(file, {
    accessToken: jwt(1_800_000_000 + 900),
    refreshToken: "session-abc",
    expiresAt: Date.now() + 900_000,
  });
  return file;
}

describe("conveno account", () => {
  it("shows plan and trial", async () => {
    fake.me = [
      200,
      {
        user: { id: "u1", name: "Ada" },
        plan: "pro",
        status: "trialing",
        trialEnd: 1_800_800_000,
        trialDaysLeft: 9,
        currentPeriodEnd: null,
        cancelAtPeriodEnd: false,
        paymentFailed: false,
      },
    ];
    const ctx = await testCtx({ env: { CONVENO_API_URL: fake.url } });
    try {
      await loggedIn(ctx);
      expect(await runAccount(ctx, [])).toBe(0);
      expect(ctx.outText()).toMatch(/Account\s+Ada/);
      expect(ctx.outText()).toMatch(/Plan\s+Pro \(trial\)/);
      expect(ctx.outText()).toMatch(/Trial\s+9 days left, until 2027-01-/);
      expect(ctx.outText()).toContain("Your card is charged");
      expect(ctx.outText()).not.toContain("No card");
      const req = fake.requests.find((r) => r.path === "/api/account/me");
      expect(req?.auth).toBe("Bearer session-abc");
    } finally {
      await ctx.cleanup();
    }
  });

  it("says a cancelled trial stops, and does not offer a second trial", async () => {
    const me = {
      user: { id: "u1", name: "Ada" },
      plan: "pro",
      status: "trialing",
      trialEnd: 1_800_800_000,
      trialDaysLeft: 9,
      currentPeriodEnd: 1_800_800_000,
      cancelAtPeriodEnd: true,
      paymentFailed: false,
    };
    fake.me = [200, me];
    const ctx = await testCtx({ env: { CONVENO_API_URL: fake.url } });
    try {
      await loggedIn(ctx);
      expect(await runAccount(ctx, [])).toBe(0);
      expect(ctx.outText()).toContain("Pro stops when the");
      expect(ctx.outText()).not.toContain("charged");
      fake.me = [
        200,
        { ...me, plan: "free", status: "canceled", trialEnd: null, trialDaysLeft: null },
      ];
      expect(await runAccount(ctx, [])).toBe(0);
      expect(ctx.outText()).toContain("Subscribe again at");
      expect(ctx.outText()).not.toContain("14-day trial");
    } finally {
      await ctx.cleanup();
    }
  });

  it("points a free user at the upgrade page", async () => {
    fake.me = [
      200,
      {
        user: { id: "u1", name: "Ada" },
        plan: "free",
        status: null,
        trialEnd: null,
        trialDaysLeft: null,
        currentPeriodEnd: null,
        cancelAtPeriodEnd: false,
        paymentFailed: false,
      },
    ];
    const ctx = await testCtx({ env: { CONVENO_API_URL: fake.url } });
    try {
      await loggedIn(ctx);
      expect(await runAccount(ctx, [])).toBe(0);
      expect(ctx.outText()).toMatch(/Plan\s+Free/);
      expect(ctx.outText()).toContain("14-day trial");
    } finally {
      await ctx.cleanup();
    }
  });

  it("asks the server saved with the login, not CONVENO_API_URL, and links to its page", async () => {
    fake.me = [
      200,
      {
        user: { id: "u1", name: "Ada" },
        plan: "free",
        status: null,
        trialEnd: null,
        trialDaysLeft: null,
        currentPeriodEnd: null,
        cancelAtPeriodEnd: false,
        paymentFailed: false,
      },
    ];
    const ctx = await testCtx({ env: { CONVENO_API_URL: "http://127.0.0.1:9" } });
    try {
      const file = dataPaths("linux", ctx.dataDir).account;
      await mkdir(dirname(file), { recursive: true });
      await writeAccountTokens(file, {
        accessToken: jwt(1_800_000_000 + 900),
        refreshToken: "session-abc",
        expiresAt: Date.now() + 900_000,
        apiBase: fake.url,
      });
      expect(await runAccount(ctx, [])).toBe(0);
      expect(fake.requests.map((r) => r.path)).toContain("/api/account/me");
      expect(ctx.outText()).toContain(`${fake.url}/account`);
      expect(ctx.outText()).not.toContain("api.conveno.dev");
    } finally {
      await ctx.cleanup();
    }
  });

  it("is an error when not signed in", async () => {
    const ctx = await testCtx({ env: { CONVENO_API_URL: fake.url } });
    try {
      expect(await runAccount(ctx, [])).toBe(1);
      expect(ctx.errText()).toContain("not signed in");
    } finally {
      await ctx.cleanup();
    }
  });

  it("asks for a new login when the server dropped the session", async () => {
    fake.me = [401, { message: "Unauthorized" }];
    const ctx = await testCtx({ env: { CONVENO_API_URL: fake.url } });
    try {
      await loggedIn(ctx);
      expect(await runAccount(ctx, [])).toBe(1);
      expect(ctx.errText()).toContain("conveno login");
    } finally {
      await ctx.cleanup();
    }
  });
});

describe("conveno account when the server cannot be reached", () => {
  it("shows no plan", async () => {
    const ctx = await testCtx({ env: { CONVENO_API_URL: fake.url } });
    try {
      await loggedIn(ctx);
      const offline = async () => {
        throw new TypeError("offline");
      };
      expect(await runAccount(ctx, [], { fetch: offline as never })).toBe(1);
      expect(ctx.outText()).not.toContain("Free");
    } finally {
      await ctx.cleanup();
    }
  });
});

describe("conveno logout", () => {
  it("signs out on the server and deletes the file", async () => {
    const ctx = await testCtx({ env: { CONVENO_API_URL: fake.url } });
    try {
      const file = await loggedIn(ctx);
      expect(await runLogout(ctx, [])).toBe(0);
      expect(ctx.outText()).toContain("Signed out.");
      expect(fake.requests.some((r) => r.path === "/api/auth/sign-out")).toBe(true);
      await expect(readFile(file)).rejects.toMatchObject({ code: "ENOENT" });
    } finally {
      await ctx.cleanup();
    }
  });

  it("warns when only the local file could be removed", async () => {
    const ctx = await testCtx({ env: { CONVENO_API_URL: "http://127.0.0.1:9" } });
    try {
      await loggedIn(ctx);
      expect(await runLogout(ctx, [])).toBe(0);
      expect(ctx.errText()).toContain("could not be reached");
    } finally {
      await ctx.cleanup();
    }
  });

  it("is fine when nobody was signed in", async () => {
    const ctx = await testCtx({ env: { CONVENO_API_URL: fake.url } });
    try {
      expect(await runLogout(ctx, [])).toBe(0);
      expect(ctx.outText()).toContain("not signed in");
    } finally {
      await ctx.cleanup();
    }
  });
});
