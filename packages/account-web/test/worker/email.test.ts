import Stripe from "stripe";
import { describe, expect, it, vi } from "vitest";
import { deleteAccount } from "../../src/auth.ts";
import { runCleanup } from "../../src/cleanup.ts";
import {
  changeNoticeSql,
  checkChangeNotice,
  DAILY_CAP,
  drainOutbox,
  type EmailKind,
  type EmailTransport,
  enqueue,
  INACTIVE,
  makeTransport,
  monthsAgo,
  noopTransport,
  RESEND_URL,
  resendTransport,
  runInactiveAccounts,
  toHtml,
} from "../../src/email.ts";
import { TERMS_VERSION } from "../../src/terms.ts";
import { makeTestApp, request, signedInUser, testEnv } from "./helpers.ts";

const SECRET = "test-webhook-signing-secret";
const signer = new Stripe("test-stripe-key");
const cryptoProvider = Stripe.createSubtleCryptoProvider();
const DAY = 86_400;
const env = { ...testEnv, RESEND_FROM: "Conveno <noreply@example.test>" };
const noSleep = async () => {};
const db = testEnv.DB;

/** A mocked Resend: records requests, answers with `respond`. */
function mockResend(respond: (n: number) => Response = () => Response.json({ id: "em_1" })) {
  const calls: Array<{ url: string; headers: Headers; body: Record<string, unknown> }> = [];
  const fetchFn = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({
      url: String(url),
      headers: new Headers(init?.headers),
      body: JSON.parse(String(init?.body)),
    });
    return respond(calls.length);
  }) as unknown as typeof fetch;
  return { calls, transport: resendTransport("re_test_key", fetchFn) };
}

const outbox = async () =>
  (
    await db
      .prepare("SELECT kind, status, attempts, idempotency_key FROM email_outbox ORDER BY id")
      .all<{ kind: string; status: string; attempts: number; idempotency_key: string }>()
  ).results;

async function clearEmail() {
  await db.batch([db.prepare("DELETE FROM email_outbox"), db.prepare("DELETE FROM email_daily")]);
}

describe("transport", () => {
  it("posts to Resend with the key, an Idempotency-Key and no tracking fields", async () => {
    const { calls, transport } = mockResend();
    const r = await transport.send({
      from: "a@example.test",
      to: "b@example.test",
      subject: "s",
      text: "t",
      html: "<p>t</p>",
      idempotencyKey: "k-1",
    });
    expect(r).toEqual({ ok: true });
    expect(calls[0]?.url).toBe(RESEND_URL);
    expect(calls[0]?.headers.get("authorization")).toBe("Bearer re_test_key");
    expect(calls[0]?.headers.get("idempotency-key")).toBe("k-1");
    expect(Object.keys(calls[0]?.body ?? {}).sort()).toEqual([
      "from",
      "html",
      "reply_to",
      "subject",
      "text",
      "to",
    ]);
  });

  it("is the no-op transport without a key or a From address", () => {
    expect(makeTransport({})).toBe(noopTransport);
    expect(makeTransport({ RESEND_API_KEY: "k" })).toBe(noopTransport);
    expect(makeTransport({ RESEND_FROM: "a@b.test" })).toBe(noopTransport);
    expect(makeTransport({ RESEND_API_KEY: "k", RESEND_FROM: "a@b.test" }).live).toBe(true);
  });

  it("marks 429 and 5xx retryable, 422 not, and keeps only the error name", async () => {
    const mk = (status: number, body: unknown) =>
      mockResend(() => Response.json(body, { status })).transport.send({
        from: "a@x.test",
        to: "b@x.test",
        subject: "s",
        text: "t",
        html: "t",
        idempotencyKey: "k",
      });
    expect(await mk(429, { name: "rate_limit_exceeded" })).toMatchObject({
      retry: true,
      stop: true,
      code: "rate_limit_exceeded",
    });
    expect(await mk(500, {})).toMatchObject({ retry: true, stop: false });
    expect(await mk(422, { name: "validation_error", message: "bad b@x.test" })).toEqual({
      ok: false,
      status: 422,
      retry: false,
      stop: false,
      code: "validation_error",
    });
  });
});

describe("templates", () => {
  it("renders HTML without images or tracking and escapes text", () => {
    const html = toHtml("Hi <b>\n\nSee https://conveno.dev/terms/ now.\n\nPlan\n- A & B");
    expect(html).toContain("&lt;b&gt;");
    expect(html).toContain('<a href="https://conveno.dev/terms/">https://conveno.dev/terms/</a>');
    expect(html).toContain("<li>A &amp; B</li>");
    expect(html).not.toMatch(/<img|<script/);
  });
});

describe("contract confirmation", () => {
  async function sendEvent(app: ReturnType<typeof makeTestApp>["app"], evt: unknown) {
    const body = JSON.stringify(evt);
    const header = await signer.webhooks.generateTestHeaderStringAsync({
      payload: body,
      secret: SECRET,
      cryptoProvider,
    });
    return app.fetch(
      request("/api/stripe/webhook", {
        method: "POST",
        headers: { "stripe-signature": header },
        body,
      }),
      env,
    );
  }
  const subEvent = (
    type: string,
    userId: string,
    o: { status: string; key?: string; trialEnd?: number | null; previous?: unknown } = {
      status: "trialing",
    },
  ) => ({
    id: `evt_${crypto.randomUUID()}`,
    object: "event",
    type,
    created: 1_800_000_000,
    data: {
      object: {
        id: `sub_${userId}`,
        object: "subscription",
        customer: `cus_${userId}`,
        status: o.status,
        trial_end: o.trialEnd === undefined ? Math.floor(Date.now() / 1000) + 14 * DAY : o.trialEnd,
        cancel_at_period_end: false,
        metadata: { app: "conveno", conveno_user_id: userId },
        items: {
          data: [
            {
              current_period_end: Math.floor(Date.now() / 1000) + 400 * DAY,
              price: { lookup_key: o.key ?? "conveno_pro_yearly" },
            },
          ],
        },
      },
      ...(o.previous ? { previous_attributes: o.previous } : {}),
    },
  });

  it("is sent from customer.subscription.created with plan, price, trial end, cancel and withdrawal text", async () => {
    await clearEmail();
    const { calls, transport } = mockResend();
    const { app, deps } = makeTestApp();
    deps.email = () => transport;
    deps.sleep = noSleep;
    const { user } = await signedInUser(deps);
    const r = await sendEvent(app, subEvent("customer.subscription.created", user.id));
    expect(r.status).toBe(200);

    expect(calls).toHaveLength(1);
    const body = calls[0]?.body as { to: string[]; text: string; html: string; subject: string };
    expect(body.to).toEqual([user.email]);
    expect(calls[0]?.headers.get("idempotency-key")).toBe(`conveno-contract-sub_${user.id}`);
    for (const part of [
      "Conveno Pro, yearly",
      "$60 a year",
      "Free trial: 14 days, ending on",
      "Manage billing",
      "within 14 days",
      "https://conveno.dev/terms/",
      "https://conveno.dev/privacy/",
      `version of ${TERMS_VERSION}`,
    ]) {
      expect(body.text).toContain(part);
    }
    expect(body.html).toContain('href="https://conveno.dev/terms/"');
    expect((await outbox())[0]).toMatchObject({ kind: "contract", status: "sent" });
  });

  it("is not queued twice when Stripe replays the subscription", async () => {
    await clearEmail();
    const { calls, transport } = mockResend();
    const { app, deps } = makeTestApp();
    deps.email = () => transport;
    deps.sleep = noSleep;
    const { user } = await signedInUser(deps);
    await sendEvent(app, subEvent("customer.subscription.created", user.id));
    await sendEvent(app, subEvent("customer.subscription.created", user.id));
    expect(calls).toHaveLength(1);
    expect(await outbox()).toHaveLength(1);
  });

  it("also covers a paid Checkout that starts incomplete and then turns active", async () => {
    await clearEmail();
    const { calls, transport } = mockResend();
    const { app, deps } = makeTestApp();
    deps.email = () => transport;
    deps.sleep = noSleep;
    const { user } = await signedInUser(deps);
    await sendEvent(
      app,
      subEvent("customer.subscription.created", user.id, { status: "incomplete" }),
    );
    expect(calls).toHaveLength(0);
    await sendEvent(
      app,
      subEvent("customer.subscription.updated", user.id, {
        status: "active",
        trialEnd: null,
        key: "conveno_pro_monthly",
        previous: { status: "incomplete" },
      }),
    );
    expect(calls).toHaveLength(1);
    const text = String(calls[0]?.body.text);
    expect(text).toContain("$6 a month");
    expect(text).toContain("was charged when you subscribed");
    // An ordinary later update queues nothing.
    await sendEvent(
      app,
      subEvent("customer.subscription.updated", user.id, { status: "active", trialEnd: null }),
    );
    expect(calls).toHaveLength(1);
  });

  it("queues without sending when no Resend key is set, and a webhook still answers 200", async () => {
    await clearEmail();
    const { app, deps } = makeTestApp();
    const { user } = await signedInUser(deps);
    const r = await sendEvent(app, subEvent("customer.subscription.created", user.id));
    expect(r.status).toBe(200);
    expect((await outbox())[0]).toMatchObject({ kind: "contract", status: "pending" });
  });
});

describe("yearly renewal reminder", () => {
  const upcoming = (customer: string) => ({
    id: `evt_${crypto.randomUUID()}`,
    object: "event",
    type: "invoice.upcoming",
    created: 1_800_000_500,
    data: {
      object: {
        object: "invoice",
        customer,
        amount_due: 6000,
        currency: "usd",
        next_payment_attempt: Math.floor(Date.now() / 1000) + 30 * DAY,
      },
    },
  });

  async function setup(key: string, status = "active", cancel = 0) {
    await clearEmail();
    const t = makeTestApp();
    const { user } = await signedInUser(t.deps);
    await db
      .prepare(
        `INSERT INTO subscription (user_id, stripe_customer_id, stripe_subscription_id, status,
           price_lookup_key, current_period_end, cancel_at_period_end, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 1)`,
      )
      .bind(user.id, `cus_${user.id}`, `sub_${user.id}`, status, key, 1_900_000_000, cancel)
      .run();
    return { ...t, user };
  }
  async function send(
    app: { fetch: (r: Request, e: typeof env) => Promise<Response> },
    evt: unknown,
  ) {
    const body = JSON.stringify(evt);
    const header = await signer.webhooks.generateTestHeaderStringAsync({
      payload: body,
      secret: SECRET,
      cryptoProvider,
    });
    return app.fetch(
      request("/api/stripe/webhook", {
        method: "POST",
        headers: { "stripe-signature": header },
        body,
      }),
      env,
    );
  }

  it("emails a yearly subscriber once", async () => {
    const { calls, transport } = mockResend();
    const { app, deps, user } = await setup("conveno_pro_yearly");
    deps.email = () => transport;
    deps.sleep = noSleep;
    const evt = upcoming(`cus_${user.id}`);
    await send(app, evt);
    await send(app, { ...evt, id: "evt_again" });
    expect(calls).toHaveLength(1);
    const text = String(calls[0]?.body.text);
    expect(text).toContain("renews automatically on");
    expect(text).toContain("$60");
    expect(text).toContain("Manage billing");
  });

  it("sends nothing for monthly plans, trials or a plan set to cancel", async () => {
    for (const [key, status, cancel] of [
      ["conveno_pro_monthly", "active", 0],
      ["conveno_pro_yearly", "trialing", 0],
      ["conveno_pro_yearly", "active", 1],
    ] as const) {
      const { transport, calls } = mockResend();
      const { app, deps, user } = await setup(key, status, cancel);
      deps.email = () => transport;
      deps.sleep = noSleep;
      await send(app, upcoming(`cus_${user.id}`));
      expect(calls).toHaveLength(0);
      expect(await outbox()).toHaveLength(0);
    }
  });
});

describe("outbox", () => {
  async function queue(n: number, kind: EmailKind = "inactive_warning") {
    const { deps } = makeTestApp();
    const { user } = await signedInUser(deps);
    for (let i = 0; i < n; i += 1) {
      await enqueue(db, user.id, kind, { lastSignIn: 1 }, `k-${kind}-${user.id}-${i}`, 1);
    }
    return [user];
  }
  const opts = { nowMs: Date.now(), maxSends: 100, sleep: noSleep };

  it("stops at the daily cap and carries the rest to the next day", async () => {
    await clearEmail();
    // Start the day 3 short of the cap rather than sending DAILY_CAP emails, which is slow on Windows.
    await db
      .prepare("INSERT INTO email_daily (day, sent) VALUES (?, ?)")
      .bind(new Date(opts.nowMs).toISOString().slice(0, 10), DAILY_CAP - 3)
      .run();
    await queue(8);
    const { transport } = mockResend();
    const a = await drainOutbox(env, transport, opts);
    expect(a.sent).toBe(3);
    const b = await drainOutbox(env, transport, opts);
    expect(b).toMatchObject({ sent: 0, idle: true });
    const c = await drainOutbox(env, transport, { ...opts, nowMs: opts.nowMs + DAY * 1000 });
    expect(c.sent).toBe(5);
  });

  it("waits between sends and sends contract mail before bulk notices", async () => {
    await clearEmail();
    const order: string[] = [];
    const sleep = vi.fn(async () => {});
    const { deps } = makeTestApp();
    const other = await signedInUser(deps);
    await enqueue(
      db,
      other.user.id,
      "change_notice",
      { topic: "price", summary: "x", effective: "2099-01-01" },
      "k-cn",
      1,
    );
    const { user } = await signedInUser(deps);
    await enqueue(db, user.id, "contract", { interval: "monthly", trialEnd: null }, "k-c", 1);
    const transport: EmailTransport = {
      live: true,
      async send(e) {
        order.push(e.subject);
        return { ok: true };
      },
    };
    await drainOutbox(env, transport, { ...opts, sleep });
    expect(order[0]).toContain("Conveno Pro subscription");
    expect(order).toHaveLength(2);
    expect(sleep).toHaveBeenCalledTimes(1);
    expect(sleep).toHaveBeenCalledWith(600);
  });

  it("retries a failure later, then gives up, and logs no address", async () => {
    await clearEmail();
    const [user] = await queue(1);
    const logged: string[] = [];
    const spy = vi.spyOn(console, "error").mockImplementation((...a) => {
      logged.push(a.join(" "));
    });
    const { transport } = mockResend(() =>
      Response.json({ name: "internal_server_error" }, { status: 500 }),
    );
    const t0 = Date.now();
    const first = await drainOutbox(env, transport, { ...opts, nowMs: t0 });
    expect(first).toMatchObject({ sent: 0, retry: 1 });
    // Not due again right away.
    expect((await drainOutbox(env, transport, { ...opts, nowMs: t0 + 60_000 })).retry).toBe(0);
    let t = t0;
    for (let i = 0; i < 10; i += 1) {
      t += 2 * DAY * 1000;
      await drainOutbox(env, transport, { ...opts, nowMs: t });
    }
    expect((await outbox())[0]).toMatchObject({ status: "failed", attempts: 8 });
    spy.mockRestore();
    expect(logged.length).toBeGreaterThan(0);
    expect(logged.join("\n")).not.toContain(user?.email);
    expect(logged.join("\n")).not.toContain("@");
  });

  it("stops the run on a 429 and leaves the rest pending", async () => {
    await clearEmail();
    await queue(3);
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const { transport, calls } = mockResend(() =>
      Response.json({ name: "rate_limit_exceeded" }, { status: 429 }),
    );
    const r = await drainOutbox(env, transport, opts);
    spy.mockRestore();
    expect(calls).toHaveLength(1);
    expect(r.retry).toBe(1);
    expect((await outbox()).filter((o) => o.status === "pending")).toHaveLength(3);
  });

  it("does nothing with the no-op transport", async () => {
    await clearEmail();
    await queue(2);
    expect(await drainOutbox(env, noopTransport, opts)).toMatchObject({ idle: true, sent: 0 });
    expect((await outbox()).every((o) => o.status === "pending")).toBe(true);
  });

  it("is pruned by the daily cleanup once sent and old", async () => {
    await clearEmail();
    await queue(1);
    const { transport } = mockResend();
    await drainOutbox(env, transport, opts);
    const later = Date.now() + 100 * DAY * 1000;
    const r = await runCleanup(db, later);
    expect(r.emails).toBeGreaterThanOrEqual(1);
    expect(await outbox()).toHaveLength(0);
  });
});

describe("change notice", () => {
  const now = Date.UTC(2026, 11, 1);
  const input = {
    topic: "price" as const,
    summary: "The monthly price goes to $8.",
    effective: "2027-02-01",
  };

  it("refuses a date under 30 days out and counts the sending time", () => {
    expect(checkChangeNotice(input, now, 10)).toBeNull();
    expect(checkChangeNotice({ ...input, effective: "2026-12-20" }, now, 10)).toMatch(/or later/);
    expect(checkChangeNotice({ ...input, effective: "2027-01-05" }, now, 10 * DAILY_CAP)).toMatch(
      /or later/,
    );
    expect(checkChangeNotice({ ...input, summary: " " }, now, 1)).toMatch(/empty/);
    expect(checkChangeNotice({ ...input, effective: "tomorrow" }, now, 1)).toMatch(/YYYY-MM-DD/);
  });

  it("queues one row per user, once, and the cron sends them", async () => {
    await clearEmail();
    await db.prepare('DELETE FROM "user"').run();
    const { deps } = makeTestApp();
    const a = await signedInUser(deps);
    const b = await signedInUser(deps);
    const sql = changeNoticeSql({ ...input, summary: "It's $8 now" }, Date.now());
    await db.exec(sql.replace(/\n/g, " "));
    await db.exec(sql.replace(/\n/g, " "));
    const mine = (await outbox()).filter((o) => o.kind === "change_notice");
    expect(mine.length).toBeGreaterThanOrEqual(2);
    expect(new Set(mine.map((o) => o.idempotency_key)).size).toBe(mine.length);

    const { calls, transport } = mockResend();
    // The effective date in the SQL is fixed, so send from a clock 30+ days before it.
    const sendAt = Date.parse("2026-12-15T00:00:00Z");
    await drainOutbox(env, transport, { nowMs: sendAt, maxSends: 100, sleep: noSleep });
    const to = calls.map((c) => (c.body.to as string[])[0]);
    expect(to).toContain(a.user.email);
    expect(to).toContain(b.user.email);
    const text = String(calls[0]?.body.text);
    expect(text).toContain("2027-02-01");
    expect(text).toContain("It's $8 now");
  });

  it("does not send a notice whose date is now under 30 days away", async () => {
    await clearEmail();
    await db.prepare('DELETE FROM "user"').run();
    const { deps } = makeTestApp();
    await signedInUser(deps);
    await db.exec(changeNoticeSql(input, Date.now()).replace(/\n/g, " "));
    const { calls, transport } = mockResend();
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    await drainOutbox(env, transport, {
      nowMs: Date.parse("2027-01-15T00:00:00Z"),
      maxSends: 100,
      sleep: noSleep,
    });
    spy.mockRestore();
    expect(calls).toHaveLength(0);
    expect((await outbox()).every((o) => o.status === "failed")).toBe(true);
  });
});

describe("inactive accounts", () => {
  const now = Date.now();
  const del = (deps: ReturnType<typeof makeTestApp>["deps"]) => (id: string) =>
    deleteAccount(env, deps, id);

  async function inactiveUser(deps: ReturnType<typeof makeTestApp>["deps"], monthsAgoN: number) {
    const { user } = await signedInUser(deps);
    await db
      .prepare(
        "UPDATE account_activity SET last_sign_in_at = ?, inactive_warned_at = NULL WHERE user_id = ?",
      )
      .bind(monthsAgo(now, monthsAgoN) - DAY, user.id)
      .run();
    return user;
  }
  const activity = (id: string) =>
    db
      .prepare("SELECT last_sign_in_at, inactive_warned_at FROM account_activity WHERE user_id = ?")
      .bind(id)
      .first<{ last_sign_in_at: number; inactive_warned_at: number | null }>();

  it("records a sign-in when a session is created, and clears a warning on the next one", async () => {
    const { deps } = makeTestApp();
    const { user } = await signedInUser(deps);
    const a = await activity(user.id);
    expect(a?.last_sign_in_at).toBeGreaterThan(Math.floor(now / 1000) - 5);
    await db
      .prepare("UPDATE account_activity SET inactive_warned_at = 5 WHERE user_id = ?")
      .bind(user.id)
      .run();
    const { createAuth } = await import("../../src/auth.ts");
    const ctx = await createAuth(env, deps).$context;
    await ctx.internalAdapter.createSession(user.id);
    expect((await activity(user.id))?.inactive_warned_at).toBeNull();
  });

  it("warns at 23 months, deletes after 24 months and 30 days from the warning, and not before", async () => {
    await clearEmail();
    const t = makeTestApp();
    const warnMe = await inactiveUser(t.deps, INACTIVE.warnAfterMonths);
    const fresh = await inactiveUser(t.deps, 22);

    const first = await runInactiveAccounts(db, del(t.deps), now);
    expect(first.warningsQueued).toBeGreaterThanOrEqual(1);
    const rows = await db
      .prepare("SELECT user_id FROM email_outbox WHERE kind = 'inactive_warning'")
      .all<{ user_id: string }>();
    const warned = rows.results.map((r) => r.user_id);
    expect(warned).toContain(warnMe.id);
    expect(warned).not.toContain(fresh.id);
    // Running again queues nothing new.
    expect((await runInactiveAccounts(db, del(t.deps), now)).warningsQueued).toBe(0);

    // The warning goes out.
    const { calls, transport } = mockResend();
    await drainOutbox(env, transport, { nowMs: now, maxSends: 100, sleep: noSleep });
    expect(calls.some((c) => (c.body.to as string[])[0] === warnMe.email)).toBe(true);
    expect((await activity(warnMe.id))?.inactive_warned_at).not.toBeNull();

    // 23 months: warned but not yet 24 months idle, so kept.
    expect((await runInactiveAccounts(db, del(t.deps), now)).deleted).toBe(0);
  });

  it("deletes the account, Stripe customer and billing rows once the warning is old enough", async () => {
    await clearEmail();
    const t = makeTestApp();
    const user = await inactiveUser(t.deps, INACTIVE.deleteAfterMonths);
    await db
      .prepare(
        `INSERT INTO subscription (user_id, stripe_customer_id, status, updated_at) VALUES (?, ?, 'canceled', 1)`,
      )
      .bind(user.id, `cus_${user.id}`)
      .run();
    await db
      .prepare("INSERT INTO device (id, user_id, name, created_at) VALUES (?, ?, 'd', 1)")
      .bind(`dev_${user.id}`, user.id)
      .run();
    await db
      .prepare(
        "INSERT INTO revoked_device (user_id, device_id, revoked_at) VALUES (?, '01KB0000000000000000000002', 1)",
      )
      .bind(user.id)
      .run();
    const nowS = Math.floor(now / 1000);

    // Warned yesterday: too soon.
    await db
      .prepare("UPDATE account_activity SET inactive_warned_at = ? WHERE user_id = ?")
      .bind(nowS - DAY, user.id)
      .run();
    expect((await runInactiveAccounts(db, del(t.deps), now)).deleted).toBe(0);
    // Signing in after the warning would clear it; here it is old enough.
    await db
      .prepare("UPDATE account_activity SET inactive_warned_at = ? WHERE user_id = ?")
      .bind(nowS - 31 * DAY, user.id)
      .run();
    const r = await runInactiveAccounts(db, del(t.deps), now);
    expect(r.deleted).toBeGreaterThanOrEqual(1);

    expect(t.calls.customersDel).toHaveBeenCalledWith(`cus_${user.id}`);
    for (const [table, col] of [
      ["user", "id"],
      ["subscription", "user_id"],
      ["device", "user_id"],
      ["device_session", "user_id"],
      ["revoked_device", "user_id"],
      ["account_activity", "user_id"],
      ["email_outbox", "user_id"],
      ["session", "userId"],
    ] as const) {
      const n = await db
        .prepare(`SELECT COUNT(*) AS n FROM "${table}" WHERE "${col}" = ?`)
        .bind(user.id)
        .first<{ n: number }>();
      expect(n?.n, table).toBe(0);
    }
    // The same deletion code wipes what the relay holds for the account.
    const relay = (env as unknown as { RELAY: { deleted(): Promise<string[]> } }).RELAY;
    expect(await relay.deleted()).toContain(user.id);
  });

  it("keeps an inactive subscriber with an active subscription", async () => {
    await clearEmail();
    const t = makeTestApp();
    const user = await inactiveUser(t.deps, 30);
    await db
      .prepare(
        `INSERT INTO subscription (user_id, stripe_customer_id, status, updated_at) VALUES (?, 'cus_a', 'active', 1)`,
      )
      .bind(user.id)
      .run();
    await db
      .prepare("UPDATE account_activity SET inactive_warned_at = 1 WHERE user_id = ?")
      .bind(user.id)
      .run();
    await runInactiveAccounts(db, del(t.deps), now);
    const rows = await db
      .prepare("SELECT 1 FROM email_outbox WHERE user_id = ?")
      .bind(user.id)
      .all();
    expect(rows.results).toHaveLength(0);
    expect(
      await db.prepare(`SELECT 1 AS x FROM "user" WHERE id = ?`).bind(user.id).first(),
    ).not.toBeNull();
  });

  it("leaves a user who signed in after the warning", async () => {
    await clearEmail();
    const t = makeTestApp();
    const user = await inactiveUser(t.deps, 25);
    const nowS = Math.floor(now / 1000);
    await db
      .prepare("UPDATE account_activity SET inactive_warned_at = ? WHERE user_id = ?")
      .bind(nowS - 40 * DAY, user.id)
      .run();
    const { createAuth } = await import("../../src/auth.ts");
    await (await createAuth(env, t.deps).$context).internalAdapter.createSession(user.id);
    await runInactiveAccounts(db, del(t.deps), now);
    expect(
      await db.prepare(`SELECT 1 AS x FROM "user" WHERE id = ?`).bind(user.id).first(),
    ).not.toBeNull();
  });
});
