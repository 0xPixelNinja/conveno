-- Transactional email (src/email.ts) and inactive-account tracking. Timestamps are Unix seconds.
--
-- NUMBERING: PR #12 (relay) also adds 0004 (0004_device_session.sql). Whichever merges second
-- renames its file to 0005_... before it is applied anywhere. Nothing here depends on the relay's
-- tables, and the relay's migration does not depend on these.

-- One row per email to send. It holds the user id, never the address: the address is read from
-- "user" when the email goes out, so deleting the user (cascade) also deletes the queue.
-- `payload` is small JSON with what the template needs (plan, dates, notice text), no address.
-- Failures are retried by the cron until `attempts` reaches the limit in src/email.ts.
create table "email_outbox" (
  "id" integer primary key autoincrement,
  "user_id" text not null references "user" ("id") on delete cascade,
  -- contract, renewal, inactive_warning, change_notice
  "kind" text not null,
  "payload" text not null default '{}',
  -- Sent to Resend as the Idempotency-Key, and unique here so an event or a re-run queues once.
  "idempotency_key" text not null unique,
  -- pending, sent, failed
  "status" text not null default 'pending',
  "attempts" integer not null default 0,
  "next_attempt_at" integer not null,
  "created_at" integer not null,
  "sent_at" integer
);
create index "email_outbox_due_idx" on "email_outbox" ("status", "next_attempt_at");

-- Emails Resend accepted per UTC day (YYYY-MM-DD). The free plan allows 100 a day.
create table "email_daily" (
  "day" text not null primary key,
  "sent" integer not null default 0
);

-- Last sign-in per user. Better Auth deletes sessions a week after they expire, so 24 months of
-- inactivity cannot be read from "session". Written by a session hook in src/auth-options.ts.
create table "account_activity" (
  "user_id" text not null primary key references "user" ("id") on delete cascade,
  "last_sign_in_at" integer not null,
  -- When the 23-month warning was sent. Cleared by the next sign-in.
  "inactive_warned_at" integer
);
create index "account_activity_last_idx" on "account_activity" ("last_sign_in_at");

-- Users that exist now: their newest session activity, else the day they signed up.
insert into "account_activity" ("user_id", "last_sign_in_at")
select u."id",
       cast(strftime('%s', coalesce((select max(s."updatedAt") from "session" s where s."userId" = u."id"), u."createdAt")) as integer)
from "user" u;
