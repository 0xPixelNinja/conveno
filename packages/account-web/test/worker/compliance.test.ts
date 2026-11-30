import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { createAuth } from "../../src/auth.ts";
import { RETENTION, runCleanup } from "../../src/cleanup.ts";
import worker from "../../src/index.ts";
import { formPost, makeTestApp, NOW, request, signedInUser, testEnv } from "./helpers.ts";

const submitText = (p: { custom_text?: { submit?: unknown } } | undefined): string => {
  const submit = p?.custom_text?.submit;
  return typeof submit === "object" && submit
    ? ((submit as { message?: string }).message ?? "")
    : "";
};
const iso = (ms: number) => new Date(ms).toISOString();

describe("GitHub tokens are not stored", () => {
  it("blanks the tokens on create and on update", async () => {
    const { deps } = makeTestApp();
    const { user } = await signedInUser(deps);
    const ctx = await createAuth(testEnv, deps).$context;
    const account = await ctx.internalAdapter.createAccount({
      userId: user.id,
      providerId: "github",
      accountId: "gh-1",
      accessToken: "gho_secret",
      refreshToken: "ghr_secret",
      idToken: "id_secret",
      accessTokenExpiresAt: new Date(NOW + 1000),
      scope: "read:user,user:email",
    });
    const read = () =>
      testEnv.DB.prepare(
        `SELECT "accessToken", "refreshToken", "idToken", "accessTokenExpiresAt", "scope" FROM account WHERE id = ?`,
      )
        .bind(account.id)
        .first();
    expect(await read()).toEqual({
      accessToken: null,
      refreshToken: null,
      idToken: null,
      accessTokenExpiresAt: null,
      scope: "read:user,user:email",
    });
    await ctx.internalAdapter.updateAccount(account.id, { accessToken: "gho_again" });
    expect((await read())?.accessToken).toBeNull();
  });

  it("migration 0003 clears tokens that were saved before", async () => {
    const { deps } = makeTestApp();
    const { user } = await signedInUser(deps);
    await testEnv.DB.prepare(
      `INSERT INTO account (id, accountId, providerId, userId, accessToken, refreshToken, idToken, createdAt, updatedAt)
       VALUES ('old1', 'gh-old', 'github', ?, 'gho_old', 'ghr_old', 'idt_old', ?, ?)`,
    )
      .bind(user.id, iso(NOW), iso(NOW))
      .run();
    const migration = (
      env as unknown as { TEST_MIGRATIONS: { name: string; queries: string[] }[] }
    ).TEST_MIGRATIONS.find((m) => m.name.startsWith("0003"));
    expect(migration).toBeDefined();
    for (const q of migration?.queries ?? []) await testEnv.DB.prepare(q).run();
    const row = await testEnv.DB.prepare(
      `SELECT accessToken, refreshToken, idToken FROM account WHERE id = 'old1'`,
    ).first();
    expect(row).toEqual({ accessToken: null, refreshToken: null, idToken: null });
  });
});

describe("scheduled cleanup", () => {
  it("deletes only rows past their retention", async () => {
    const { deps } = makeTestApp();
    const { user } = await signedInUser(deps);
    const db = testEnv.DB;
    const now = Date.now();
    const day = 86_400_000;
    const session = (id: string, expires: number) =>
      db
        .prepare(
          `INSERT INTO session (id, expiresAt, token, createdAt, updatedAt, userId) VALUES (?, ?, ?, ?, ?, ?)`,
        )
        .bind(id, iso(expires), `tok-${id}`, iso(now - 40 * day), iso(now - 40 * day), user.id);
    await db.batch([
      session("s-old", now - RETENTION.sessionAfterExpiryMs - day),
      session("s-grace", now - 2 * day),
      session("s-live", now + 10 * day),
      db
        .prepare("INSERT INTO stripe_event (id, type, received_at) VALUES ('e-old', 't', ?)")
        .bind(Math.floor((now - RETENTION.stripeEventMs - day) / 1000)),
      db
        .prepare("INSERT INTO stripe_event (id, type, received_at) VALUES ('e-new', 't', ?)")
        .bind(Math.floor((now - 5 * day) / 1000)),
      db
        .prepare(
          `INSERT INTO verification (id, identifier, value, expiresAt, createdAt, updatedAt) VALUES (?, 'i', 'v', ?, ?, ?)`,
        )
        .bind("v-old", iso(now - 1000), iso(now), iso(now)),
      db
        .prepare(
          `INSERT INTO verification (id, identifier, value, expiresAt, createdAt, updatedAt) VALUES (?, 'i', 'v', ?, ?, ?)`,
        )
        .bind("v-new", iso(now + day), iso(now), iso(now)),
      db
        .prepare(
          `INSERT INTO deviceCode (id, deviceCode, userCode, expiresAt, status) VALUES ('d-old', 'dc1', 'uc1', ?, 'pending')`,
        )
        .bind(iso(now - 1000)),
      db
        .prepare(
          `INSERT INTO deviceCode (id, deviceCode, userCode, expiresAt, status) VALUES ('d-new', 'dc2', 'uc2', ?, 'pending')`,
        )
        .bind(iso(now + 60_000)),
      db
        .prepare(`INSERT INTO rateLimit (id, key, count, lastRequest) VALUES ('r-old', 'k1', 1, ?)`)
        .bind(now - RETENTION.rateLimitMs - 1000),
      db
        .prepare(`INSERT INTO rateLimit (id, key, count, lastRequest) VALUES ('r-new', 'k2', 1, ?)`)
        .bind(now - 1000),
      ...["s-old", "s-live"].map((s, i) =>
        db
          .prepare(
            "INSERT INTO device_session (session_id, user_id, device_id, created_at) VALUES (?, ?, ?, 1)",
          )
          .bind(s, user.id, `01KB000000000000000000000${i + 1}`),
      ),
      db
        .prepare(
          "INSERT INTO revoked_device (user_id, device_id, revoked_at) VALUES (?, '01KB0000000000000000000009', 1)",
        )
        .bind(user.id),
    ]);

    // Through the Worker's `scheduled` handler, as the cron trigger calls it.
    await worker.scheduled({} as ScheduledController, testEnv);

    const ids = async (sql: string) =>
      ((await db.prepare(sql).all<{ id: string }>()).results ?? []).map((r) => r.id).sort();
    expect(await ids("SELECT id FROM session WHERE id LIKE 's-%'")).toEqual(["s-grace", "s-live"]);
    expect(await ids("SELECT id FROM stripe_event")).toEqual(["e-new"]);
    expect(await ids("SELECT id FROM verification")).toEqual(["v-new"]);
    expect(await ids("SELECT id FROM deviceCode")).toEqual(["d-new"]);
    expect(await ids("SELECT id FROM rateLimit WHERE id LIKE 'r-%'")).toEqual(["r-new"]);
    // A device binding goes with its session; a revoked device id stays with the account.
    expect(await ids("SELECT session_id AS id FROM device_session")).toEqual(["s-live"]);
    expect(await ids("SELECT device_id AS id FROM revoked_device")).toEqual([
      "01KB0000000000000000000009",
    ]);
  });

  it("reports counts and is safe to run twice", async () => {
    const first = await runCleanup(testEnv.DB, Date.now());
    const second = await runCleanup(testEnv.DB, Date.now());
    expect(Object.values(second).every((n) => n === 0)).toBe(true);
    expect(Object.keys(first)).toContain("sessions");
  });
});

describe("renewal terms", () => {
  it("asks for terms consent and shows renewal wording at Checkout", async () => {
    const { app, deps, calls } = makeTestApp();
    const { headers } = await signedInUser(deps);
    // Set explicitly: wrangler.jsonc may turn the box off until a Terms URL is saved in Stripe.
    const on = { ...testEnv, STRIPE_TERMS_CONSENT: "on" };
    const r = await app.fetch(formPost("/account/checkout", { interval: "yearly" }, headers), on);
    expect(r.status).toBe(303);
    const params = calls.sessionsCreate.mock.calls[0]?.[0];
    expect(params?.consent_collection).toEqual({ terms_of_service: "required" });
    const text = submitText(params);
    expect(text).toContain("$60");
    expect(text).toContain("renews automatically every year");
    expect(text).toContain("Cancel any time");
    expect(text).toContain("14-day trial");
  });

  it("can leave out the consent box", async () => {
    const { app, deps, calls } = makeTestApp();
    const { headers } = await signedInUser(deps);
    const off = { ...testEnv, STRIPE_TERMS_CONSENT: "off" };
    await app.fetch(formPost("/account/checkout", { interval: "monthly" }, headers), off);
    const params = calls.sessionsCreate.mock.calls[0]?.[0];
    expect(params?.consent_collection).toBeUndefined();
    expect(submitText(params)).toContain("$6");
  });

  it("shows the renewal sentence and legal links on the account page", async () => {
    const { app, deps } = makeTestApp();
    const { headers } = await signedInUser(deps);
    const text = await (await app.fetch(request("/account", { headers }), testEnv)).text();
    expect(text).toContain("Renews automatically at $6 a month");
    expect(text).toContain('href="https://conveno.dev/terms/"');
    expect(text).toContain('href="https://conveno.dev/privacy/"');
  });
});
