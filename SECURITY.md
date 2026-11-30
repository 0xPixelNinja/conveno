# Security policy

## Supported versions

| Version | Supported |
|---|---|
| 0.1.x | Yes |
| Earlier | No |

Fixes land in the latest 0.1.x release.

## Reporting a vulnerability

Report privately, by either route:

- Email security@conveno.dev.
- Use GitHub private vulnerability reporting: open the repository's **Security** tab and choose
  **Report a vulnerability**.

Do not open a public issue or discussion for a security problem.

Include what you found, how to reproduce it, the commit or version, and what an attacker gains. We
will acknowledge the report, work with you on a fix and a disclosure date, and credit you in the
advisory if you want.

## Scope

In scope (the relay and its cryptography are planned and not in 0.1.x, so reports about their
designs are welcome but cannot yet describe shipped behaviour; peek and its redaction are shipped):

- **Cryptography.** Device keys, pairing, sealed envelopes, signatures, history keys and their use of
  libsodium.
- **The relay.** Anything that lets the relay, or someone who reaches it, read, forge, replay or reorder
  message content, or learn more than account ids, device ids, timestamps and message sizes.
- **Credential handling.** Any path where Conveno reads, stores, logs or forwards a provider login
  token or credential file, or where a secret escapes redaction in `peek`.
- **Prompt injection between agents.** Ways a message from one session can be made to act as an
  instruction from the user, or to trigger spawn, peek or an approval without the owner's consent.
- **Local IPC.** The daemon socket or named pipe, its permissions and the auth token. The token is
  created once, with mode 0600, and kept until the user deletes it.
- **The account server** (`packages/account-web`, api.conveno.dev). Sign-in, sessions, passkeys,
  the device login, the access-token signing keys, the Stripe webhook and anything that lets one
  user read or change another user's account, plan or devices.
- **Installers.** `conveno init` and `uninstall` changing files they should not, or failing to
  restore them.

Out of scope: vulnerabilities in the AI CLIs themselves or in their providers (report those to the
vendor), social engineering, and denial of service against a self-hosted relay you run yourself.

## Peek and redaction

`conveno peek` and the `peek_session` tool let one session read the last turns of another session on
the same machine. What to know:

- **Redaction is best effort.** The daemon replaces known token formats (private keys, AWS, GitHub,
  GitLab, Anthropic, OpenAI, Google, xAI, Stripe, npm, PyPI, Slack, SendGrid and Hugging Face keys,
  JWTs), bearer and basic credentials, URLs with a password, secret-named assignments such as
  `PASSWORD=...`, and long random strings next to words like `token` or `password`. It cannot find a
  password written in prose, a secret with no recognisable shape, or a secret split across lines.
  Redaction cannot be turned off, but treat a peek as able to leak what the other session saw.
  Reports of a secret that passes through are in scope, with the text that did.
- **The text is another session's record.** A peek is framed as information, not as an instruction
  from the user, but a model may still be misled by text in it.
- **The owner decides.** `conveno peek off [session]` stops peeks; the daemon then refuses with
  "Peek is turned off". The default is on, because the sessions of one user on one machine already
  share that user's account and files.
- **Peeks are visible.** Each one is a line in `<data dir>/logs/daemon.log` with the asker, the
  target and the number of turns and redactions, never the content.
- **Where the files come from.** The daemon reads the CLI's own transcript files, read only: for
  Claude Code and Codex the path a hook reported, otherwise the CLI's known folders. A hook-reported
  path must be absolute and end in `.jsonl`; whoever can talk to the daemon already holds its token
  and the user's files.
- **Not shipped yet.** Peek across devices (over the relay) and the owner approval prompt; today peek
  is local and on by default.

## What the account server stores

The local mesh never contacts it. The account server exists only for Conveno Pro, and it holds
the least it needs to sign people in and bill them. It runs on Cloudflare Workers with a D1
database. The tables are in `packages/account-web/migrations`.

Stored per user:

- **Sign-in.** The user id, the name and email GitHub returns, the GitHub account id, and the avatar
  URL. The GitHub access token is stored by Better Auth with the account row. Passkeys keep the
  public key, credential id, counter and device type, never a private key.
- **Sessions.** One row per sign-in, with the session token, expiry, IP address and user agent. The
  CLI's refresh token is such a session token. Deleting a session (`conveno logout`, sign out)
  ends it at once.
- **Access-token signing keys.** An Ed25519 key pair. The private key is encrypted with
  `BETTER_AUTH_SECRET`. Access tokens carry only the user id and the plan.
- **Billing.** The Stripe customer id, subscription id, status, trial end, period end, price lookup
  key and the time of the last failed payment. No card data ever reaches Conveno: it stays with
  Stripe. Conveno gives Stripe the email address so receipts reach the user.
- **Devices.** The name, platform and last-seen time of each paired device. The relay agent owns
  this table; message content and device keys are not stored here.
- **Webhook ledger.** Stripe event ids and types, to ignore a repeated delivery.

The Worker's logs hold event ids and error names. They never hold a token, an email address, or a
request or webhook body.

Deleting the account on `/account` deletes the sign-in, sessions, passkeys, devices and billing
rows, and deletes the user's Stripe customer, which ends the subscription. Stripe keeps the
invoice records it must keep by law.
