import { describe, expect, it } from "vitest";
import {
  formPost,
  makeTestApp,
  NOW,
  request,
  signedInUser,
  signedInWith,
  testEnv,
} from "./helpers.ts";

const day = 86_400;

describe("account page", () => {
  it("shows the sign-in page when signed out", async () => {
    const { app } = makeTestApp();
    const r = await app.fetch(request("/account"), testEnv);
    expect(r.status).toBe(200);
    const text = await r.text();
    expect(text).toContain("Continue with GitHub");
    expect(text).toContain("Sign in with a passkey");
    expect(r.headers.get("content-security-policy")).toContain("script-src 'self'");
  });

  it("shows the free plan with the trial offer", async () => {
    const { app, deps } = makeTestApp();
    const { headers } = await signedInUser(deps);
    const text = await (await app.fetch(request("/account", { headers }), testEnv)).text();
    expect(text).toContain("Free");
    expect(text).toContain("Start 14-day trial");
    expect(text).toContain("no card");
  });

  it("shows trial days left and billing for a trialing user", async () => {
    const { app, deps } = makeTestApp();
    const { user, headers } = await signedInUser(deps);
    await testEnv.DB.prepare(
      `INSERT INTO subscription (user_id, stripe_customer_id, stripe_subscription_id, status, trial_end, updated_at)
       VALUES (?, 'cus_t', 'sub_t', 'trialing', ?, 0)`,
    )
      .bind(user.id, Math.floor(NOW / 1000) + 9 * day - 100)
      .run();
    const text = await (await app.fetch(request("/account", { headers }), testEnv)).text();
    expect(text).toContain("<b>9 days</b> left");
    expect(text).toContain("Manage billing");
    expect(text).not.toContain("Start 14-day trial");
  });

  it("lists devices and escapes their names", async () => {
    const { app, deps } = makeTestApp();
    const { user, headers } = await signedInUser(deps);
    await testEnv.DB.prepare(
      "INSERT INTO device (id, user_id, name, platform, created_at) VALUES ('d1', ?, ?, 'linux', 1)",
    )
      .bind(user.id, "<script>alert(1)</script>")
      .run();
    const text = await (await app.fetch(request("/account", { headers }), testEnv)).text();
    expect(text).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(text).not.toContain("<script>alert(1)");
  });

  it("warns about a failed payment", async () => {
    const { app, deps } = makeTestApp();
    const { user, headers } = await signedInUser(deps);
    await testEnv.DB.prepare(
      `INSERT INTO subscription (user_id, stripe_customer_id, stripe_subscription_id, status, payment_failed_at, updated_at)
       VALUES (?, 'cus_p', 'sub_p', 'past_due', 5, 0)`,
    )
      .bind(user.id)
      .run();
    const text = await (await app.fetch(request("/account", { headers }), testEnv)).text();
    expect(text).toContain("last payment failed");
  });

  it("serves the passkey scripts from its own origin", async () => {
    const { app } = makeTestApp();
    const app_js = await app.fetch(request("/account/app.js"), testEnv);
    expect(app_js.headers.get("content-type")).toContain("javascript");
    const lib = await app.fetch(request("/account/webauthn.js"), testEnv);
    expect(await lib.text()).toContain("SimpleWebAuthnBrowser");
  });
});

describe("plan endpoint for the CLI", () => {
  it("needs a session", async () => {
    const { app } = makeTestApp();
    expect((await app.fetch(request("/api/account/me"), testEnv)).status).toBe(401);
  });

  it("returns plan and trial for a Bearer session token", async () => {
    const { app, deps } = makeTestApp();
    const { user, headers } = await signedInUser(deps);
    const trialEnd = Math.floor(NOW / 1000) + 3 * day;
    await testEnv.DB.prepare(
      "INSERT INTO subscription (user_id, status, trial_end, updated_at) VALUES (?, 'trialing', ?, 0)",
    )
      .bind(user.id, trialEnd)
      .run();
    const body = (await (
      await app.fetch(request("/api/account/me", { headers }), testEnv)
    ).json()) as Record<string, unknown>;
    expect(body.plan).toBe("pro");
    expect(body.trialDaysLeft).toBe(3);
    expect(body.trialEnd).toBe(trialEnd);
    expect(JSON.stringify(body)).not.toContain("@");
  });
});

describe("checkout and portal", () => {
  it("opens a 14-day trial that needs no card", async () => {
    const { app, deps, calls } = makeTestApp();
    const { user, headers } = await signedInUser(deps);
    const r = await app.fetch(
      formPost("/account/checkout", { interval: "monthly" }, headers),
      testEnv,
    );
    expect(r.status).toBe(303);
    expect(r.headers.get("location")).toBe("https://checkout.stripe.com/c/pay/cs_test_1");
    const params = calls.sessionsCreate.mock.calls[0]?.[0];
    expect(params).toMatchObject({
      mode: "subscription",
      customer: `cus_${user.id}`,
      client_reference_id: user.id,
      payment_method_collection: "if_required",
      line_items: [{ price: "price_conveno_pro_monthly", quantity: 1 }],
      subscription_data: {
        trial_period_days: 14,
        trial_settings: { end_behavior: { missing_payment_method: "cancel" } },
        metadata: { app: "conveno", conveno_user_id: user.id },
      },
    });
    expect(calls.pricesList.mock.calls[0]?.[0]).toMatchObject({
      lookup_keys: ["conveno_pro_monthly"],
    });
  });

  it("uses the yearly price", async () => {
    const { app, deps, calls } = makeTestApp();
    const { headers } = await signedInUser(deps);
    await app.fetch(formPost("/account/checkout", { interval: "yearly" }, headers), testEnv);
    expect(calls.pricesList.mock.calls[0]?.[0]).toMatchObject({
      lookup_keys: ["conveno_pro_yearly"],
    });
  });

  it("gives no second trial to a user who had a subscription", async () => {
    const { app, deps, calls } = makeTestApp();
    const { user, headers } = await signedInUser(deps);
    await testEnv.DB.prepare(
      `INSERT INTO subscription (user_id, stripe_customer_id, stripe_subscription_id, status, updated_at)
       VALUES (?, 'cus_old', 'sub_old', 'canceled', 0)`,
    )
      .bind(user.id)
      .run();
    await app.fetch(formPost("/account/checkout", { interval: "monthly" }, headers), testEnv);
    const params = calls.sessionsCreate.mock.calls[0]?.[0];
    expect(params?.customer).toBe("cus_old");
    expect(params?.subscription_data).not.toHaveProperty("trial_period_days");
    expect(params).not.toHaveProperty("payment_method_collection");
    expect(calls.customersCreate).not.toHaveBeenCalled();
  });

  it("does not open Checkout for someone already subscribed", async () => {
    const { app, deps, calls } = makeTestApp();
    const { user, headers } = await signedInUser(deps);
    await testEnv.DB.prepare(
      "INSERT INTO subscription (user_id, stripe_customer_id, stripe_subscription_id, status, updated_at) VALUES (?, 'cus_a', 'sub_a', 'active', 0)",
    )
      .bind(user.id)
      .run();
    const r = await app.fetch(
      formPost("/account/checkout", { interval: "monthly" }, headers),
      testEnv,
    );
    expect(r.headers.get("location")).toBe("/account");
    expect(calls.sessionsCreate).not.toHaveBeenCalled();
  });

  it("sends a past-due or unpaid subscriber to the portal, not to a second subscription", async () => {
    for (const status of ["past_due", "unpaid"]) {
      const { app, deps, calls } = makeTestApp();
      const { user, headers } = await signedInUser(deps);
      await testEnv.DB.prepare(
        "INSERT INTO subscription (user_id, stripe_customer_id, stripe_subscription_id, status, updated_at) VALUES (?, ?, ?, ?, 0)",
      )
        .bind(user.id, `cus_${status}`, `sub_${status}`, status)
        .run();
      const r = await app.fetch(
        formPost("/account/checkout", { interval: "monthly" }, headers),
        testEnv,
      );
      expect(r.headers.get("location")).toBe("https://billing.stripe.com/p/session/test_1");
      expect(calls.sessionsCreate).not.toHaveBeenCalled();
      expect(calls.portalCreate.mock.calls[0]?.[0]).toMatchObject({ customer: `cus_${status}` });
    }
  });

  it("opens the customer portal with the saved customer", async () => {
    const { app, deps, calls } = makeTestApp();
    const { user, headers } = await signedInUser(deps);
    await testEnv.DB.prepare(
      "INSERT INTO subscription (user_id, stripe_customer_id, updated_at) VALUES (?, 'cus_portal', 0)",
    )
      .bind(user.id)
      .run();
    const r = await app.fetch(formPost("/account/portal", {}, headers), testEnv);
    expect(r.headers.get("location")).toBe("https://billing.stripe.com/p/session/test_1");
    expect(calls.portalCreate.mock.calls[0]?.[0]).toMatchObject({
      customer: "cus_portal",
      return_url: "https://api.conveno.dev/account",
    });
  });

  it("needs a signed-in user", async () => {
    const { app, calls } = makeTestApp();
    const r = await app.fetch(formPost("/account/checkout", { interval: "monthly" }), testEnv);
    expect(r.headers.get("location")).toBe("/account");
    expect(calls.sessionsCreate).not.toHaveBeenCalled();
  });
});

describe("account deletion", () => {
  it("removes the user, their data and their Stripe customer", async () => {
    const { app, deps, calls } = makeTestApp();
    const { user, token } = await signedInUser(deps);
    const headers = { cookie: await signedInWith(deps, token) };
    await testEnv.DB.batch([
      testEnv.DB.prepare(
        "INSERT INTO subscription (user_id, stripe_customer_id, stripe_subscription_id, status, updated_at) VALUES (?, 'cus_del', 'sub_del', 'active', 0)",
      ).bind(user.id),
      testEnv.DB.prepare(
        "INSERT INTO device (id, user_id, name, created_at) VALUES ('dev_del', ?, 'laptop', 1)",
      ).bind(user.id),
      testEnv.DB.prepare(
        `INSERT INTO "deviceCode" (id, "deviceCode", "userCode", "userId", "expiresAt", status) VALUES ('dc1', 'dev', 'USER', ?, 0, 'pending')`,
      ).bind(user.id),
      testEnv.DB.prepare(
        `INSERT INTO device_session (session_id, user_id, device_id, created_at)
         SELECT id, "userId", '01KB0000000000000000000001', 1 FROM session WHERE "userId" = ? LIMIT 1`,
      ).bind(user.id),
      testEnv.DB.prepare(
        "INSERT INTO revoked_device (user_id, device_id, revoked_at) VALUES (?, '01KB0000000000000000000002', 1)",
      ).bind(user.id),
    ]);

    const wrong = await app.fetch(
      formPost("/account/delete", { confirm: "nope" }, headers),
      testEnv,
    );
    expect(wrong.headers.get("location")).toBe("/account?error=confirm");
    expect(calls.customersDel).not.toHaveBeenCalled();

    const r = await app.fetch(formPost("/account/delete", { confirm: "delete" }, headers), testEnv);
    expect(r.headers.get("location")).toBe("/account?deleted=1");
    expect(calls.customersDel).toHaveBeenCalledWith("cus_del");

    const count = async (sql: string) =>
      (await testEnv.DB.prepare(sql).bind(user.id).first<{ n: number }>())?.n;
    expect(await count('SELECT COUNT(*) AS n FROM "user" WHERE id = ?')).toBe(0);
    expect(await count('SELECT COUNT(*) AS n FROM session WHERE "userId" = ?')).toBe(0);
    expect(await count("SELECT COUNT(*) AS n FROM subscription WHERE user_id = ?")).toBe(0);
    expect(await count("SELECT COUNT(*) AS n FROM device WHERE user_id = ?")).toBe(0);
    expect(await count('SELECT COUNT(*) AS n FROM "deviceCode" WHERE "userId" = ?')).toBe(0);
    expect(await count("SELECT COUNT(*) AS n FROM device_session WHERE user_id = ?")).toBe(0);
    expect(await count("SELECT COUNT(*) AS n FROM revoked_device WHERE user_id = ?")).toBe(0);
    // The relay forgot the account too, a second time once the user row was gone, in case a
    // reset in between lifted its marker.
    expect((await relay().deleted()).filter((id) => id === user.id)).toHaveLength(2);
  });

  it("needs a GitHub sign-in: a passkey sign-in or a CLI login cannot delete the account", async () => {
    const { app, deps, calls } = makeTestApp();
    const { user, token, headers: bearer } = await signedInUser(deps);
    const cookie = await signedInWith(deps, token, "passkey");
    for (const headers of [{ cookie }, bearer]) {
      const r = await app.fetch(
        formPost("/account/delete", { confirm: "delete" }, headers),
        testEnv,
      );
      expect(r.headers.get("location")).toBe("/account?error=reauth");
    }
    expect(calls.customersDel).not.toHaveBeenCalled();
    expect(await relay().deleted()).not.toContain(user.id);
    expect(await userCount(user.id)).toBe(1);
  });

  it("cancels Stripe first, says so when the relay then fails, and a retry finishes", async () => {
    const { app, deps, calls } = makeTestApp();
    const { user, token } = await signedInUser(deps);
    const headers = { cookie: await signedInWith(deps, token) };
    await testEnv.DB.prepare(
      "INSERT INTO subscription (user_id, stripe_customer_id, status, updated_at) VALUES (?, 'cus_relay', 'active', 0)",
    )
      .bind(user.id)
      .run();
    await relay().failNext();
    let r = await app.fetch(formPost("/account/delete", { confirm: "delete" }, headers), testEnv);
    // The account survives, but is no longer billed, and the relay still lets its devices in.
    expect(r.headers.get("location")).toBe("/account?error=delete-stripe");
    expect(calls.customersDel).toHaveBeenCalledWith("cus_relay");
    expect(await relay().deleted()).not.toContain(user.id);
    expect(await userCount(user.id)).toBe(1);
    const page = await (
      await app.fetch(request("/account?error=delete-stripe", { headers }), testEnv)
    ).text();
    expect(page).toContain("Done: the subscription was cancelled");

    // Stripe no longer has the customer; that counts as done, and the rest goes through.
    calls.customersDel.mockRejectedValueOnce(
      Object.assign(new Error("gone"), { code: "resource_missing" }),
    );
    r = await app.fetch(formPost("/account/delete", { confirm: "delete" }, headers), testEnv);
    expect(r.headers.get("location")).toBe("/account?deleted=1");
    expect(await relay().deleted()).toContain(user.id);
    expect(await userCount(user.id)).toBe(0);
  });

  it("says every step but the user row was done when only that fails", async () => {
    const { app, deps } = makeTestApp();
    const { user, token } = await signedInUser(deps);
    const headers = { cookie: await signedInWith(deps, token) };
    const trigger = `keep_${user.id.replace(/[^A-Za-z0-9]/g, "")}`;
    await testEnv.DB.prepare(
      `CREATE TRIGGER ${trigger} BEFORE DELETE ON "user" WHEN old.id = '${user.id}' BEGIN SELECT RAISE(ABORT, 'kept'); END`,
    ).run();
    try {
      const r = await app.fetch(
        formPost("/account/delete", { confirm: "delete" }, headers),
        testEnv,
      );
      expect(r.headers.get("location")).toBe("/account?error=delete-rows");
      expect(await relay().deleted()).toContain(user.id);
      expect(await userCount(user.id)).toBe(1);
    } finally {
      await testEnv.DB.prepare(`DROP TRIGGER ${trigger}`).run();
    }
  });

  it("refuses to delete without the relay binding, instead of leaving the relay's data", async () => {
    const { app, deps, calls } = makeTestApp();
    const { user, token } = await signedInUser(deps);
    const headers = { cookie: await signedInWith(deps, token) };
    const env = { ...testEnv, RELAY: undefined };
    const r = await app.fetch(formPost("/account/delete", { confirm: "delete" }, headers), env);
    expect(r.headers.get("location")).toBe("/account?error=delete");
    expect(calls.customersDel).not.toHaveBeenCalled();
    const n = await testEnv.DB.prepare('SELECT COUNT(*) AS n FROM "user" WHERE id = ?')
      .bind(user.id)
      .first<{ n: number }>();
    expect(n?.n).toBe(1);
  });

  it("keeps the account when Stripe cannot delete the customer", async () => {
    const { app, deps, calls } = makeTestApp();
    const { user, token } = await signedInUser(deps);
    const headers = { cookie: await signedInWith(deps, token) };
    await testEnv.DB.prepare(
      "INSERT INTO subscription (user_id, stripe_customer_id, updated_at) VALUES (?, 'cus_fail', 0)",
    )
      .bind(user.id)
      .run();
    calls.customersDel.mockRejectedValueOnce(
      Object.assign(new Error("boom"), { code: "api_error" }),
    );
    const r = await app.fetch(formPost("/account/delete", { confirm: "delete" }, headers), testEnv);
    // Stripe goes first: nothing else was touched.
    expect(r.headers.get("location")).toBe("/account?error=delete");
    expect(await userCount(user.id)).toBe(1);
    expect(await relay().deleted()).not.toContain(user.id);
  });

  it("treats a customer Stripe no longer has as deleted", async () => {
    const { app, deps, calls } = makeTestApp();
    const { user, token } = await signedInUser(deps);
    const headers = { cookie: await signedInWith(deps, token) };
    await testEnv.DB.prepare(
      "INSERT INTO subscription (user_id, stripe_customer_id, updated_at) VALUES (?, 'cus_gone', 0)",
    )
      .bind(user.id)
      .run();
    calls.customersDel.mockRejectedValueOnce(
      Object.assign(new Error("gone"), { code: "resource_missing" }),
    );
    const r = await app.fetch(formPost("/account/delete", { confirm: "delete" }, headers), testEnv);
    expect(r.headers.get("location")).toBe("/account?deleted=1");
  });

  it("asks for a fresh sign-in when the session is old", async () => {
    const { app, deps } = makeTestApp();
    const { token } = await signedInUser(deps);
    const headers = { cookie: await signedInWith(deps, token) };
    await testEnv.DB.prepare('UPDATE session SET "createdAt" = ? WHERE token = ?')
      .bind(Date.now() - 3 * 86_400_000, token)
      .run();
    const r = await app.fetch(formPost("/account/delete", { confirm: "delete" }, headers), testEnv);
    expect(r.headers.get("location")).toBe("/account?error=reauth");
  });
});

const userCount = async (id: string) =>
  (
    await testEnv.DB.prepare('SELECT COUNT(*) AS n FROM "user" WHERE id = ?')
      .bind(id)
      .first<{ n: number }>()
  )?.n;

/** The stand-in for the relay's AccountAdmin entrypoint (vitest.config.ts). */
function relay() {
  return (
    testEnv as unknown as {
      RELAY: { deleted(): Promise<string[]>; failNext(): Promise<void> };
    }
  ).RELAY;
}
