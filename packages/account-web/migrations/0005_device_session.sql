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
create table "revoked_device" (
  "user_id" text not null references "user" ("id") on delete cascade,
  "device_id" text not null,
  "revoked_at" integer not null,
  primary key ("user_id", "device_id")
);
