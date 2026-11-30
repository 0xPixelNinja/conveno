-- Device binding for the relay. Timestamps are Unix seconds.

-- Each CLI session (the refresh token of one `conveno login`) is bound to one relay device id,
-- once and for good. Access tokens from that session carry it as the `did` claim, and the relay
-- accepts a connection only for that device id. Deleting the session deletes the binding.
create table "device_session" (
  "session_id" text not null primary key references "session" ("id") on delete cascade,
  "user_id" text not null references "user" ("id") on delete cascade,
  "device_id" text not null,
  "created_at" integer not null
);

create index "device_session_device_idx" on "device_session" ("user_id", "device_id");

-- Device ids revoked from the user's device list. No session can be bound to one again.
-- `listed_at` is when the relay stored the list with the revocation, in the relay's Unix
-- milliseconds, so a report from before the owner's last reset can be told apart and ignored.
create table "revoked_device" (
  "user_id" text not null references "user" ("id") on delete cascade,
  "device_id" text not null,
  "revoked_at" integer not null,
  "listed_at" integer not null default 0,
  primary key ("user_id", "device_id")
);

-- The owner's last "reset devices", as the relay timed it (Unix milliseconds). Revocation reports
-- for lists the relay stored before it are ignored.
create table "relay_reset" (
  "user_id" text not null primary key references "user" ("id") on delete cascade,
  "reset_at" integer not null
);
