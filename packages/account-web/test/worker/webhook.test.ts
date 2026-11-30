import Stripe from "stripe";
import { describe, expect, it } from "vitest";
import { getSubscription, planOf } from "../../src/plan.ts";
import { makeTestApp, request, signedInUser, testEnv } from "./helpers.ts";

const SECRET = "test-webhook-signing-secret";
const cryptoProvider = Stripe.createSubtleCryptoProvider();
const signer = new Stripe("test-stripe-key");

let seq = 0;

interface SubOpts {
  id?: string;
  status: string;
  userId: string;
  customer?: string;
  trialEnd?: number | null;
  cancelAtPeriodEnd?: boolean;
  lookupKey?: string;
  periodEnd?: number;
}

/** A trimmed customer.subscription object, with the period end on the item as in current API versions. */
function subscription(o: SubOpts) {
  return {
    id: o.id ?? `sub_${o.userId}`,
    object: "subscription",
    customer: o.customer ?? `cus_${o.userId}`,
    status: o.status,
    trial_end: o.trialEnd ?? null,
    cancel_at_period_end: o.cancelAtPeriodEnd ?? false,
    metadata: { app: "conveno", conveno_user_id: o.userId },
    items: {
      data: [
        {
          current_period_end: o.periodEnd ?? 1_900_000_000,
          price: { lookup_key: o.lookupKey ?? "conveno_pro_monthly" },
        },
      ],
    },
  };
}

function event(type: string, object: unknown, created?: number) {
  seq += 1;
  return {
    id: `evt_${crypto.randomUUID()}`,
    object: "event",
    type,
    created: created ?? 1_800_000_000 + seq,
    data: { object },
  };
}

async function send(
  app: ReturnType<typeof makeTestApp>["app"],
  evt: unknown,
  opts: { secret?: string; header?: string | null; body?: string } = {},
) {
  const body = opts.body ?? JSON.stringify(evt);
  const header =
    opts.header === undefined
      ? await signer.webhooks.generateTestHeaderStringAsync({
          payload: body,
          secret: opts.secret ?? SECRET,
          cryptoProvider,
        })
      : opts.header;
  return app.fetch(
    request("/api/stripe/webhook", {
      method: "POST",
      headers: header ? { "stripe-signature": header } : {},
      body,
    }),
    testEnv,
  );
}

const rowOf = (userId: string) => getSubscription(testEnv.DB, userId);

describe("webhook signature", () => {
  it("accepts a correctly signed event", async () => {
    const { app } = makeTestApp();
    const r = await send(app, event("customer.created", { id: "cus_x" }));
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ received: true });
  });

  it("rejects a missing header", async () => {
    const { app } = makeTestApp();
    const r = await send(app, event("customer.created", {}), { header: null });
    expect(r.status).toBe(400);
  });

  it("rejects the wrong secret", async () => {
    const { app } = makeTestApp();
    const r = await send(app, event("customer.created", {}), { secret: "another-secret" });
    expect(r.status).toBe(400);
  });

  it("rejects a body changed after signing", async () => {
    const { app, deps } = makeTestApp();
    const { user } = await signedInUser(deps);
    const evt = event(
      "customer.subscription.created",
      subscription({ status: "active", userId: user.id }),
    );
    const header = await signer.webhooks.generateTestHeaderStringAsync({
      payload: JSON.stringify(evt),
      secret: SECRET,
      cryptoProvider,
    });
    const tampered = JSON.stringify(evt).replace('"active"', '"trialing"');
    const r = await send(app, evt, { header, body: tampered });
    expect(r.status).toBe(400);
    expect(await rowOf(user.id)).toBeNull();
  });

  it("rejects a stale timestamp (replay)", async () => {
    const { app } = makeTestApp();
    const body = JSON.stringify(event("customer.created", {}));
    const header = await signer.webhooks.generateTestHeaderStringAsync({
      payload: body,
      secret: SECRET,
      timestamp: Math.floor(Date.now() / 1000) - 3600,
      cryptoProvider,
    });
    const r = await send(app, null, { header, body });
    expect(r.status).toBe(400);
  });
});

describe("plan sync", () => {
  it("starts a trial, then goes active, past_due, and canceled", async () => {
    const { app, deps } = makeTestApp();
    const { user } = await signedInUser(deps);
    const now = Math.floor(deps.now() / 1000);
    const plan = async () => planOf(await rowOf(user.id), now);

    await send(
      app,
      event(
        "customer.subscription.created",
        subscription({ status: "trialing", userId: user.id, trialEnd: now + 14 * 86_400 }),
      ),
    );
    expect(await plan()).toBe("pro");
    const trial = await rowOf(user.id);
    expect(trial?.status).toBe("trialing");
    expect(trial?.trial_end).toBe(now + 14 * 86_400);
    expect(trial?.price_lookup_key).toBe("conveno_pro_monthly");
    expect(trial?.current_period_end).toBe(1_900_000_000);

    await send(
      app,
      event(
        "customer.subscription.updated",
        subscription({ status: "active", userId: user.id, lookupKey: "conveno_pro_yearly" }),
      ),
    );
    expect(await plan()).toBe("pro");
    expect((await rowOf(user.id))?.price_lookup_key).toBe("conveno_pro_yearly");

    await send(
      app,
      event("customer.subscription.updated", subscription({ status: "past_due", userId: user.id })),
    );
    expect(await plan()).toBe("free");

    await send(
      app,
      event("customer.subscription.updated", subscription({ status: "active", userId: user.id })),
    );
    expect(await plan()).toBe("pro");

    await send(
      app,
      event("customer.subscription.deleted", subscription({ status: "canceled", userId: user.id })),
    );
    expect(await plan()).toBe("free");
    expect((await rowOf(user.id))?.status).toBe("canceled");
  });

  it("falls back to the customer id when metadata is missing", async () => {
    const { app, deps } = makeTestApp();
    const { user } = await signedInUser(deps);
    await testEnv.DB.prepare(
      "INSERT INTO subscription (user_id, stripe_customer_id, updated_at) VALUES (?, 'cus_linked', 0)",
    )
      .bind(user.id)
      .run();
    const sub = subscription({ status: "active", userId: user.id, customer: "cus_linked" });
    sub.metadata = {} as never;
    await send(app, event("customer.subscription.created", sub));
    expect((await rowOf(user.id))?.status).toBe("active");
  });

  it("reads the period end from the subscription on older API versions", async () => {
    const { app, deps } = makeTestApp();
    const { user } = await signedInUser(deps);
    const sub = subscription({ status: "active", userId: user.id });
    (sub as Record<string, unknown>).current_period_end = 1_850_000_000;
    sub.items.data[0] = { price: { lookup_key: "conveno_pro_monthly" } } as never;
    await send(app, event("customer.subscription.created", sub));
    expect((await rowOf(user.id))?.current_period_end).toBe(1_850_000_000);
  });

  it("records a failed payment and clears it on the next paid invoice", async () => {
    const { app, deps } = makeTestApp();
    const { user } = await signedInUser(deps);
    await send(
      app,
      event("customer.subscription.created", subscription({ status: "active", userId: user.id })),
    );
    await send(
      app,
      event("invoice.payment_failed", { id: "in_1", customer: `cus_${user.id}` }, 1_800_100_000),
    );
    expect((await rowOf(user.id))?.payment_failed_at).toBe(1_800_100_000);
    await send(
      app,
      event("invoice.paid", { id: "in_2", customer: `cus_${user.id}` }, 1_800_200_000),
    );
    expect((await rowOf(user.id))?.payment_failed_at).toBeNull();
  });

  it("applies a repeated event once", async () => {
    const { app, deps } = makeTestApp();
    const { user } = await signedInUser(deps);
    const evt = event(
      "customer.subscription.created",
      subscription({ status: "active", userId: user.id }),
    );
    expect((await (await send(app, evt)).json()) as unknown).toEqual({ received: true });
    await send(
      app,
      event("customer.subscription.updated", subscription({ status: "past_due", userId: user.id })),
    );
    // Stripe retries the first event after the second one landed. It must not undo it.
    await send(app, evt);
    expect((await rowOf(user.id))?.status).toBe("past_due");
    const seen = await testEnv.DB.prepare("SELECT COUNT(*) AS n FROM stripe_event WHERE id = ?")
      .bind(evt.id)
      .first<{ n: number }>();
    expect(seen?.n).toBe(1);
  });

  it("ignores an older event that arrives late", async () => {
    const { app, deps } = makeTestApp();
    const { user } = await signedInUser(deps);
    await send(
      app,
      event(
        "customer.subscription.updated",
        subscription({ status: "active", userId: user.id }),
        1_800_000_500,
      ),
    );
    await send(
      app,
      event(
        "customer.subscription.updated",
        subscription({ status: "trialing", userId: user.id }),
        1_800_000_100,
      ),
    );
    expect((await rowOf(user.id))?.status).toBe("active");
  });

  it("does not let a canceled old subscription end the current one", async () => {
    const { app, deps } = makeTestApp();
    const { user } = await signedInUser(deps);
    await send(
      app,
      event(
        "customer.subscription.created",
        subscription({ id: `sub_new_${user.id}`, status: "active", userId: user.id }),
        1_800_000_100,
      ),
    );
    await send(
      app,
      event(
        "customer.subscription.deleted",
        subscription({ id: `sub_old_${user.id}`, status: "canceled", userId: user.id }),
        1_800_000_900,
      ),
    );
    const row = await rowOf(user.id);
    expect(row?.stripe_subscription_id).toBe(`sub_new_${user.id}`);
    expect(row?.status).toBe("active");
  });

  it("ignores a subscription for a user that no longer exists", async () => {
    const { app } = makeTestApp();
    const r = await send(
      app,
      event(
        "customer.subscription.created",
        subscription({ status: "active", userId: "gone-user" }),
      ),
    );
    expect(r.status).toBe(200);
    expect(await rowOf("gone-user")).toBeNull();
  });

  it("links the customer from a completed checkout", async () => {
    const { app, deps } = makeTestApp();
    const { user } = await signedInUser(deps);
    await send(
      app,
      event("checkout.session.completed", {
        id: "cs_1",
        customer: "cus_checkout",
        client_reference_id: user.id,
      }),
    );
    expect((await rowOf(user.id))?.stripe_customer_id).toBe("cus_checkout");
  });
});
