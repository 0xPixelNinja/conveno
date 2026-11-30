import type { Interval } from "./billing.ts";
import type { Env } from "./env.ts";
import { PLAN_TEXT, PRIVACY_URL, TERMS_URL, TERMS_VERSION } from "./terms.ts";

/*
 * Transactional email through Resend's REST API (https://resend.com/docs/api-reference/emails/send-email).
 *
 * Everything is queued in the `email_outbox` table first and sent from there, so a failed send is
 * retried by the cron and a Stripe webhook never waits on Resend for long. The outbox holds a
 * user id, never an address. Failures are logged as a kind and a status code, never an address.
 *
 * No tracking: Resend has no per-request switch for open or click tracking. It is a per-domain
 * setting, off by default; the README says to leave it off. The emails carry no images and every
 * link is the plain URL.
 */

export const RESEND_URL = "https://api.resend.com/emails";
export const SUPPORT_EMAIL = "support@conveno.dev";

/**
 * Emails sent per UTC day. Resend's free plan allows 100; the rest is left for a manual send.
 * The count lives in D1 (`email_daily`), so the webhook path and every cron run share it.
 */
export const DAILY_CAP = 90;
/** Resend allows 2 requests a second by default. */
export const SEND_GAP_MS = 600;
/** After this many failed tries a row is marked failed and left alone. */
export const MAX_ATTEMPTS = 8;
const HOUR_S = 3600;
const DAY_S = 86_400;

/** Warn at 23 months without a sign-in, delete after 24 and at least 30 days after the warning. */
export const INACTIVE = {
  warnAfterMonths: 23,
  deleteAfterMonths: 24,
  graceDays: 30,
  /**
   * The Free plan allows 50 subrequests per invocation, D1 calls included. One deletion is about
   * 8 of them (Stripe, the billing batch, Better Auth's deleteUser), so a run deletes few.
   */
  maxDeletionsPerRun: 2,
} as const;

/** A change notice must go out at least this long before its effective date. */
export const CHANGE_NOTICE_MIN_DAYS = 30;

export type EmailKind = "contract" | "renewal" | "inactive_warning" | "change_notice";

/** Sent first: what a customer is waiting for, then the warning, then bulk notices. */
const KIND_ORDER: Record<EmailKind, number> = {
  contract: 0,
  renewal: 0,
  inactive_warning: 1,
  change_notice: 2,
};
/** The kinds the Stripe webhook may send at once. */
export const TRANSACTIONAL_KINDS: EmailKind[] = ["contract", "renewal"];

export interface ContractPayload {
  interval: Interval;
  /** Unix seconds, or null when the subscription started without a trial. */
  trialEnd: number | null;
}
export interface RenewalPayload {
  /** Unix seconds of the coming charge. */
  renewsOn: number;
  /** In the currency's smallest unit, from Stripe's upcoming invoice. */
  amount: number | null;
  currency: string | null;
}
export interface InactivePayload {
  /** Unix seconds. */
  lastSignIn: number;
}
export type ChangeTopic = "price" | "terms" | "price and terms";
export interface ChangePayload {
  topic: ChangeTopic;
  /** What changes, in plain text. */
  summary: string;
  /** YYYY-MM-DD */
  effective: string;
}
export type Payload = ContractPayload | RenewalPayload | InactivePayload | ChangePayload;

// --- Transport ------------------------------------------------------------------------------

export interface OutgoingEmail {
  from: string;
  to: string;
  subject: string;
  text: string;
  html: string;
  idempotencyKey: string;
}

export type SendResult =
  | { ok: true }
  | {
      ok: false;
      /** HTTP status, or 0 when the request did not complete. */
      status: number;
      /** Worth trying again later. */
      retry: boolean;
      /** Resend is refusing for now (rate or daily quota): stop sending in this run. */
      stop: boolean;
      /** Resend's error name, such as `validation_error`. Never contains an address. */
      code?: string;
    };

export interface EmailTransport {
  /** False for the no-op transport: the outbox is left untouched. */
  readonly live: boolean;
  send(email: OutgoingEmail): Promise<SendResult>;
}

/** Used in tests and when RESEND_API_KEY or RESEND_FROM is unset. Sends nothing. */
export const noopTransport: EmailTransport = {
  live: false,
  async send() {
    return { ok: true };
  },
};

export function resendTransport(apiKey: string, fetchFn: typeof fetch = fetch): EmailTransport {
  return {
    live: true,
    async send(email) {
      let res: Response;
      try {
        res = await fetchFn(RESEND_URL, {
          method: "POST",
          headers: {
            authorization: `Bearer ${apiKey}`,
            "content-type": "application/json",
            // Resend keeps a key for 24 hours and answers a repeat with the first result, so a
            // retry after a timeout does not send twice. https://resend.com/docs/dashboard/emails/idempotency-keys
            "idempotency-key": email.idempotencyKey,
            "user-agent": "conveno-account",
          },
          // There is no tracking field to turn off: open and click tracking are per-domain
          // settings in Resend and are off unless enabled there.
          body: JSON.stringify({
            from: email.from,
            to: [email.to],
            reply_to: SUPPORT_EMAIL,
            subject: email.subject,
            text: email.text,
            html: email.html,
          }),
          signal: AbortSignal.timeout(10_000),
        });
      } catch {
        return { ok: false, status: 0, retry: true, stop: false };
      }
      if (res.ok) return { ok: true };
      let code: string | undefined;
      try {
        const body = (await res.json()) as { name?: unknown };
        if (typeof body.name === "string" && /^[a-z_]{1,64}$/.test(body.name)) code = body.name;
      } catch {
        // No JSON body. The status is enough.
      }
      const limited = res.status === 429;
      return {
        ok: false,
        status: res.status,
        retry: limited || res.status >= 500 || res.status === 409,
        stop: limited,
        ...(code ? { code } : {}),
      };
    },
  };
}

/** The live transport when both secrets are set, otherwise the no-op one. */
export function makeTransport(
  env: Pick<Env, "RESEND_API_KEY" | "RESEND_FROM">,
  fetchFn?: typeof fetch,
): EmailTransport {
  if (!env.RESEND_API_KEY || !env.RESEND_FROM) return noopTransport;
  return resendTransport(env.RESEND_API_KEY, fetchFn);
}

// --- Templates ------------------------------------------------------------------------------

export interface Rendered {
  subject: string;
  text: string;
}

const isoDate = (seconds: number): string => new Date(seconds * 1000).toISOString().slice(0, 10);

function money(amount: number | null, currency: string | null, fallback: string): string {
  if (amount === null || !currency) return fallback;
  try {
    return new Intl.NumberFormat("en-US", { style: "currency", currency: currency.toUpperCase() })
      .format(amount / 100)
      .replace(".00", "");
  } catch {
    return fallback;
  }
}

const LEGAL_LINKS = (): string =>
  `Terms: ${TERMS_URL} (version of ${TERMS_VERSION})\nPrivacy policy: ${PRIVACY_URL}`;

const FOOTER = `Questions: reply to this email or write to ${SUPPORT_EMAIL}.`;

/**
 * Contract confirmation on a durable medium (EU Consumer Rights Directive art. 8(7), UK CCR
 * reg. 16): the plan, the price, the trial, how to cancel and the right to withdraw.
 */
function contractEmail(p: ContractPayload, baseUrl: string): Rendered {
  const { price, period } = PLAN_TEXT[p.interval];
  const account = `${baseUrl}/account`;
  const trial = p.trialEnd !== null;
  const lines = [
    "This confirms your Conveno Pro subscription. Keep it for your records.",
    [
      "Your plan",
      `- Plan: Conveno Pro, ${p.interval}`,
      `- Price: ${price} a ${period}, renewing automatically every ${period} until you cancel`,
      trial
        ? `- Free trial: 14 days, ending on ${isoDate(p.trialEnd as number)}. If you add a card, it is charged ${price} when the trial ends. Without a card the trial ends and you are not charged.`
        : `- Payment: ${price} was charged when you subscribed.`,
    ].join("\n"),
    `How to cancel\nSign in at ${account} and choose "Manage billing". You can cancel there at any time. You keep Pro until the end of the period you paid for.`,
    [
      "Your right to withdraw",
      `If you are a consumer in the EU, the EEA or the UK, you can withdraw from this contract within 14 days of making it, without giving a reason. The contract is made when your trial or subscription starts. The trial is free, so withdrawing during it costs nothing.`,
      `Whoever you are, email ${SUPPORT_EMAIL} within 14 days of your first payment and we refund it in full. To withdraw, send a clear statement, for example: "I withdraw from my contract for Conveno Pro." The model withdrawal form is in the terms.`,
    ].join("\n"),
    LEGAL_LINKS(),
    FOOTER,
  ];
  return {
    subject: trial ? "Your Conveno Pro trial has started" : "Your Conveno Pro subscription",
    text: lines.join("\n\n"),
  };
}

/** The yearly renewal reminder (California Business and Professions Code 17602). */
function renewalEmail(p: RenewalPayload, baseUrl: string): Rendered {
  const price = money(p.amount, p.currency, PLAN_TEXT.yearly.price);
  const date = isoDate(p.renewsOn);
  return {
    subject: `Your Conveno Pro yearly plan renews on ${date}`,
    text: [
      `Your Conveno Pro yearly plan renews automatically on ${date}, and we will charge ${price}.`,
      `To stop it, sign in at ${baseUrl}/account and choose "Manage billing" before that date. You keep Pro until the end of the period you paid for.`,
      `If a renewal charge was not what you meant, email ${SUPPORT_EMAIL} within 14 days after it and we refund it in full.`,
      LEGAL_LINKS(),
      FOOTER,
    ].join("\n\n"),
  };
}

function inactiveEmail(p: InactivePayload, baseUrl: string): Rendered {
  return {
    subject: "Your Conveno account will be deleted if you do not sign in",
    text: [
      `You last signed in to your Conveno account on ${isoDate(p.lastSignIn)}. We delete accounts with no sign-in for 24 months, and yours is close.`,
      `To keep it, sign in once at ${baseUrl}/account within 30 days of this email. If you do not, we delete the account and everything stored with it: your profile, passkeys, devices and billing records, and any Stripe subscription is cancelled.`,
      `If you do not want the account, you do not need to do anything.`,
      `Privacy policy: ${PRIVACY_URL}`,
      FOOTER,
    ].join("\n\n"),
  };
}

function changeEmail(p: ChangePayload, baseUrl: string): Rendered {
  return {
    subject: `Conveno: change to ${p.topic} from ${p.effective}`,
    text: [
      `We are changing our ${p.topic}. The change takes effect on ${p.effective}.`,
      p.summary,
      `If you have Conveno Pro, the change applies from your next renewal after ${p.effective}. If you do not agree, you can cancel before then at ${baseUrl}/account ("Manage billing") and, for a period you already paid, ask us for a refund of the unused part.`,
      LEGAL_LINKS(),
      FOOTER,
    ].join("\n\n"),
  };
}

/** Null when the row must not be sent, for example a change notice that is too close to its date. */
export function render(
  kind: EmailKind,
  payload: Payload,
  baseUrl: string,
  nowMs: number,
): Rendered | null {
  switch (kind) {
    case "contract":
      return contractEmail(payload as ContractPayload, baseUrl);
    case "renewal":
      return renewalEmail(payload as RenewalPayload, baseUrl);
    case "inactive_warning":
      return inactiveEmail(payload as InactivePayload, baseUrl);
    case "change_notice": {
      const p = payload as ChangePayload;
      const effectiveMs = Date.parse(`${p.effective}T00:00:00Z`);
      if (!(effectiveMs - nowMs >= CHANGE_NOTICE_MIN_DAYS * DAY_S * 1000)) return null;
      return changeEmail(p, baseUrl);
    }
  }
}

const escapeHtml = (s: string): string =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

const linkify = (escaped: string): string =>
  escaped.replace(/https:\/\/[^\s<)]+[^\s<).,"]/g, (u) => `<a href="${u}">${u}</a>`);

/**
 * The same text as simple HTML: one paragraph per blank-line block, "- " lines as a list, plain
 * links. No images, no tracking pixel, no styling that needs a client to support it.
 */
export function toHtml(text: string): string {
  const blocks = text.split("\n\n").map((block) => {
    const lines = block.split("\n");
    const out: string[] = [];
    let items: string[] = [];
    const flush = () => {
      if (items.length) out.push(`<ul>${items.map((i) => `<li>${i}</li>`).join("")}</ul>`);
      items = [];
    };
    const para: string[] = [];
    for (const line of lines) {
      const html = linkify(escapeHtml(line));
      if (line.startsWith("- ")) {
        items.push(linkify(escapeHtml(line.slice(2))));
      } else {
        flush();
        para.push(html);
      }
    }
    // A block is either a heading line plus a list, or plain lines.
    const head = para.length ? `<p>${para.join("<br>")}</p>` : "";
    flush();
    return head + out.join("");
  });
  return `<!doctype html><html><body style="font-family:sans-serif;line-height:1.5;max-width:40rem">${blocks.join("")}</body></html>`;
}

// --- Outbox ---------------------------------------------------------------------------------

export function enqueueStatement(
  db: D1Database,
  userId: string,
  kind: EmailKind,
  payload: Payload,
  idempotencyKey: string,
  nowSeconds: number,
): D1PreparedStatement {
  return db
    .prepare(
      `INSERT OR IGNORE INTO email_outbox
         (user_id, kind, payload, idempotency_key, next_attempt_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    )
    .bind(userId, kind, JSON.stringify(payload), idempotencyKey, nowSeconds, nowSeconds);
}

/** Queue one email. The same key again is ignored, so a replayed event queues nothing new. */
export async function enqueue(
  db: D1Database,
  userId: string,
  kind: EmailKind,
  payload: Payload,
  idempotencyKey: string,
  nowSeconds: number,
): Promise<void> {
  await enqueueStatement(db, userId, kind, payload, idempotencyKey, nowSeconds).run();
}

interface DueRow {
  id: number;
  user_id: string;
  kind: EmailKind;
  payload: string;
  idempotency_key: string;
  attempts: number;
  email: string | null;
}

export interface DrainOptions {
  nowMs: number;
  /** Most emails this run sends. Keeps a run under the subrequest limit of the Free plan. */
  maxSends: number;
  /** Only these kinds. Default: all. */
  kinds?: EmailKind[];
  /** Waits between sends (Resend's 2 requests a second). Tests pass a no-op. */
  sleep?: (ms: number) => Promise<void>;
}

export interface DrainResult {
  sent: number;
  retry: number;
  failed: number;
  /** The transport is the no-op one, or there was no room under the daily cap. */
  idle: boolean;
}

const utcDay = (ms: number): string => new Date(ms).toISOString().slice(0, 10);
const realSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Wait before try number `attempts + 1`: 1 hour, doubling, at most a day. */
const backoffSeconds = (attempts: number): number => Math.min(DAY_S, HOUR_S * 2 ** (attempts - 1));

/**
 * Send what is due, within the daily cap, one at a time at most 2 a second. A row that fails is
 * retried by a later run with the same Idempotency-Key. Results are written in one D1 batch at the
 * end (each D1 call counts toward the Worker's subrequest limit), also when a send throws.
 */
export async function drainOutbox(
  env: Pick<Env, "DB" | "BASE_URL" | "RESEND_FROM">,
  transport: EmailTransport,
  opts: DrainOptions,
): Promise<DrainResult> {
  const result: DrainResult = { sent: 0, retry: 0, failed: 0, idle: true };
  if (!transport.live || !env.RESEND_FROM) return result;
  const { DB: db } = env;
  const nowS = Math.floor(opts.nowMs / 1000);
  const day = utcDay(opts.nowMs);
  const used =
    (
      await db
        .prepare("SELECT sent FROM email_daily WHERE day = ?")
        .bind(day)
        .first<{ sent: number }>()
    )?.sent ?? 0;
  const room = Math.min(opts.maxSends, DAILY_CAP - used);
  if (room <= 0) return result;

  const kinds = opts.kinds ?? (Object.keys(KIND_ORDER) as EmailKind[]);
  const due = await db
    .prepare(
      `SELECT o.id, o.user_id, o.kind, o.payload, o.idempotency_key, o.attempts, u.email
       FROM email_outbox o LEFT JOIN "user" u ON u.id = o.user_id
       WHERE o.status = 'pending' AND o.next_attempt_at <= ?
         AND o.kind IN (${kinds.map(() => "?").join(",")})
       ORDER BY CASE o.kind WHEN 'contract' THEN 0 WHEN 'renewal' THEN 0
                            WHEN 'inactive_warning' THEN 1 ELSE 2 END, o.id
       LIMIT ?`,
    )
    .bind(nowS, ...kinds, room)
    .all<DueRow>();
  result.idle = false;

  const sleep = opts.sleep ?? realSleep;
  const writes: D1PreparedStatement[] = [];
  const finish = (id: number, status: "sent" | "failed") =>
    writes.push(
      db
        .prepare(
          "UPDATE email_outbox SET status = ?, attempts = attempts + 1, sent_at = ? WHERE id = ?",
        )
        .bind(status, status === "sent" ? nowS : null, id),
    );
  let accepted = 0;
  try {
    let first = true;
    for (const row of due.results) {
      let rendered: Rendered | null = null;
      try {
        rendered = row.email
          ? render(row.kind, JSON.parse(row.payload) as Payload, env.BASE_URL, opts.nowMs)
          : null;
      } catch {
        rendered = null;
      }
      if (!rendered || !row.email) {
        // No address, bad payload, or a change notice now too close to its date.
        console.error(`email ${row.kind} dropped`);
        finish(row.id, "failed");
        result.failed += 1;
        continue;
      }
      if (!first) await sleep(SEND_GAP_MS);
      first = false;
      const sent = await transport.send({
        from: env.RESEND_FROM,
        to: row.email,
        subject: rendered.subject,
        text: rendered.text,
        html: toHtml(rendered.text),
        idempotencyKey: row.idempotency_key,
      });
      if (sent.ok) {
        finish(row.id, "sent");
        accepted += 1;
        result.sent += 1;
        if (row.kind === "inactive_warning") {
          writes.push(
            db
              .prepare("UPDATE account_activity SET inactive_warned_at = ? WHERE user_id = ?")
              .bind(nowS, row.user_id),
          );
        }
        continue;
      }
      console.error(
        `email ${row.kind} failed status=${sent.status}${sent.code ? ` code=${sent.code}` : ""}`,
      );
      const attempts = row.attempts + 1;
      if (sent.retry && attempts < MAX_ATTEMPTS) {
        writes.push(
          db
            .prepare("UPDATE email_outbox SET attempts = ?, next_attempt_at = ? WHERE id = ?")
            .bind(attempts, nowS + backoffSeconds(attempts), row.id),
        );
        result.retry += 1;
      } else {
        finish(row.id, "failed");
        result.failed += 1;
      }
      if (sent.stop) break;
    }
  } finally {
    if (accepted > 0) {
      writes.push(
        db
          .prepare(
            `INSERT INTO email_daily (day, sent) VALUES (?, ?)
             ON CONFLICT(day) DO UPDATE SET sent = sent + excluded.sent`,
          )
          .bind(day, accepted),
      );
    }
    if (writes.length) await db.batch(writes);
  }
  return result;
}

// --- Inactive accounts ----------------------------------------------------------------------

/** Record a sign-in or use of a session. Clears a pending inactivity warning. */
export async function touchActivity(
  db: D1Database,
  userId: string,
  nowSeconds: number,
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO account_activity (user_id, last_sign_in_at) VALUES (?, ?)
       ON CONFLICT(user_id) DO UPDATE SET last_sign_in_at = excluded.last_sign_in_at,
                                          inactive_warned_at = NULL`,
    )
    .bind(userId, nowSeconds)
    .run();
}

/** `nowMs` minus whole calendar months, in Unix seconds. */
export function monthsAgo(nowMs: number, months: number): number {
  const d = new Date(nowMs);
  d.setUTCMonth(d.getUTCMonth() - months);
  return Math.floor(d.getTime() / 1000);
}

export interface InactiveResult {
  warningsQueued: number;
  deleted: number;
  failed: number;
}

/**
 * A subscriber with an active or trialing subscription is never warned or deleted: the privacy
 * policy says "no active subscription".
 */
const NO_ACTIVE_SUB = `COALESCE((SELECT s.status FROM subscription s WHERE s.user_id = a.user_id), '') NOT IN ('active', 'trialing')`;

/**
 * Queue the 23-month warning, then delete accounts that were warned at least 30 days ago, have
 * 24 months without a sign-in and have not signed in since the warning (a sign-in clears the
 * warning in `touchActivity`). `deleteAccount` is the same code as the account page's Delete:
 * it cancels Stripe, removes billing rows and deletes the user.
 */
export async function runInactiveAccounts(
  db: D1Database,
  deleteAccount: (userId: string) => Promise<void>,
  nowMs: number,
): Promise<InactiveResult> {
  const nowS = Math.floor(nowMs / 1000);
  const queued = await db
    .prepare(
      `INSERT OR IGNORE INTO email_outbox
         (user_id, kind, payload, idempotency_key, next_attempt_at, created_at)
       SELECT a.user_id, 'inactive_warning', json_object('lastSignIn', a.last_sign_in_at),
              'conveno-inactive-' || a.user_id || '-' || a.last_sign_in_at, ?1, ?1
       FROM account_activity a
       WHERE a.last_sign_in_at < ?2 AND a.inactive_warned_at IS NULL AND ${NO_ACTIVE_SUB}`,
    )
    .bind(nowS, monthsAgo(nowMs, INACTIVE.warnAfterMonths))
    .run();

  const candidates = await db
    .prepare(
      `SELECT a.user_id FROM account_activity a
       WHERE a.last_sign_in_at < ?1 AND a.inactive_warned_at IS NOT NULL
         AND a.inactive_warned_at > a.last_sign_in_at AND a.inactive_warned_at <= ?2
         AND ${NO_ACTIVE_SUB}
       ORDER BY a.last_sign_in_at LIMIT ?3`,
    )
    .bind(
      monthsAgo(nowMs, INACTIVE.deleteAfterMonths),
      nowS - INACTIVE.graceDays * DAY_S,
      INACTIVE.maxDeletionsPerRun,
    )
    .all<{ user_id: string }>();

  let deleted = 0;
  let failed = 0;
  for (const { user_id } of candidates.results) {
    try {
      await deleteAccount(user_id);
      deleted += 1;
    } catch (e) {
      // Stripe may be down. The row stays and the next run tries again.
      failed += 1;
      console.error("inactive deletion failed", e instanceof Error ? e.name : "error");
    }
  }
  return { warningsQueued: queued.meta.changes, deleted, failed };
}

// --- Change notice (admin script) -----------------------------------------------------------

export interface ChangeNoticeInput {
  topic: ChangeTopic;
  summary: string;
  /** YYYY-MM-DD */
  effective: string;
}

/**
 * The first effective date allowed: 30 days after the last email can go out. Sending runs at
 * most `DAILY_CAP` a day, so a long list pushes the last email back.
 */
export function earliestEffective(nowMs: number, userCount: number): string {
  const days = CHANGE_NOTICE_MIN_DAYS + Math.ceil(userCount / DAILY_CAP) + 1;
  return utcDay(nowMs + days * DAY_S * 1000);
}

/** An error message, or null when the notice may be queued. */
export function checkChangeNotice(
  input: ChangeNoticeInput,
  nowMs: number,
  userCount: number,
): string | null {
  if (!["price", "terms", "price and terms"].includes(input.topic)) return "unknown topic";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.effective) || Number.isNaN(Date.parse(input.effective))) {
    return "effective date must be YYYY-MM-DD";
  }
  const earliest = earliestEffective(nowMs, userCount);
  if (input.effective < earliest) {
    return `effective date must be ${earliest} or later (30 days, plus a day for every ${DAILY_CAP} users, since at most ${DAILY_CAP} emails go out a day)`;
  }
  const summary = input.summary.trim();
  if (!summary) return "the summary is empty";
  if (summary.length > 1500) return "the summary is longer than 1500 characters";
  // biome-ignore lint/suspicious/noControlCharactersInRegex: rejecting control characters on purpose
  if (/[\u0000-\u0008\u000b-\u001f]/.test(summary)) return "the summary has control characters";
  return null;
}

const sqlText = (s: string): string => `'${s.replace(/'/g, "''")}'`;

/**
 * SQL for `wrangler d1 execute --file`: one outbox row per user. Running it again for the same
 * notice adds nothing (the key is unique). The daily cron sends them under the daily cap.
 */
export function changeNoticeSql(input: ChangeNoticeInput, nowMs: number): string {
  const nowS = Math.floor(nowMs / 1000);
  const payload: ChangePayload = {
    topic: input.topic,
    summary: input.summary.trim(),
    effective: input.effective,
  };
  const slug = `${input.effective}-${input.topic.replace(/ /g, "-")}`;
  return `INSERT OR IGNORE INTO email_outbox (user_id, kind, payload, idempotency_key, next_attempt_at, created_at)
SELECT id, 'change_notice', ${sqlText(JSON.stringify(payload))}, ${sqlText(`conveno-change-${slug}-`)} || id, ${nowS}, ${nowS} FROM "user";
`;
}
