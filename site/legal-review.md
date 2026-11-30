# Legal pages: open questions and audit log

`src/pages/terms.html` and `src/pages/privacy.html` are drafts written from the code for the owner
and a lawyer to review. They are not legal advice. Remove this file once the pages are final.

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

## Placeholders still open

| Placeholder | Question | Recommended default |
|---|---|---|
| `[DATE]` | Last updated date | The publication date |
| `[EU REPRESENTATIVE ...]` | Does a UK company offering Pro to EU users need an EU GDPR art. 27 representative? | Ask the lawyer; delete the line if the art. 27(2) exemption applies |
| `[CONFIRM]` next to Google Workspace | The mailbox Cloudflare Email Routing forwards to | Confirm Google Workspace, or name the real provider |
| `[the EU-US Data Privacy Framework ...]` | Transfer mechanism | Check Cloudflare's and Stripe's current DPAs and DPF certifications and keep the matching wording |
| `[3 OR 7]`, `[3 or 7]` | Workers Logs retention for the account server's own log lines | Match the Cloudflare plan: 3 days free, 7 paid |
| `[30]` (backups) | D1 Time Travel history | 30 days on paid, 7 on free |
| `[RELAY DELETION: within [30] days]` | Account deletion does not touch the relay's Durable Object | Build it (below), then state 30 days |
| Cursor's owner | Named as Anysphere, Inc. | Confirm |

## Promises the pages make that the code does not keep yet

Each needs building before Pro opens, or its sentence must go.

1. **Contract confirmation on a durable medium** (CRD art. 8(7), UK CCR reg. 16): after
   subscribing, an email with the terms (or a PDF of them) and the withdrawal information,
   including the model form. Stripe's receipt alone does not carry them.
2. **Stripe emails**: receipts, trial ending (7 days), upcoming yearly renewal (30 days), failed
   payments, and Smart Retries for 2 weeks then cancel. Dashboard settings, not code.
3. **A way to email users** about price or terms changes (the account server sends no email; a
   provider would become a new processor).
4. **Inactive-account deletion** after 24 months with an email warning (no job yet).
5. **Relay data on account deletion**: wipe the account's Durable Object (the relay branch does
   not do this).
6. **Mail aliases** `support@` and `privacy@` live before launch.

Built in #28, so dropped from this list: invocation logs off, GitHub tokens no longer stored (with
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
| DSA | Relay may be a hosting service (arts. 11-12 contact point) | Question for the lawyer |
