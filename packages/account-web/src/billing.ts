import Stripe from "stripe";
import { enqueue } from "./email.ts";
import type { Env } from "./env.ts";
import { getSubscription, type SubscriptionRow } from "./plan.ts";
import { checkoutRenewalText } from "./terms.ts";

/** Lookup keys made by `pnpm stripe:setup`. They are the only prices this Worker ever uses. */
export const PRICE_LOOKUP_KEYS = {
  monthly: "conveno_pro_monthly",
  yearly: "conveno_pro_yearly",
} as const;
export type Interval = keyof typeof PRICE_LOOKUP_KEYS;

export const TRIAL_DAYS = 14;

/** Metadata on every Stripe object we create, so Conveno's rows are easy to tell apart. */
export const BRAND_METADATA = { app: "conveno" } as const;

/**
 * The Stripe client for Workers: fetch-based HTTP and Web Crypto signatures.
 * https://docs.stripe.com/sdks/server-side?lang=node#stripe-with-cloudflare-workers
 */
export function makeStripe(env: Pick<Env, "STRIPE_SECRET_KEY">): Stripe {
  return new Stripe(env.STRIPE_SECRET_KEY, {
    httpClient: Stripe.createFetchHttpClient(),
    appInfo: { name: "conveno-account" },
    maxNetworkRetries: 2,
  });
}

const PRO_STATUSES = new Set(["active", "trialing"]);

/** Stripe sends an id or an expanded object in the same field. */
const idOf = (v: unknown): string | null => {
  if (typeof v === "string") return v;
  if (v && typeof v === "object" && "id" in v && typeof (v as { id: unknown }).id === "string") {
    return (v as { id: string }).id;
  }
  return null;
};

async function savedCustomer(
  db: D1Database,
  stripe: Stripe,
  user: { id: string; email: string },
  existing: SubscriptionRow | null,
): Promise<string> {
  if (existing?.stripe_customer_id) return existing.stripe_customer_id;
  // The idempotency key makes a double click create one customer, not two.
  const customer = await stripe.customers.create(
    { email: user.email, metadata: { ...BRAND_METADATA, conveno_user_id: user.id } },
    { idempotencyKey: `conveno-customer-${user.id}` },
  );
  await db
    .prepare(
      `INSERT INTO subscription (user_id, stripe_customer_id, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(user_id) DO UPDATE SET stripe_customer_id = excluded.stripe_customer_id`,
    )
    .bind(user.id, customer.id, Math.floor(Date.now() / 1000))
    .run();
  return customer.id;
}

export type CheckoutResult =
  | { kind: "checkout"; url: string }
  | { kind: "already_subscribed" }
  /** The subscription is past due or unpaid: fix the payment there, not with a second one. */
  | { kind: "portal"; url: string | null };

/** A subscription that still exists but is not paid. A new Checkout would start a second one. */
const UNPAID_STATUSES = new Set(["past_due", "unpaid"]);

/**
 * A subscription Checkout Session with a 14-day trial and no card, for a user who never had a
 * subscription. A returning user pays from the start.
 * https://docs.stripe.com/payments/checkout/free-trials#free-trials-without-payment-method
 */
export async function createCheckout(
  db: D1Database,
  stripe: Stripe,
  env: Pick<Env, "BASE_URL" | "STRIPE_TERMS_CONSENT" | "STRIPE_PORTAL_CONFIG_ID">,
  user: { id: string; email: string },
  interval: Interval,
  nowSeconds: number,
): Promise<CheckoutResult> {
  const existing = await getSubscription(db, user.id);
  if (existing?.status && PRO_STATUSES.has(existing.status)) {
    return { kind: "already_subscribed" };
  }
  if (existing?.status && UNPAID_STATUSES.has(existing.status)) {
    return { kind: "portal", url: await createPortal(db, stripe, env, user.id) };
  }
  const prices = await stripe.prices.list({
    lookup_keys: [PRICE_LOOKUP_KEYS[interval]],
    active: true,
    limit: 1,
  });
  const price = prices.data[0];
  if (!price) {
    throw new Error(`No Stripe price has the lookup key ${PRICE_LOOKUP_KEYS[interval]}`);
  }
  const customer = await savedCustomer(db, stripe, user, existing);
  const trial = !existing?.stripe_subscription_id;
  const metadata = { ...BRAND_METADATA, conveno_user_id: user.id };
  const session = await stripe.checkout.sessions.create(
    {
      mode: "subscription",
      customer,
      client_reference_id: user.id,
      line_items: [{ price: price.id, quantity: 1 }],
      metadata,
      subscription_data: {
        description: "Conveno Pro",
        metadata,
        ...(trial
          ? {
              trial_period_days: TRIAL_DAYS,
              // Without a card, a trial that reaches its end is cancelled, not charged.
              trial_settings: { end_behavior: { missing_payment_method: "cancel" } },
            }
          : {}),
      },
      ...(trial ? { payment_method_collection: "if_required" as const } : {}),
      // Needs a Terms of Service URL in the Stripe dashboard (README). "off" skips the checkbox.
      ...(env.STRIPE_TERMS_CONSENT === "off"
        ? {}
        : { consent_collection: { terms_of_service: "required" as const } }),
      custom_text: { submit: { message: checkoutRenewalText(interval, trial) } },
      success_url: `${env.BASE_URL}/account?checkout=done`,
      cancel_url: `${env.BASE_URL}/account`,
    },
    // One Checkout Session per user per minute, so a double click does not make two.
    { idempotencyKey: `conveno-checkout-${user.id}-${interval}-${Math.floor(nowSeconds / 60)}` },
  );
  if (!session.url) throw new Error("Stripe returned a Checkout Session without a URL");
  return { kind: "checkout", url: session.url };
}

/** The Customer Portal, with Conveno's own configuration when one is set. */
export async function createPortal(
  db: D1Database,
  stripe: Stripe,
  env: Pick<Env, "BASE_URL" | "STRIPE_PORTAL_CONFIG_ID">,
  userId: string,
): Promise<string | null> {
  const row = await getSubscription(db, userId);
  if (!row?.stripe_customer_id) return null;
  const session = await stripe.billingPortal.sessions.create({
    customer: row.stripe_customer_id,
    return_url: `${env.BASE_URL}/account`,
    ...(env.STRIPE_PORTAL_CONFIG_ID ? { configuration: env.STRIPE_PORTAL_CONFIG_ID } : {}),
  });
  return session.url;
}

/**
 * Remove the user's Stripe customer, which also ends any subscription at once. Only the customer
 * id saved in our own table is touched. Safe to repeat: a customer already gone counts as done.
 */
export async function cancelBilling(db: D1Database, stripe: Stripe, userId: string): Promise<void> {
  const row = await getSubscription(db, userId);
  if (row?.stripe_customer_id) {
    try {
      await stripe.customers.del(row.stripe_customer_id);
    } catch (e) {
      // Already gone is fine. Anything else stops the deletion so the user can try again.
      if ((e as { code?: string }).code !== "resource_missing") throw e;
    }
  }
}

/** Our own rows of a user that is being deleted. Safe to repeat. */
export async function deleteBillingRows(db: D1Database, userId: string): Promise<void> {
  await db.batch([
    db.prepare("DELETE FROM subscription WHERE user_id = ?").bind(userId),
    db.prepare("DELETE FROM device WHERE user_id = ?").bind(userId),
    db.prepare('DELETE FROM "deviceCode" WHERE "userId" = ?').bind(userId),
    db.prepare("DELETE FROM device_session WHERE user_id = ?").bind(userId),
    db.prepare("DELETE FROM revoked_device WHERE user_id = ?").bind(userId),
    db.prepare("DELETE FROM relay_reset WHERE user_id = ?").bind(userId),
  ]);
}

// --- Webhooks -------------------------------------------------------------------------------

export class WebhookError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

/**
 * Verify the signature of a webhook and parse it. The signature covers the exact bytes, so the
 * body is read as text and never re-serialised.
 * https://docs.stripe.com/webhooks#verify-official-libraries
 */
export async function verifyWebhook(
  stripe: Stripe,
  secret: string,
  body: string,
  signature: string | null,
): Promise<Stripe.Event> {
  if (!signature) throw new WebhookError("Missing Stripe-Signature header", 400);
  try {
    return await stripe.webhooks.constructEventAsync(
      body,
      signature,
      secret,
      undefined,
      Stripe.createSubtleCryptoProvider(),
    );
  } catch {
    throw new WebhookError("Invalid Stripe signature", 400);
  }
}

async function userForCustomer(db: D1Database, customerId: string | null): Promise<string | null> {
  if (!customerId) return null;
  const row = await db
    .prepare("SELECT user_id FROM subscription WHERE stripe_customer_id = ?")
    .bind(customerId)
    .first<{ user_id: string }>();
  return row?.user_id ?? null;
}

async function userExists(db: D1Database, userId: string): Promise<boolean> {
  return (await db.prepare('SELECT 1 AS x FROM "user" WHERE id = ?').bind(userId).first()) !== null;
}

type Loose = Record<string, unknown>;

/** The period end moved from the subscription to its items in API 2025-03-31. Read both. */
function periodEnd(sub: Stripe.Subscription): number | null {
  const top = (sub as unknown as Loose).current_period_end;
  if (typeof top === "number") return top;
  const item = sub.items?.data?.[0] as unknown as Loose | undefined;
  return typeof item?.current_period_end === "number" ? item.current_period_end : null;
}

/** Returns the user the event belongs to, or null when it was ignored. */
async function applySubscription(
  db: D1Database,
  event: Stripe.Event,
  sub: Stripe.Subscription,
): Promise<string | null> {
  const customerId = idOf(sub.customer);
  const userId = sub.metadata?.conveno_user_id || (await userForCustomer(db, customerId));
  if (!userId || !(await userExists(db, userId))) return null;

  const current = await getSubscription(db, userId);
  // An event about an older subscription must not undo the one the user has now.
  if (
    current?.stripe_subscription_id &&
    current.stripe_subscription_id !== sub.id &&
    current.status &&
    PRO_STATUSES.has(current.status) &&
    !PRO_STATUSES.has(sub.status)
  ) {
    return null;
  }
  const lookupKey = sub.items?.data?.[0]?.price?.lookup_key ?? null;
  await db
    .prepare(
      `INSERT INTO subscription
         (user_id, stripe_customer_id, stripe_subscription_id, status, price_lookup_key, trial_end,
          current_period_end, cancel_at_period_end, last_event_created, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(user_id) DO UPDATE SET
         stripe_customer_id = excluded.stripe_customer_id,
         stripe_subscription_id = excluded.stripe_subscription_id,
         status = excluded.status,
         price_lookup_key = excluded.price_lookup_key,
         trial_end = excluded.trial_end,
         current_period_end = excluded.current_period_end,
         cancel_at_period_end = excluded.cancel_at_period_end,
         last_event_created = excluded.last_event_created,
         updated_at = excluded.updated_at
       WHERE subscription.last_event_created <= excluded.last_event_created`,
    )
    .bind(
      userId,
      customerId,
      sub.id,
      sub.status,
      lookupKey,
      sub.trial_end ?? null,
      periodEnd(sub),
      sub.cancel_at_period_end ? 1 : 0,
      event.created,
      event.created,
    )
    .run();
  return userId;
}

/**
 * Queue the contract confirmation when a trial or paid subscription starts: on
 * customer.subscription.created, or, for a paid Checkout that begins `incomplete`, on the update
 * that makes it active. The key is the subscription id, so a replayed event queues nothing new.
 */
async function queueContractEmail(
  db: D1Database,
  event: Stripe.Event,
  sub: Stripe.Subscription,
  userId: string,
  nowSeconds: number,
): Promise<void> {
  const started =
    event.type === "customer.subscription.created" ||
    (event.type === "customer.subscription.updated" &&
      (event.data.previous_attributes as Loose | undefined)?.status === "incomplete");
  if (!started || !PRO_STATUSES.has(sub.status)) return;
  const lookupKey = sub.items?.data?.[0]?.price?.lookup_key;
  const interval: Interval | null =
    lookupKey === PRICE_LOOKUP_KEYS.yearly
      ? "yearly"
      : lookupKey === PRICE_LOOKUP_KEYS.monthly
        ? "monthly"
        : null;
  if (!interval) return;
  const trialing = sub.status === "trialing" && typeof sub.trial_end === "number";
  await enqueue(
    db,
    userId,
    "contract",
    { interval, trialEnd: trialing ? (sub.trial_end as number) : null },
    `conveno-contract-${sub.id}`,
    nowSeconds,
  );
}

/**
 * invoice.upcoming: queue the yearly renewal reminder. Stripe sends it as many days before the
 * renewal as the dashboard says (README: 30). Monthly plans, trials, cancelled-at-period-end
 * subscriptions and people we do not know get nothing.
 */
async function queueRenewalEmail(
  db: D1Database,
  invoice: Stripe.Invoice,
  nowSeconds: number,
): Promise<void> {
  const userId = await userForCustomer(db, idOf(invoice.customer));
  if (!userId) return;
  const row = await getSubscription(db, userId);
  if (
    row?.price_lookup_key !== PRICE_LOOKUP_KEYS.yearly ||
    row.status !== "active" ||
    row.cancel_at_period_end === 1
  ) {
    return;
  }
  const renewsOn = invoice.next_payment_attempt ?? row.current_period_end;
  if (!renewsOn) return;
  const date = new Date(renewsOn * 1000).toISOString().slice(0, 10);
  await enqueue(
    db,
    userId,
    "renewal",
    {
      renewsOn,
      amount: typeof invoice.amount_due === "number" ? invoice.amount_due : null,
      currency: invoice.currency ?? null,
    },
    `conveno-renewal-${userId}-${date}`,
    nowSeconds,
  );
}

async function applyInvoice(
  db: D1Database,
  event: Stripe.Event,
  invoice: Stripe.Invoice,
  failed: boolean,
): Promise<void> {
  const userId = await userForCustomer(db, idOf(invoice.customer));
  if (!userId) return;
  await db
    .prepare(
      `UPDATE subscription SET payment_failed_at = ?, updated_at = ?
       WHERE user_id = ? AND last_event_created <= ?`,
    )
    .bind(failed ? event.created : null, event.created, userId, event.created)
    .run();
}

const SUBSCRIPTION_EVENTS = new Set([
  "customer.subscription.created",
  "customer.subscription.updated",
  "customer.subscription.deleted",
  "customer.subscription.paused",
  "customer.subscription.resumed",
  "customer.subscription.trial_will_end",
  "customer.subscription.pending_update_applied",
  "customer.subscription.pending_update_expired",
]);

/** The events the webhook endpoint must be subscribed to. The README lists them for the owner. */
export const WEBHOOK_EVENTS = [
  "checkout.session.completed",
  ...SUBSCRIPTION_EVENTS,
  "invoice.payment_failed",
  "invoice.paid",
  "invoice.upcoming",
] as const;

/** Apply one verified event to D1. Returns false when the event was already handled. */
export async function handleStripeEvent(
  db: D1Database,
  event: Stripe.Event,
  nowSeconds: number = Math.floor(Date.now() / 1000),
): Promise<boolean> {
  const seen = await db
    .prepare("SELECT 1 AS x FROM stripe_event WHERE id = ?")
    .bind(event.id)
    .first();
  if (seen) return false;

  if (SUBSCRIPTION_EVENTS.has(event.type)) {
    const sub = event.data.object as Stripe.Subscription;
    const userId = await applySubscription(db, event, sub);
    if (userId) await queueContractEmail(db, event, sub, userId, nowSeconds);
  } else if (event.type === "invoice.upcoming") {
    await queueRenewalEmail(db, event.data.object as Stripe.Invoice, nowSeconds);
  } else if (event.type === "invoice.payment_failed" || event.type === "invoice.paid") {
    await applyInvoice(
      db,
      event,
      event.data.object as Stripe.Invoice,
      event.type.endsWith("failed"),
    );
  } else if (event.type === "checkout.session.completed") {
    // Link the customer to the user. The subscription itself arrives as its own event.
    const session = event.data.object as Stripe.Checkout.Session;
    const customerId = idOf(session.customer);
    const userId = session.client_reference_id;
    if (customerId && userId && (await userExists(db, userId))) {
      await db
        .prepare(
          `INSERT INTO subscription (user_id, stripe_customer_id, updated_at) VALUES (?, ?, ?)
           ON CONFLICT(user_id) DO UPDATE SET stripe_customer_id = excluded.stripe_customer_id`,
        )
        .bind(userId, customerId, event.created)
        .run();
    }
  }

  await db
    .prepare("INSERT OR IGNORE INTO stripe_event (id, type, received_at) VALUES (?, ?, ?)")
    .bind(event.id, event.type, Math.floor(Date.now() / 1000))
    .run();
  return true;
}
