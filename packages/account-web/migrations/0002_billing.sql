-- Billing and devices. Timestamps are Unix seconds, because Stripe sends them that way.

-- One row per user: where the user stands with Stripe. `plan` is not stored; it is derived from
-- `status` and `trial_end` (see src/plan.ts), so a late webhook cannot leave a stale plan behind.
create table "subscription" (
  "user_id" text not null primary key references "user" ("id") on delete cascade,
  "stripe_customer_id" text unique,
  "stripe_subscription_id" text unique,
  -- Stripe's subscription status: trialing, active, past_due, canceled, unpaid, paused, ...
  "status" text,
  -- Price lookup key, conveno_pro_monthly or conveno_pro_yearly.
  "price_lookup_key" text,
  "trial_end" integer,
  "current_period_end" integer,
  "cancel_at_period_end" integer not null default 0,
  -- Set by invoice.payment_failed, cleared by invoice.paid.
  "payment_failed_at" integer,
  -- `created` of the newest Stripe event applied. An older event is ignored.
  "last_event_created" integer not null default 0,
  "updated_at" integer not null
);

-- Stripe event ids already processed, so a retried webhook does nothing the second time.
create table "stripe_event" (
  "id" text not null primary key,
  "type" text not null,
  "received_at" integer not null
);

-- The user's paired devices. The relay defines pairing and writes these rows; the account page
-- only lists them. Keep the columns the relay needs here, in a later migration.
create table "device" (
  "id" text not null primary key,
  "user_id" text not null references "user" ("id") on delete cascade,
  "name" text not null,
  "platform" text,
  "created_at" integer not null,
  "last_seen_at" integer
);

create index "device_user_id_idx" on "device" ("user_id");
