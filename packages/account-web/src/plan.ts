export type Plan = "free" | "pro";

/** The Stripe statuses that count as Pro. Everything else, such as past_due, is free. */
const PRO_STATUSES = new Set(["active", "trialing"]);

export interface SubscriptionRow {
  user_id: string;
  stripe_customer_id: string | null;
  stripe_subscription_id: string | null;
  status: string | null;
  price_lookup_key: string | null;
  trial_end: number | null;
  current_period_end: number | null;
  cancel_at_period_end: number;
  payment_failed_at: number | null;
  last_event_created: number;
  updated_at: number;
}

/**
 * Pro means an active or trialing subscription. A trial whose end time has passed is free even
 * if the webhook that ends it has not arrived yet, so a late event never extends the trial.
 */
export function planOf(row: SubscriptionRow | null | undefined, nowSeconds: number): Plan {
  if (!row?.status || !PRO_STATUSES.has(row.status)) return "free";
  if (row.status === "trialing" && row.trial_end !== null && row.trial_end <= nowSeconds) {
    return "free";
  }
  return "pro";
}

export async function getSubscription(
  db: D1Database,
  userId: string,
): Promise<SubscriptionRow | null> {
  return db
    .prepare("SELECT * FROM subscription WHERE user_id = ?")
    .bind(userId)
    .first<SubscriptionRow>();
}

export async function planForUser(
  db: D1Database,
  userId: string,
  nowSeconds: number,
): Promise<Plan> {
  return planOf(await getSubscription(db, userId), nowSeconds);
}

/** Whole days left in a trial, rounded up, or null when the user is not trialing. */
export function trialDaysLeft(row: SubscriptionRow | null, nowSeconds: number): number | null {
  if (row?.status !== "trialing" || row.trial_end === null) return null;
  const left = row.trial_end - nowSeconds;
  return left > 0 ? Math.ceil(left / 86_400) : 0;
}
