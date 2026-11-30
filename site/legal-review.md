# Legal pages: open questions and audit log

`src/pages/terms.html` and `src/pages/privacy.html` were written from the code. The owner decided to
publish them without a lawyer's review; they are not legal advice. Remove this file once the open
items below are closed.

## Decided by the owner

- Seller: RENEWBYTE LABS LTD, trading as Conveno, England and Wales, company 17257779, registered
  office 128 City Road, London EC1V 2NX. ICO registration ZC247288. Not VAT registered.
- Governing law England and Wales, with the consumer carve-out. UK GDPR and EU GDPR.
- Contacts `support@conveno.dev` and `privacy@conveno.dev` (Cloudflare Email Routing).
- Tax wording kept neutral: "Prices are in USD. Where the law requires us to charge sales tax or
  VAT, it is added at checkout and shown before you pay." EU/US digital-services tax is a separate
  question for the owner.
- All other recommended defaults accepted: minimum age 16; full refund within 14 days of the first
  payment and of a yearly renewal, no partial refunds otherwise; yearly renewal reminder 30 days
  before (California B&P 17602 asks 15-45 days); trial reminder 7 days before (Stripe's own
  trial-ending email); Stripe retries for 2 weeks, then cancels; inactive accounts deleted after 24
  months; invoices kept 6 years (UK); production access for the owner only, with 2FA.

## Placeholders

None left in the pages. Filled on the owner's instructions: log retention up to 3 days (Workers
Free plan), backups 7 days (D1 Time Travel on Free), relay data deleted at account deletion (built in #12), transfers by DPF where certified, otherwise SCCs with the UK Addendum. If the plan
changes to Workers Paid, logs and Time Travel go to 7 and 30 days; update both rows.

Still to confirm: Cursor's owner is named as Anysphere, Inc.

## Setup the pages depend on

1. **Stripe dashboard settings**: receipts, trial ending (7 days), upcoming renewal set to 30
   days, failed payments, Smart Retries for 2 weeks then cancel, and `invoice.upcoming` added to
   the webhook endpoint (account-web README).
2. **Resend**: API key and From address set, domain verified in eu-west-1 (Ireland), sending from
   mail.conveno.dev, open and click tracking left off.
3. **Mail aliases** `support@` and `privacy@` live before launch.
4. **Durable Object history**: the page says the relay's storage history at Cloudflare is gone
   within 30 days (SQLite-backed Durable Objects keep 30 days of point-in-time recovery). Confirm
   this holds on the plan in use.

Built in #12 (relay): account deletion runs Stripe, then the relay wipe with a `deleted` marker,
then our D1 rows, then the user row, then a second relay wipe (`deleteAccountData` and
`deleteAccount` in `src/auth.ts`). Reset devices and passkey deletion raise the `rep` epoch. New
tables `device_session`, `revoked_device`, `session_signin`, `relay_reset`; relay tables
`devices`, `queue`, `kv`, `account_revoke`. Deleting the account needs a GitHub sign-in from the
last 5 minutes.

Built in #32 (Resend, `src/email.ts`): the contract confirmation quoting `TERMS_VERSION`
(2026-11-30, the date on both pages), the yearly renewal reminder from `invoice.upcoming`, the
change-notice script (30+ days ahead), and inactive accounts (warning at 23 months, deletion at
24 months and 30+ days after the warning, never with an active or trialing subscription). Outbox
rows hold the user id and payload, never the address; sent and failed rows go after 90 days,
daily counts after 7.

Built in #28: invocation logs off, GitHub tokens no longer stored (with
a migration clearing old ones), the daily cleanup cron (`src/cleanup.ts`: sessions 7 days after
expiry, Stripe events 90 days, expired verification and device-code rows, rate-limit rows after a
day), terms consent and renewal text at Checkout and beside the account page buttons
(`src/terms.ts`).

## Audit log

### Round 1: privacy lawyer (claims checked against the code)

| Claim or gap | Finding | Fix |
|---|---|---|
| Account data list | Checked against migrations 0001-0003. The old page missed `emailVerified`, OAuth scope, passkey fields, `deviceCode`, `verification`, `rateLimit` | Listed |
| Rate limits | Key is IP plus route (`createRateLimitKey`); cleanup deletes rows after a day | "Deleted within a day" |
| Session retention | 30 days sliding; cleanup deletes 7 days after expiry (`RETENTION.sessionAfterExpiryMs`) | Stated |
| Device codes | Cleanup deletes expired rows daily, including unpolled ones | Stated |
| Stripe customer | Created when the user first opens Checkout | Reworded |
| Deletion | Better Auth cascades session, account, passkey; `deleteBilling` removes subscription and device codes and the Stripe customer; relay storage untouched | Relay deletion is an open promise |
| Name/email correction | `overrideUserInfoOnSignIn` is off | Users ask us |
| GitHub token | Was stored in plaintext; #28 drops it on create and update | "Discarded straight away" |
| Logs | Invocation logs off (#28); only our own lines remain | Updated |
| Relay (third audit) | Current `origin/feat/relay` `room.ts`: `devices`, `queue`, `kv` (signed device list up to 512 entries, with names and keys, and who added or revoked whom and when); idle devices lose queues, bindings stay | Rewritten; removed "removed after 30 days" and "newest 1,024" |
| Access token | Carries `did` once bound (relay branch) | Stated |
| Device tables | `device_session`, `revoked_device` (relay branch 0003); the `device` table is never written | Listed the first two, dropped `device` |
| Credentials (third audit) | `init` backs up config files such as `~/.claude.json`, which may hold tokens | "Does not use or send", plus the backup caveat |
| Controllers | Stripe and GitHub are independent controllers | GitHub removed from the processor table |
| Cookies | `__Secure-` prefix over HTTPS; Cloudflare may set `__cf_bm` | Both named |
| Art. 21 | Right to object must be presented clearly and separately | Own paragraph |

### Round 2: consumer-protection regulator (EU, UK, California)

| Topic | Finding | Fix |
|---|---|---|
| Trial conversion | No card at trial end means cancel, no charge | Stated; 7-day reminder before a first charge |
| One trial | Enforced per account, not per person | "One trial per account" |
| EU/UK withdrawal | Contract made at trial start (CJEU C-565/22 on free-to-paid) | 14-day full refund after the first payment, statutory text and model form |
| Durable medium | CRD art. 8(7) confirmation | Promised; listed as not built |
| Yearly renewal | California 15-45 day notice; BGB 309 no. 9; UK DMCC | 30-day reminder, 14-day refund after renewal, local early-exit clause; pricing page mentions it |
| Auto-renewal disclosure | Built in #28 at Checkout and on the account page | Terms describe it |
| Liability, indemnity, governing law | Consumer carve-outs (CRA 2015, Rome I art. 6) | Kept; Scottish and Northern Irish consumers can use local courts |
| ODR | EU ODR platform closed 20 July 2025 | No link |
| CCPA/CPRA | Likely below thresholds | Kept as good practice |
| Reverse engineering | Would contradict the open-source license | Ban on attacking the hosted service instead |
| DSA | Relay may be a hosting service (arts. 11-12 contact point) | Open; the terms' contact list serves as the point of contact |
| EU representative | UK seller, occasional low-risk processing of EU residents' data | Art. 27(2) exemption stated on the privacy page |
