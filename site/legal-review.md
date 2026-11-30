# Legal pages: open questions and audit log

`src/pages/terms.html` and `src/pages/privacy.html` are drafts written from the code for the owner
and a lawyer to review. They are not legal advice. Every `[PLACEHOLDER]` in the pages is listed
below with a recommended default. Remove this file once the pages are final.

## Open questions (placeholders)

| # | Placeholder | Question | Recommended default |
|---|---|---|---|
| 1 | `[LEGAL ENTITY NAME]` | Who runs Conveno: you as a sole trader, or a company? | A company or registered sole trader whose name matches the Stripe account |
| 2 | `[ADDRESS]` | Postal address for legal notices. Required by EU consumer law (CRD art. 6) and GDPR art. 13 | A business or virtual-office address rather than a home address |
| 3 | `[COUNTRY]`, `[COUNTRY / GOVERNING LAW]`, `[COURTS]` | Governing law and courts | Your country of residence and its courts; keep the consumer carve-out; no arbitration clause |
| 4 | `[SUPPORT EMAIL]` | Address for billing, refunds, withdrawal and cancelling | Create `support@conveno.dev` in Cloudflare Email Routing |
| 5 | `[PRIVACY EMAIL]` | Address for data requests | Create `privacy@conveno.dev` |
| 6 | `[EMAIL MAILBOX PROVIDER]`, `[LOCATION]` | Where Cloudflare Email Routing forwards mail (Gmail, Fastmail, Proton...) | Name the provider; it receives what people email you |
| 7 | `[TAX: ...]` | Taxes. The code does not enable Stripe Tax (`automatic_tax` is not set). A non-EU seller of digital services owes EU VAT from the first sale to an EU consumer (OSS), and UK VAT likewise | Turn on Stripe Tax and show tax-inclusive prices ("$6 including tax") so EU/UK consumers see the total; a lawyer or accountant should confirm registrations |
| 8 | `[MINIMUM AGE, recommended 16]`, `[16]` | Minimum age | 16 for an account (above GitHub's 13, at the GDPR art. 8 ceiling); paying needs contract capacity or a parent's consent |
| 9 | Refund policy (terms, "Refunds") | The draft gives a full refund within 14 days after the first payment and after a yearly renewal, no partial refunds otherwise | Keep it. It covers the EU/UK withdrawal right without the "proportionate amount" calculation and covers the UK DMCC cooling-off periods for the first payment and yearly renewals |
| 10 | `[7]` (yearly renewal reminder), `[3]` (trial reminder) | Reminder lead times | 7 days for yearly (California ARL asks 3-21 days before a trial converts and 15-45 days for some long terms; check), 3 days for the trial |
| 11 | `[NUMBER]` (failed payment retries) | How long Stripe retries before cancelling | Stripe Smart Retries, 2 weeks, then cancel the subscription |
| 12 | `[DATE]` | Last updated date on both pages | The publication date |
| 13 | `[EU/UK REPRESENTATIVE]` | GDPR art. 27 and UK GDPR art. 27 need a representative if you are outside the EU/UK and offer services there | Ask the lawyer; small low-risk processing may qualify for the art. 27(2) exemption |
| 14 | `[CONFIRM: Web Analytics and Logpush off]` | Cloudflare dashboard settings for conveno.dev are not in the repo | Keep both off (the CSP would block the Web Analytics beacon anyway) |
| 15 | `[WORKERS LOGS ...]`, `[3 OR 7]` | `packages/account-web/wrangler.jsonc` has `observability.enabled: true`, which keeps invocation logs with request metadata (3 days on the free plan, 7 on paid) | Set `observability.logs.invocation_logs: false` and drop the bracketed sentence; keep the retention that matches your plan |
| 16 | `[the EU-US Data Privacy Framework ...]` | Transfer mechanism | Check Cloudflare's and Stripe's current DPAs and DPF certifications, then keep the wording that matches |
| 17 | `[INACTIVE ACCOUNTS ...]` | Accounts are kept forever today | Delete after 24 months without a sign-in and no active subscription, after an email warning; needs a scheduled job |
| 18 | `[CLEANUP: expired sessions ...]` | Better Auth deletes an expired session only when its token is used again, so abandoned session rows (with IP and user agent) stay until the account is deleted | Add a Cron Trigger that deletes sessions 7 days after `expiresAt` |
| 19 | `[90 days]` (Stripe event list) | `stripe_event` rows are kept forever today | Delete after 90 days in the same cron job |
| 20 | `[RELAY DELETION ...]` | Account deletion does not touch the relay's Durable Object, and idle pruning runs only from the relay's alarm, which stops being scheduled when nothing is queued | Make account deletion (or the next connection attempt with a deleted `sub`) wipe the account's Durable Object, within 30 days at most |
| 21 | `[30]` (backups) | D1 Time Travel keeps point-in-time history (30 days on paid, 7 on free) | State the figure that matches the plan |
| 22 | `[6 to 10]` (invoice records) | Statutory retention of invoices depends on the country | Fill in once the country is known |
| 23 | `[the owner]` (production access) | Who can reach Cloudflare and Stripe | The owner only, with 2FA on Cloudflare, Stripe and GitHub |

## Owner actions before launch (outside the site)

The drafts make promises the code does not keep yet. Each needs a change or the sentence must go.

1. **Auto-renewal disclosure and consent (California ARL, ROSCA, EU CRD art. 8).** The account page
   buttons say "Start 14-day trial · $6 a month" with no renewal wording, Checkout has no terms
   consent, and a card added during the trial goes through the billing portal, which shows no
   renewal terms. Add next to the buttons: "Renews automatically at $6/month (or $60/year) until
   you cancel. Cancel any time in billing.", link the terms and privacy policy on the account and
   sign-in pages, and set `consent_collection: { terms_of_service: "required" }` with
   `custom_text` on the Checkout Session. Ask the lawyer whether Stripe's "Subscribe" button label
   is enough for the EU "order with obligation to pay" rule.
2. **Emails the terms promise.** Turn on Stripe's emails for successful payments, upcoming
   renewals (yearly, 7 days), trial ending (3 days, Stripe's `trial_will_end`) and failed
   payments. The account server sends no email of its own, so notices of price or terms changes
   need a way to email users (a provider would become a new subprocessor).
3. **Workers Logs on the account server** (question 15).
4. **Cleanup jobs** (questions 17-20).
5. **Mail aliases** `support@`, `privacy@`, plus the existing `security@` and `conduct@`.
6. **Stripe account shared with another brand.** Receipts and the statement descriptor
   (`CONVENO PRO`) must name the same legal entity as the terms.

## Audit log

### Round 1: privacy lawyer (every claim checked against the code)

| Claim or gap | Finding | Fix |
|---|---|---|
| Account data list | Checked against `migrations/0001_better_auth.sql` and `0002_billing.sql`. The old page missed `emailVerified`, the OAuth scope, passkey `backedUp`/`transports`/`aaguid`/name, `deviceCode`, `verification` and `rateLimit` | Listed all of them |
| Rate-limit table | `rateLimit.key` is built from the IP and the route (`createRateLimitKey` in better-auth); rows are pruned after the longest window on later requests | Disclosed as IP-keyed, deleted within minutes |
| Session retention | `expiresIn` 30 days, `updateAge` 1 day; expired rows are deleted only when presented (`api/routes/session.mjs`) | Stated the real behaviour; cleanup is question 18 |
| Device codes | 15-minute expiry; deleted when polled after expiry or used; also deleted on account deletion (`deleteBilling`) | "Deleted once used or expired" |
| Stripe customer creation | Created when the user first opens Checkout (`savedCustomer`), even if they abandon it | Reworded from "when you start a trial" |
| Account deletion | Better Auth cascades `session`, `account`, `passkey`; `deleteBilling` removes `subscription`, `device`, `deviceCode` and the Stripe customer. Relay storage is not touched | Relay deletion is a placeholder (question 20) |
| Re-auth for deletion | Applies to every user without a password, not only GitHub-only users | Reworded |
| Correcting name/email | `overrideUserInfoOnSignIn` is off, so signing in again does not update them | Removed the claim; users ask us |
| Workers Logs | `observability.enabled: true` in account-web: invocation logs exist besides `console.log` lines. The old page said the logs never hold an email, which is true of our lines only | Disclosed with a placeholder (question 15) |
| Relay | Checked `origin/feat/relay` `room.ts` and `limits.ts`: tables `devices`, `queue`, `unbound`; 7-day TTL, 30-day idle pruning on the alarm, 1,024 tombstones, `observability.enabled: false` | Matched; idle removal described as "at the next clean-up" |
| Better Auth telemetry | `@better-auth/telemetry` is installed but off unless enabled | Not a recipient; nothing to disclose |
| GitHub access token | Stored in plaintext (`account.encryptOAuthTokens` unset) and never used after sign-in | Disclosed. Recommend not storing it, or setting `encryptOAuthTokens: true` |
| Stripe as controller | Stripe uses payment data for fraud prevention and its legal duties | Said so, linked its policy |
| Removed claim | "Stripe Payments Europe for European customers": the Stripe contracting entity depends on the merchant, not the customer | Removed |
| GDPR art. 13/14 checklist | Missing: consent statement, sources of data, DPO statement, representative, automated decisions, statutory/contractual requirement, complaint right | All added |
| Cookies | Better Auth sets `conveno.session_token` and `conveno.state` on `.conveno.dev`, Secure, HttpOnly, SameSite=Lax. Strictly necessary, so no consent banner (ePrivacy art. 5(3)) | Listed |
| npm | Distribution only; we get no install data | One sentence, not listed as a processor |

### Round 2: consumer-protection regulator (EU, UK, California)

| Topic | Finding | Fix |
|---|---|---|
| Free trial conversion | Code: `trial_settings.end_behavior.missing_payment_method: "cancel"`, so a trial without a card ends with no charge. Conversion happens only if the user adds a card | Stated plainly; reminder before the first charge |
| EU withdrawal and the trial | The contract is made at trial start, so the 14-day withdrawal period overlaps the free trial (see CJEU C-565/22, Sofatutor, on free-to-paid conversions). A plain "no refunds" would leave EU consumers paying for a period they could have withdrawn from | 14-day full refund after the first payment for everyone, plus the statutory withdrawal text and the model form (CRD art. 6(1)(h), Annex I(B)) |
| Annual renewals | Germany (BGB 309 no. 9) and the UK DMCC subscription regime give extra exit rights on renewal | Full refund within 14 days of a yearly renewal, and a general clause honouring local early-exit rights |
| Auto-renewal disclosure | Pricing page and terms said nothing about automatic renewal | Bold renewal clause in the terms, a sentence on the pricing page; account-web changes listed as owner action 1 |
| Online cancellation | Portal `subscription_cancel.mode: "at_period_end"`; also by email | Both described |
| Account deletion | Deleting the Stripe customer cancels the subscription at once with no refund | Warned in the terms, with "cancel first" advice |
| Failed payments | `past_due` counts as free in `plan.ts`, so Pro stops immediately | Said so |
| Price changes, terms changes | Unilateral change clauses can be unfair for consumers (Unfair Terms Directive) | 30 days' notice, applies at next renewal, cancel with refund |
| Liability | A cap with no carve-outs is unenforceable against EU/UK consumers | Carve-outs for death and injury, fraud, gross negligence, and foreseeable loss for EU/UK consumers; statutory conformity rights kept |
| Indemnity | Broad consumer indemnities are likely unfair | Limited to business users |
| Governing law | Rome I art. 6 and Brussels I bis art. 18 keep consumers' home law and courts | Carve-out added |
| ODR link | The EU ODR platform closed on 20 July 2025, so no link is needed | None added |
| CCPA/CPRA | Categories, sources, purposes, recipients, "do not sell or share", sensitive PI, rights, agents, retention | Added. Conveno is likely below the CCPA thresholds; kept as good practice |
| "No reverse engineering" | The code is open source, so a reverse-engineering ban would contradict the license | Replaced by a ban on attacking the hosted service's security, with a safe harbour for research under the security policy |
| Trademarks and affiliation | Each tool's owner named | Added; Cursor's owner is Anysphere, Inc. (confirm), OpenCode's owner left generic |
| DSA | The relay stores user data on request, so it may be a hosting service with a point-of-contact duty (DSA arts. 11-12) | Question for the lawyer; the terms' contact list can serve as the point of contact |
