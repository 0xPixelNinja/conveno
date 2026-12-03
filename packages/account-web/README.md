# @conveno/account-web

The account server for Conveno Pro, a Cloudflare Worker at `https://api.conveno.dev`. Licence:
AGPL-3.0-only (see `LICENSE`). Private: it is
not published to npm and the `conveno` CLI does not bundle it (the CLI bundle has no Better Auth and
no Stripe). The local mesh never talks to it. Only `conveno login`, `logout` and `account` do.

What it does:

- Sign-in with GitHub and with passkeys, using [Better Auth](https://www.better-auth.com/) on D1.
- `conveno login` through the OAuth device authorization grant (RFC 8628).
- Short-lived access tokens (JWT) that other services, such as the relay, verify offline.
- Stripe billing: a 14-day trial with no card, then $6 a month or $60 a year.
- A small account page at `/account`: plan, trial days left, upgrade, manage billing, passkeys,
  devices, sign out, delete account.

Nothing here is deployed by the repository's CI. See [Deploy](#deploy).

## Self-hosting

To point the CLI at your own account server and relay, set these where `conveno login` and the
daemon run:

| Variable | Default |
|---|---|
| `CONVENO_API_URL` | `https://api.conveno.dev` |
| `CONVENO_RELAY_URL` | `wss://relay.conveno.dev/v1/connect` |

`conveno login` saves the account server it used in `account.json`. From then on the CLI and the
daemon send that login's tokens only to that server, even if `CONVENO_API_URL` changes or is not
set in the daemon's environment. To switch servers, run `conveno logout`, then `conveno login`
with the new value. A login saved before this was recorded uses `CONVENO_API_URL`, or the default.

## API contract fixtures

The calls the open client makes (`GET /api/auth/token`, `POST /api/device/bind`, `GET
/api/account/me`, the device code and token endpoints) are pinned by JSON fixtures and zod schemas in
`packages/protocol` (`fixtures/account-api/*.json`, `src/account-api.ts`); see PROTOCOL.md section
8. `test/worker/contract.test.ts` sends every fixture request to the real Worker and checks status,
schema and, for deterministic cases, the exact body. It imports them as `@conveno/protocol/account-api`
and `@conveno/protocol/fixtures/account-api/*.json`, through a `workspace:*` devDependency. When this
package moves to its own repository, only that dependency changes: point it at the published (or
vendored) `@conveno/protocol`, whose `files` list ships `fixtures/` and the `account-api` export, and
pin the version, so a protocol release that changes a fixture fails this repository's tests until the
server follows. Add a `setup` in the test for every new fixture case.

## Access token contract

This is what the relay (or any service) relies on. The same text is in
[`PROTOCOL.md`](../protocol/PROTOCOL.md) section 8.

- JWKS: `https://api.conveno.dev/api/auth/jwks` (EdDSA, Ed25519). Cache it and fetch it again for an
  unknown `kid`. Keys rotate every 90 days and the old key stays published 7 days longer.
- Claims: `sub` (user id), `plan` (`"free"` or `"pro"`), `iat`, `exp` (15 minutes), `iss`
  (`https://api.conveno.dev`) and `aud` (`conveno`). Also `rep` (the account's relay epoch) and, once the client has
  bound a device, `did` (the relay device id the login is bound to); see PROTOCOL.md section 8.
  Nothing else. No email, no name.
- `plan` is `pro` when the subscription is `active` or `trialing` (and the trial end has not passed).
  `past_due`, `canceled`, `paused` and no subscription are `free`. It is the plan at issue time, so
  a change reaches a verifier within 15 minutes.
- Verify with any JWT library. With [`jose`](https://github.com/panva/jose):

  ```ts
  const JWKS = createRemoteJWKSet(new URL("https://api.conveno.dev/api/auth/jwks"));
  const { payload } = await jwtVerify(token, JWKS, {
    issuer: "https://api.conveno.dev",
    audience: "conveno",
  });
  // payload.sub, payload.plan
  ```

Refresh: the CLI keeps `{accessToken, refreshToken, expiresAt}` in `<data dir>/account.json` (mode
0600; `expiresAt` in milliseconds). The refresh token is a Better Auth session token. A new access
token is `GET /api/auth/token` with `Authorization: Bearer <refreshToken>`. The session lasts 30
days and slides forward with use. `@conveno/core` (`src/account.ts`) holds the file I/O and the
refresh; the relay client calls `currentAccessToken(path)` and sends the result, never the refresh
token.

## Routes

| Route | What |
|---|---|
| `/api/auth/*` | Better Auth, allow-listed (`AUTH_ROUTES` in `src/app.ts`): `callback/github`, `passkey/{generate-authenticate-options,verify-authentication,generate-register-options,verify-registration}`, `device/code`, `device/token`, `token`, `jwks`, `sign-out`. Everything else answers 404. Registering a passkey needs a GitHub sign-in from the last 5 minutes |
| `POST /api/device/bind` | Bind a CLI login to a relay device id (its tokens then carry `did`). `Authorization: Bearer` only |
| `GET /api/account/me` | Plan, status and trial of the Bearer session (what `conveno account` shows) |
| `POST /api/stripe/webhook` | Stripe events, signature verified |
| `GET /account` | The account page. Signed-out visitors get the sign-in page |
| `GET /device` | The page behind the `conveno login` link: confirm or deny a code |
| `POST /account/{signin/github,signout,checkout,portal,delete,reset-devices,passkey/delete,relay-epoch}`, `POST /device/{approve,deny}` | Form posts. Refused unless the `Origin` is this Worker |
| `RelayHooks.revokeDevices(accountId, [{ deviceId, listedAt }])` | Not a route: a named entrypoint the relay calls over a service binding when its device list revokes devices. Ends their logins and refuses their ids |
| `GET /healthz` | `{"ok":true}` |

Cookies are `conveno.*` on `.conveno.dev` (`advanced.crossSubDomainCookies`), `Secure`,
`HttpOnly`, `SameSite=Lax`. Pages carry a strict CSP (scripts from this origin only).

## Files

- `src/auth-options.ts`: the Better Auth config (plugins, cookies, JWT, device grant). One place, so
  the Worker and the schema generator agree.
- `src/billing.ts`: Checkout, portal, webhook verification and the plan sync.
- `src/plan.ts`: plan from a subscription row.
- `src/email.ts`: Resend transport, templates, the D1 outbox, the inactive-account job and the
  change-notice SQL. `scripts/change-notice.ts` is the admin script around it.
- `src/stripe-catalog.ts`, `scripts/stripe-setup.ts`: Stripe product, prices and portal.
- `src/pages.ts`, `src/client-js.ts`: the HTML and the passkey script.
- `migrations/0001_better_auth.sql` is generated (`pnpm --filter @conveno/account-web schema:generate`),
  and a test fails when it is out of date. `0002_billing.sql` is ours: `subscription`,
  `stripe_event`, `device`. `0004_account_emails.sql`: `email_outbox`, `email_daily`,
  `account_activity` (see [Email](#email)).

## Configuration

Variables (in `wrangler.jsonc`, not secret):

| Name | Value |
|---|---|
| `BASE_URL` | `https://api.conveno.dev` |
| `WEBAUTHN_RP_ID` | `conveno.dev`. The passkey relying party and the cookie domain |
| `STRIPE_PORTAL_CONFIG_ID` | Printed by `stripe:setup`. Conveno's own portal configuration |

Secrets (`wrangler secret put <NAME>`, or `.dev.vars` for `wrangler dev`; never commit them):

| Name | What |
|---|---|
| `BETTER_AUTH_SECRET` | 32+ random characters (`openssl rand -base64 32`). Encrypts the JWT private key. Changing it invalidates the signing keys and cookies |
| `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET` | The GitHub OAuth App below |
| `STRIPE_SECRET_KEY` | A restricted Stripe key, below |
| `STRIPE_WEBHOOK_SECRET` | The signing secret (`whsec_...`) of the webhook endpoint below |
| `RESEND_API_KEY` | A Resend API key with "Sending access" for the one domain. Unset: no email is sent, the queue waits |
| `RESEND_FROM` | The From address, for example `Conveno <noreply@conveno.dev>`, on a domain verified in Resend. Unset: same as above |

## What the owner creates

### GitHub OAuth App

GitHub, Settings, Developer settings, OAuth Apps, New OAuth App
([docs](https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/creating-an-oauth-app)):

- Application name: `Conveno`
- Homepage URL: `https://conveno.dev`
- Authorization callback URL: `https://api.conveno.dev/api/auth/callback/github`
- Enable Device Flow: leave off. The device flow is Conveno's own, not GitHub's.

Then generate a client secret. Better Auth asks GitHub for `read:user` and `user:email`.

### Stripe

The account is shared with another brand, so the repo never lists or edits anything it did not
create: the product has the fixed id `conveno_pro`, prices are found by their own lookup keys, and
the portal configuration is found by the id you save. Everything it creates has
`metadata.app = conveno`. Use **test mode** for now.

Two restricted keys ([docs](https://docs.stripe.com/keys#create-restricted-api-secret-key)), both
test mode:

1. A setup key, for `stripe:setup` only. Delete it afterwards. Permissions: Products: Write,
   Prices: Write, Customer portal: Write.
2. The Worker's `STRIPE_SECRET_KEY`. Permissions: Customers: Write (create, and delete on account
   deletion), Checkout Sessions: Write, Customer portal: Write (portal sessions), Prices: Read.
   Everything else None.

Then:

```sh
STRIPE_SECRET_KEY=<setup key> pnpm --filter @conveno/account-web stripe:setup
```

It creates the product "Conveno Pro" (statement descriptor `CONVENO PRO`), the prices
`conveno_pro_monthly` ($6) and `conveno_pro_yearly` ($60) with those lookup keys, and a portal
configuration, and prints `STRIPE_PORTAL_CONFIG_ID` for `wrangler.jsonc`. It is safe to run again.
It refuses a live key without `--live`, and stops if an object it expects has a different amount or
is not marked as Conveno's.

Checkout asks for consent to the terms (`consent_collection.terms_of_service: required`). Stripe
rejects that until a Terms of Service URL is saved in the dashboard, per mode: Settings, Public
details (test mode: <https://dashboard.stripe.com/test/settings/public>), set it to
`https://conveno.dev/terms/`. Until then set `"STRIPE_TERMS_CONSENT": "off"` in `wrangler.jsonc`
`vars` to leave the checkbox out; the renewal text beside the button is shown either way.

Webhook endpoint (Developers, Webhooks, Add endpoint; [docs](https://docs.stripe.com/webhooks)):
URL `https://api.conveno.dev/api/stripe/webhook`, events:

```
checkout.session.completed
customer.subscription.created   customer.subscription.updated   customer.subscription.deleted
customer.subscription.paused    customer.subscription.resumed    customer.subscription.trial_will_end
customer.subscription.pending_update_applied   customer.subscription.pending_update_expired
invoice.payment_failed          invoice.paid                     invoice.upcoming
```

Copy its signing secret into `STRIPE_WEBHOOK_SECRET`.

Dashboard settings the emails depend on (Settings, Billing, [Subscriptions and
emails](https://dashboard.stripe.com/settings/billing/automatic)). Check the labels against the
dashboard, Stripe renames them; they are per mode and apply to the whole Stripe account:

- **Trial ending reminder (7 days):** turn on "Send emails about trials ending" (the trial-ending
  email, sent 7 days before). Stripe sends it; Conveno sends nothing for the trial, so this is the
  reminder the terms promise. Without a card on file the trial just ends, so keep the email on.
- **Upcoming renewal events: 30 days.** Set the number of days before renewal to 30. Stripe then
  sends `invoice.upcoming` 30 days ahead and Conveno emails yearly subscribers (California
  Business and Professions Code 17602 asks for 15 to 45 days). Monthly plans get the event too and
  are ignored. Leave Stripe's own "upcoming renewal" customer email off so nobody gets two. The
  setting is account-wide, and the account is shared with another brand: its subscriptions also
  get the event, and the Worker ignores customers it does not know.
- Receipts and failed-payment emails (Stripe's own) stay on.

### Cloudflare

An API token for `wrangler` ([docs](https://developers.cloudflare.com/fundamentals/api/get-started/create-token/)),
from the "Edit Cloudflare Workers" template plus D1 and DNS. Account: Workers Scripts: Edit, D1: Edit,
Account Settings: Read. Zone (conveno.dev): Workers Routes: Edit, DNS: Edit, Zone: Read. User:
User Details: Read, Memberships: Read. The custom domain `api.conveno.dev` needs the DNS and routes
permissions. These are from Cloudflare's docs; they were not exercised, because this change does
not deploy.

## Deploy

Not part of CI. From `packages/account-web`:

```sh
npx wrangler d1 create conveno-account            # put the database_id in wrangler.jsonc
npx wrangler d1 migrations apply conveno-account --remote
npx wrangler secret put BETTER_AUTH_SECRET        # and the other secrets above
npx wrangler deploy
```

Checks afterwards: `curl https://api.conveno.dev/healthz`, `curl https://api.conveno.dev/api/auth/jwks`,
then `conveno login` and `conveno account`. Run the migrations before a deploy that needs them.

## Develop and test

```sh
pnpm --filter @conveno/account-web test        # Worker tests in workerd, plus Node tests
pnpm --filter @conveno/account-web typecheck
pnpm --filter @conveno/account-web build       # wrangler deploy --dry-run: bundles, uploads nothing
```

The Worker tests run in Miniflare with a real D1 database
([docs](https://developers.cloudflare.com/workers/testing/vitest-integration/)). Stripe's SDK is real
except its network calls; webhooks are signed with Stripe's own test helper. Nothing calls
Stripe, GitHub or Cloudflare.

## Cleanup

A daily Cron Trigger (`triggers.crons` in `wrangler.jsonc`, `scheduled` in `src/index.ts`) runs
`src/cleanup.ts`: sessions 7 days after they expired, `stripe_event` rows after 90 days, expired
verification and device-code rows, rate-limit rows older than a day, and sent or failed email rows
after 90 days. The retention values are the `RETENTION` constants in that file. The same run
handles inactive accounts and sends email (below).

## Email

Sent through [Resend](https://resend.com/docs/api-reference/emails/send-email) with `fetch`
(`POST https://api.resend.com/emails`, `Authorization: Bearer`, an `Idempotency-Key` per email).
Plain text plus simple HTML, no images. Set up: add the domain in Resend, publish its DNS records
(SPF, DKIM), create a sending-only API key, then `wrangler secret put RESEND_API_KEY` and
`RESEND_FROM`. **Leave open and click tracking off** for the domain (Resend's default). Resend has
no per-request switch for them, so the Worker cannot turn them off per email; the links are plain
URLs either way. Replies go to `support@conveno.dev` (`reply_to`).

| Email | When | Code |
|---|---|---|
| Contract confirmation (EU CRD art. 8(7)) | `customer.subscription.created` with a trial or a paid start; also the update that turns an `incomplete` paid subscription active. A no-card trial starts through Checkout, so that event is the trial start | `queueContractEmail` in `src/billing.ts` |
| Yearly renewal reminder | `invoice.upcoming`, for yearly plans that are active and not set to cancel | `queueRenewalEmail` |
| Inactive-account warning | 23 months without a sign-in | `runInactiveAccounts` in `src/email.ts` |
| Price or terms change notice | You run the script below | `scripts/change-notice.ts` |

The contract email quotes `TERMS_VERSION` in `src/terms.ts`: set it to the date at the top of the
published terms whenever they change.

**Outbox.** Every email is first a row in `email_outbox` (user id, kind, a small JSON payload, a
unique idempotency key; never the address). The webhook sends its own rows at once (at most 3) and
the cron sends the rest. A failure is logged as a kind and an HTTP status, never an address, and
retried with a delay that doubles from an hour up to a day, 8 tries, then the row is `failed`.
Without `RESEND_API_KEY` or `RESEND_FROM` the transport is a no-op and rows stay pending, so
nothing is lost if mail is turned on later. Tests use the same no-op transport or a mocked `fetch`.

**Limits.** Resend's free plan allows 100 emails a day and 2 requests a second. The Worker sends
at most 90 a day (`DAILY_CAP`, counted in `email_daily` by UTC day, shared by the webhook and all
cron runs) with 600 ms between sends, contract and renewal mail first. A Free-plan Worker run may
make 50 subrequests, D1 calls included, so one cron run sends at most 16 (the maintenance run) or
40 (the send-only run); `wrangler.jsonc` has two cron entries, 03:17 UTC for everything and
09:17, 15:17 and 21:17 for sending only, and the second string must equal `SEND_ONLY_CRON` in
`src/index.ts`. The counts are estimates from reading the code, not measured on Cloudflare. A
notice to a few thousand users therefore takes days.

**Change notice.** Admin only; there is no endpoint. From this folder, with `wrangler` logged in:

```sh
printf 'The monthly price changes from $6 to $8. Yearly stays $60.\n' > notice.txt
pnpm email:change-notice --topic price --effective 2027-02-01 --summary-file notice.txt          # dry run
pnpm email:change-notice --topic price --effective 2027-02-01 --summary-file notice.txt --yes    # queue it
```

`--topic` is `price`, `terms` or `price-and-terms`. The date must be at least 30 days out, plus a
day for every 90 users, because the last email goes out later than the first. A notice that would
still go out with under 30 days left is dropped, not sent. Running it twice queues nothing twice.
Publish the new terms first: the email links to them.

**Inactive accounts.** `account_activity.last_sign_in_at` is written by a Better Auth session hook
when a session is created or slides forward (the CLI refreshing its token counts as use). Better
Auth deletes sessions a week after they expire, so the sessions table cannot answer a 24-month
question; migration `0004` fills the column for existing users from their newest session, else
their sign-up date. The cron warns an account at 23 months, and deletes it at 24 months if the
warning was sent at least 30 days ago and there was no sign-in since (a sign-in clears the
warning). Deletion is `deleteAccount` in `src/auth.ts`: the Stripe customer (`cancelBilling`),
the relay's data, our rows (`deleteBillingRows`), then Better Auth's `deleteUser`, which cascades to sessions, passkeys, accounts,
the queued emails and the activity row. At most 2 deletions per run. An account with an active or
trialing subscription is never warned or deleted, matching the privacy policy.

## Privacy

No token or email address is logged (email failures log the kind and an HTTP status), and the per-request invocation log is off (`observability.logs.invocation_logs`).
The GitHub access and refresh tokens are not stored: a Better Auth database hook blanks them
(migration `0003` cleared the old ones). The Worker logs Stripe event ids and types, and error names. The data
it stores is listed in [`SECURITY.md`](../../SECURITY.md).

## Known limits

- The plan in an access token can lag a change by up to 15 minutes. A webhook that arrives late is
  applied, but an older event never overwrites a newer one.
- Rate limits are Better Auth's, kept in D1 (`rateLimit` table).
- The device list is read-only here. The relay defines pairing and writes `device` rows.
- `POST /api/device/bind` (`src/devices.ts`, migration `0005`) binds a CLI login to a relay device
  id, which then appears as `did` in its access tokens. It takes the session from
  `Authorization: Bearer` only. There is no revoke route: the relay, not this service, decides who
  is in the device list, and tells this service which devices it revoked through the `RelayHooks`
  entrypoint (PROTOCOL.md section 8).
- `POST /account/reset-devices` ends every other session and every device login code of the user,
  unbinds its own session, forgets the revoked ids, adds one to the relay epoch (`relay_reset.epoch`,
  the `rep` claim of every access token) and has the relay forget the device list (through the
  `RELAY` service binding to its `AccountAdmin` entrypoint). The passkeys the owner ticks on the
  form are deleted in the same batch. `POST /account/passkey/delete` is a smaller reset: one
  batch ends every other session and login code and raises the relay epoch, then the relay is
  told (`AccountAdmin.raiseEpoch`; `POST /account/relay-epoch` tells it again after a failure),
  keeping the device list. Resetting, adding or deleting a passkey and deleting the account need
  a GitHub sign-in in the browser from the last 5 minutes (`freshGithub` in `src/app.ts`);
  `session_signin` records how each session signed in, and a passkey sign-in never counts. Every account deletion (the page and the inactive-account rule,
  both through `deleteAccountData` in `src/auth.ts`) cancels the Stripe customer, then has the
  relay delete the account's data (`AccountAdmin.deleteAccount`), then deletes our rows, each
  step safe to repeat; a failure names the steps that were done. Both bindings are in
  `wrangler.jsonc`; deploy the account Worker and the relay to the same Cloudflare account.
- Deleting the account needs a GitHub sign-in from the last 5 minutes, since there is no password
  to check. The page says so.
