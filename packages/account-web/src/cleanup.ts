const DAY_MS = 86_400_000;

/**
 * How long each kind of row is kept. The privacy page quotes these numbers; change both together.
 */
export const RETENTION = {
  /** A session row stays this long after it expired. Better Auth only removes one when it is used. */
  sessionAfterExpiryMs: 7 * DAY_MS,
  /** Processed Stripe webhook ids. Stripe stops retrying an event after 3 days. */
  stripeEventMs: 90 * DAY_MS,
  /** Rate-limit counters. Better Auth's longest window is a minute. */
  rateLimitMs: 1 * DAY_MS,
  /** Sent and failed outbox rows. Pending rows stay until they are sent or fail. */
  emailOutboxMs: 90 * DAY_MS,
  /** Per-day send counters. Only today's is used. */
  emailDailyMs: 7 * DAY_MS,
  // A relay device binding (`device_session`) goes with its session, under the session rule above.
  // A revoked device id (`revoked_device`) is kept while the account exists, so that id can never
  // sign in again; deleting the account deletes it.
} as const;

export interface CleanupResult {
  sessions: number;
  stripeEvents: number;
  verifications: number;
  deviceCodes: number;
  rateLimits: number;
  emails: number;
  deviceSessions: number;
}

/**
 * Delete old rows. Better Auth stores dates as ISO strings, which sort the same as the dates;
 * `stripe_event.received_at` is in seconds and `rateLimit.lastRequest` in milliseconds.
 */
export async function runCleanup(db: D1Database, nowMs: number): Promise<CleanupResult> {
  const iso = (ms: number) => new Date(ms).toISOString();
  const run = async (sql: string, bound: string | number) =>
    (await db.prepare(sql).bind(bound).run()).meta.changes;
  return {
    sessions: await run(
      `DELETE FROM "session" WHERE "expiresAt" < ?`,
      iso(nowMs - RETENTION.sessionAfterExpiryMs),
    ),
    stripeEvents: await run(
      "DELETE FROM stripe_event WHERE received_at < ?",
      Math.floor((nowMs - RETENTION.stripeEventMs) / 1000),
    ),
    verifications: await run(`DELETE FROM "verification" WHERE "expiresAt" < ?`, iso(nowMs)),
    deviceCodes: await run(`DELETE FROM "deviceCode" WHERE "expiresAt" < ?`, iso(nowMs)),
    rateLimits: await run(
      `DELETE FROM "rateLimit" WHERE "lastRequest" < ?`,
      nowMs - RETENTION.rateLimitMs,
    ),
    emails:
      (await run(
        "DELETE FROM email_outbox WHERE status != 'pending' AND created_at < ?",
        Math.floor((nowMs - RETENTION.emailOutboxMs) / 1000),
      )) +
      (await run(
        "DELETE FROM email_daily WHERE day < ?",
        iso(nowMs - RETENTION.emailDailyMs).slice(0, 10),
      )),
    // The foreign key removes a binding with its session; this also catches any left behind.
    deviceSessions: await run(
      `DELETE FROM device_session WHERE created_at <= ? AND session_id NOT IN (SELECT id FROM "session")`,
      Math.floor(nowMs / 1000),
    ),
  };
}
