# @conveno/account-web

The account server for Conveno Pro, a Cloudflare Worker at `https://api.conveno.dev`. Private: it is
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

## Access token contract

This is what the relay (or any service) relies on. The same text is in
[`PROTOCOL.md`](../protocol/PROTOCOL.md) section 9.

- JWKS: `https://api.conveno.dev/api/auth/jwks` (EdDSA, Ed25519). Cache it and fetch it again for an
  unknown `kid`. Keys rotate every 90 days and the old key stays published 7 days longer.
- Claims: `sub` (user id), `plan` (`"free"` or `"pro"`), `iat`, `exp` (15 minutes), `iss`
  (`https://api.conveno.dev`) and `aud` (`conveno`). Nothing else. No email, no name.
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
| `/api/auth/*` | Better Auth: `sign-in/social`, `callback/github`, `passkey/*`, `device/code`, `device/token`, `token`, `jwks`, `sign-out`, `get-session` |
| `GET /api/account/me` | Plan, status and trial of the Bearer session (what `conveno account` shows) |
| `POST /api/stripe/webhook` | Stripe events, signature verified |
| `GET /account` | The account page. Signed-out visitors get the sign-in page |
| `GET /device` | The page behind the `conveno login` link: confirm or deny a code |
| `POST /account/{signin/github,signout,checkout,portal,delete}`, `POST /device/{approve,deny}` | Form posts. Refused unless the `Origin` is this Worker |
| `GET /healthz` | `{"ok":true}` |

Cookies are `conveno.*` on `.conveno.dev` (`advanced.crossSubDomainCookies`), `Secure`,
`HttpOnly`, `SameSite=Lax`. Pages carry a strict CSP (scripts from this origin only).

## Files

- `src/auth-options.ts`: the Better Auth config (plugins, cookies, JWT, device grant). One place, so
  the Worker and the schema generator agree.
- `src/billing.ts`: Checkout, portal, webhook verification and the plan sync.
- `src/plan.ts`: plan from a subscription row.
- `src/stripe-catalog.ts`, `scripts/stripe-setup.ts`: Stripe product, prices and portal.
- `src/pages.ts`, `src/client-js.ts`: the HTML and the passkey script.
- `migrations/0001_better_auth.sql` is generated (`pnpm --filter @conveno/account-web schema:generate`),
  and a test fails when it is out of date. `0002_billing.sql` is ours: `subscription`,
  `stripe_event`, `device`.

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
invoice.payment_failed          invoice.paid
```

Copy its signing secret into `STRIPE_WEBHOOK_SECRET`. Optionally turn on Billing, Subscriptions and
emails, "Send a reminder when a trial is about to end" so people can add a card in time.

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
verification and device-code rows, and rate-limit rows older than a day. The retention values are
the `RETENTION` constants in that file. Inactive-account deletion is not done yet; it needs email.

## Privacy

No token or email is logged, and the per-request invocation log is off (`observability.logs.invocation_logs`).
The GitHub access and refresh tokens are not stored: a Better Auth database hook blanks them
(migration `0003` cleared the old ones). The Worker logs Stripe event ids and types, and error names. The data
it stores is listed in [`SECURITY.md`](../../SECURITY.md).

## Known limits

- The plan in an access token can lag a change by up to 15 minutes. A webhook that arrives late is
  applied, but an older event never overwrites a newer one.
- Rate limits are Better Auth's, kept in D1 (`rateLimit` table).
- The device list is read-only here. The relay defines pairing and writes `device` rows.
- A GitHub-only user needs a sign-in from the last day to delete the account, since there is no
  password to check. The page says so.
