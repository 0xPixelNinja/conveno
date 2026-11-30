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

In scope (the relay and its cryptography are unreleased, so reports about them describe the code
on `main`, not a shipped version; peek and its redaction are shipped):

- **Cryptography.** Device keys, pairing, sealed envelopes, signatures and the device list
  (`packages/crypto`).
- **The relay.** Anything that lets the relay, or someone who reaches it, read, forge, replay or reorder
  message content, or learn more than account ids, device ids, timestamps and message sizes.
- **Credential handling.** Any path where Conveno reads, stores, logs or forwards a provider login
  token or credential file, or where a secret escapes redaction in `peek`.
- **Prompt injection between agents.** Ways a message from one session can be made to act as an
  instruction from the user, or to trigger spawn, peek or an approval without the owner's consent.
- **The permission relay** (experimental, off by default; see the threat model below). Any way for
  one agent to approve another agent's tool call that the person did not turn on, that the
  deny-list should have kept local, or that someone other than the bound orchestrator can do.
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

## Permission relay: threat model (experimental)

The relay lets one agent, the orchestrator, answer the tool permission prompt of another agent, a
worker. That is a person's decision handed to a model, so it is **experimental**, **off by
default**, and opt-in for one session at a time. Everything below describes `conveno permissions
relay on`; with it off, nothing in this section is reachable. Tickets for questions (`ask`,
`answer`) are a different feature and never approve anything.

### What it does

When Claude Code or Codex is about to ask the user for permission, the `PermissionRequest` hook
that `conveno permissions relay on` (or `conveno init --with-permission-relay`) installed asks the daemon. If the relay is on for that session and the call
passes the deny-list, the daemon opens a ticket for the orchestrator that was bound when the relay
was turned on. The hook waits about 80 seconds for `allow` or `deny` and prints it as the CLI's
decision. In every other case it prints nothing and the CLI shows its own prompt to the person. The
relay never approves by itself: no answer, a late answer, an error, a cancelled or expired ticket,
a stopped daemon and a crashed hook all end in the CLI's own prompt.

### Who and what is trusted

| Party | Trusted to |
|---|---|
| The person | Turn the relay on, for sessions they started with `conveno spawn` or `spawn_session`. |
| The orchestrator model | Decide `allow` or `deny` for calls that passed the deny-list. Not trusted with anything on the deny-list. |
| The worker model | Nothing. It is the party being supervised. Its request text is checked and rebuilt by the daemon. |
| The daemon | Enforce who may enable, ask and answer. It is a local process of the same user. |
| The CLI's hook system | Run the hook and treat no output as no decision. |

### Decisions

- **Opt-in, per session, never by default.** `conveno permissions relay on <session>` is the only
  way to turn it on. It is stored per session id, so a session that registers again starts with it
  off, and forgetting a session clears it. The default `conveno init` does not install the hook; installing it turns nothing on.
- **Never for a session a person drives.** The daemon refuses to turn it on for a session that
  Conveno did not start (`conveno spawn`, `spawn_session`), and ignores a request from one.
- **Agents cannot enable it, ask for it for themselves, or answer their own tickets.** The methods
  that switch it need a `cli` connection, which no MCP tool uses. A ticket cannot be answered by
  the session that asked it.
- **Bound to one orchestrator.** Turning it on records the session that holds the orchestrator role
  at that moment. Only that session can answer the worker's permission tickets, and they are
  addressed to it by id. An agent that calls `orchestrate` later does not receive them and cannot
  answer them. If the bound session goes offline, requests stay local.
- **A deny-list that always stays local.** The call stays with the CLI's own prompt when it: has
  no repo to stay in; names a working folder or file outside the repo, or the home folder; is an
  MCP tool or any tool other than a shell command or a file edit; uses the network (`curl`, `wget`,
  `ssh`, `git push` and other git remote commands, package installs and `npx`, `gh`, `docker`, URLs);
  touches credentials or agent settings (`.env`, `.ssh`, `.aws`, `.npmrc`, key and certificate
  files, `.claude`, `.codex`, `.cursor`, `.conveno`, `.git/hooks`, `.git/config`) or mentions a
  secret word (`token`, `password`, `api_key`, `authorization`) in the command; asks for elevated
  rights; runs inline code (`bash -c`, `node -e`); or uses `$`, backticks, `eval`, `source` or a pipe
  into a shell, which hide what runs. Edits need every file named. The daemon applies it, not only
  the hook, so a changed hook cannot widen it.
- **Fail closed in the right direction.** There is no code path in which a timeout, an error or a
  missing answer approves. The hook cancels its ticket when it gives up, and a permission ticket
  expires after 5 minutes, so a late answer is refused and cannot be taken for the answer to a later
  prompt. Only `allow` and `deny` are accepted as answers; anything else is an error to the
  answerer. The printed output carries only the decision (and a fixed reason on deny), never
  `updatedInput`, `updatedPermissions` or `interrupt`.
- **The ticket text is built by the daemon**, one line per field, with control characters removed,
  and framed to the orchestrator as a message from another session, not from the user.
- **Limits.** At most 5 open permission tickets per session and 50 open tickets of any kind.

### What it does not protect against

- **The deny-list is a text check, not a sandbox.** It cannot know what `pnpm test`, `make` or a
  script in the repo does. An allowed command can run any code the repo, or the worker earlier
  wrote into the repo, contains, and so use the network or read credentials. If you would not let
  the worker run it unattended, do not turn the relay on for that worker.
- **A confused orchestrator.** The orchestrator model reads text from the repo, the web and other
  agents, and can be talked into answering `allow`. The relay narrows what it can allow; it does not
  make its judgment reliable. The tool description tells it to answer only what it would run itself
  and to stay silent when unsure, which leaves the decision with the person.
- **A process that can read the daemon token.** The token is the only boundary of the daemon
  socket, and the `cli` connection kind is a claim made in the handshake. An agent that can run
  shell commands as you can read the token and answer a ticket as "the person", with
  `conveno answer` or directly. It could already do much worse, but do not allow-list `conveno`
  commands for a worker, and treat a worker's shell access as the real boundary. The relay does not
  change this; it does not defend against it either. Binding sessions to their connection is planned.
- **Command text leaves the worker's CLI.** The tool, command and file names of an allowed call go
  to the orchestrator, which may run on another provider. They are not redacted (`@conveno/redact` is
  not implemented yet); the secret-word rule keeps the obvious cases local.
- **A CLI that does not apply a decision as documented**, or one whose hook runs before its own
  rules. See the next section.

### CLIs

| CLI | Result |
|---|---|
| Claude Code | Supported. `PermissionRequest` runs when Claude Code is about to ask; its output decides, and no output leaves the prompt. A hook cannot approve what a deny rule refuses (unless a mod overrides the rule). https://code.claude.com/docs/en/hooks#permissionrequest-decision-control and https://code.claude.com/docs/en/permissions |
| Codex | Supported. `PermissionRequest` runs when Codex is about to ask for approval, and when several hooks answer, a `deny` wins. https://developers.openai.com/codex/hooks |
| Copilot CLI | Skipped. `permissionRequest` fires before the rules engine, session approvals and auto-allow, and an allow short-circuits them, so the relay would send calls to the orchestrator that a rule already decides and could override a deny. https://docs.github.com/en/copilot/reference/hooks-configuration |
| Cursor | Skipped. `preToolUse` fires for every tool call, not only when a prompt would show, `ask` is not enforced for it, and a crash, timeout or invalid output blocks the call. https://cursor.com/docs/hooks |
| Grok, OpenCode and others | Skipped. No permission hook Conveno can rely on. |

### Turning it off

`conveno permissions relay off` switches every session off. `conveno uninstall` removes the hooks.
Deleting the `PermissionRequest` entry from the CLI's own config does the same for one CLI.

## What the account server stores

The local mesh never contacts it. The account server exists only for Conveno Pro, and it holds
the least it needs to sign people in and bill them. It runs on Cloudflare Workers with a D1
database. The tables are in `packages/account-web/migrations`.

Stored per user:

- **Sign-in.** The user id, the name and email GitHub returns, the GitHub account id, and the avatar
  URL. The GitHub access and refresh tokens are not stored: a Better Auth hook blanks them before
  the account row is written (migration `0003` cleared older ones). Passkeys keep the
  public key, credential id, counter and device type, never a private key. For each browser
  session, whether it signed in with GitHub or with a passkey, and which one.
- **Sessions.** One row per sign-in, with the session token, expiry, IP address and user agent. The
  CLI's refresh token is such a session token. Deleting a session (`conveno logout`, sign out)
  ends it at once.
- **Access-token signing keys.** An Ed25519 key pair. The private key is encrypted with
  `BETTER_AUTH_SECRET`. Access tokens carry only the user id, the plan and, once the CLI has bound
its login to a relay device, that device id.
- **Billing.** The Stripe customer id, subscription id, status, trial end, period end, price lookup
  key and the time of the last failed payment. No card data ever reaches Conveno: it stays with
  Stripe. Conveno gives Stripe the email address so receipts reach the user.
- **Devices.** The name, platform and last-seen time of each paired device. The relay agent owns
  this table; message content and device keys are not stored here.
- **Relay device bindings.** Which session (login) belongs to which relay device id, deleted with
  that session, and the device ids the relay reported revoked from the device list, kept while the
  account exists (or until the owner resets the devices) so a revoked device cannot sign in again
  under the same id.
- **Webhook ledger.** Stripe event ids and types, to ignore a repeated delivery.
- **Email queue and last sign-in.** Emails the account server sends (the subscription
  confirmation, the yearly renewal reminder, notices of price or terms changes, the warning before
  an inactive account is deleted) go through Resend. The queue holds the user id, the kind, a few
  dates and, for a change notice, its text; never the address, which is read from the user row when
  the email is sent. Sent and failed rows are deleted after 90 days. A separate row keeps the time
  of the last sign-in, so an account with no sign-in for 24 months can be warned at 23 months and
  deleted. Resend receives the address and the email text.

The Worker's logs hold event ids and error names. They never hold a token, an email address, or a
request or webhook body.

Deleting the account on `/account` deletes the sign-in, sessions, passkeys, devices, relay device
bindings and revoked ids, queued emails, the last-sign-in row and billing rows, and deletes the user's Stripe customer, which ends the subscription. Stripe keeps the
invoice records it must keep by law. The steps run in this order, each safe to repeat: delete the
Stripe customer (one Stripe no longer has counts as deleted), so an account that survives a later
failure is not billed; have the relay delete everything it holds for the account (device list,
queued envelopes, key bindings), over the same service binding as reset devices; delete our rows;
delete the user; then have the relay delete the account once more. A failure stops it, and the
page says exactly which steps were done; the next try finishes it. Without the relay binding
nothing is done. The relay keeps only a marker for the account id that refuses every later
connection, since an access token issued before the deletion stays valid for up to 15 minutes. If
a deletion stops after the relay step, the account still exists and its devices are refused; a
reset devices (below) lifts the marker, so the owner can always recover. A reset that ran during
the deletion cannot leave the marker lifted: the deletion's last step puts it back, and a reset
checks after it reached the relay that the account still exists, and puts the marker back if not.
Deleting the account needs a GitHub sign-in in the browser from the last 5 minutes (below). The
inactive-account rule deletes an account with the same code.

### GitHub is the account's root of trust

The account's sensitive actions (reset devices, adding or deleting a passkey, deleting the
account) need a browser session that signed in with GitHub in the last 5 minutes. A passkey is a
convenience sign-in: it signs the owner in, but never counts for these, so a thief who added a
passkey to a stolen session cannot use it to reset the devices, remove the owner's passkeys or add
more. A device's CLI login (a Bearer token) never counts either. How each session signed in is
recorded when the session is created (`session_signin`); a session without a record counts as
neither.

The Worker serves only the Better Auth endpoints its pages and the CLI call: the GitHub callback,
passkey sign-in and registration, the device code flow, `/token`, `/jwks` and sign-out. Every
other endpoint Better Auth defines (listing, renaming and deleting passkeys, listing and revoking
sessions, linking accounts, updating the user) answers 404, so a session token alone, such as a
stolen CLI login, reaches none of them. A test walks Better Auth's endpoint list and checks this.
Passkeys are deleted only through the account page, which applies the rules below.

## Relay threat model

The relay (Conveno Pro) connects the sessions of one person's machines. The parties are the owner's
devices (each a daemon with its own keys), the relay (a Cloudflare Worker and Durable Object at
`relay.conveno.dev`), and the account service (`api.conveno.dev`), which signs in the owner and
issues the access tokens the relay checks. The construction is in `packages/protocol/PROTOCOL.md`
section 7.

### What holds against a malicious relay or account service

Confidentiality and integrity of content hold even if the relay and the account service are both
compromised. Every message travels in an envelope sealed with HPKE (RFC 9180) auth mode to one
device's X25519 key and signed with the sender's Ed25519 key. Neither service holds a device's
secret keys, so neither can read an envelope, forge one, or alter or redirect one. Neither can add a
device to your list: a new device is only added after you type each device's 8-digit code into the
other one (an attacker in the middle has one chance in 10^8 per attempt), and every entry of the
list is signed by a device already in it.

What the relay sees: the account id; each device's id, public keys and name (the device list is
stored at the relay, signed, so the relay can check it); which device sends to which and when;
envelope ids, sizes and timestamps and the list head each envelope was sent under; when devices
connect; IP addresses as any web server does (not stored). During pairing it sees both devices'
public keys and nonces.

What the relay cannot see: session names, CLIs, repositories, paths, status texts, message kinds or
text, or which session talks to which. All of that is inside the sealed envelopes.

### Revocation depends on the services being up and honest

The relay orders the device list. It stores the account's list and accepts a new version only if
it verifies, extends the stored version entry for entry (the first entry is fixed), and comes from
an active member. So there is one history, in the order the relay accepted it, and no device can
publish a list that leaves out a revocation already stored. The relay checks who publishes and that
the list extends the stored one before it verifies any signature, and then verifies only the new
entries, so a flood of junk lists costs it little. Devices adopt a list only from the relay, and
only one that extends their own. This is the model of Keybase's sigchain with the server as the
sequencer, and of WhatsApp's linked devices, where the server enforces revocation.

The relay sends the list only to its active members. Any other device of the account, such as one
being paired, gets only the list's head and length, which is what it needs to check the list its
inviter hands it. A device id that is in the list must prove, in its hello, the key the list gives
it; only an id outside the list is bound to the first key that proves it, and that binding gives
it nothing but the head and pairing messages.

Revoking a device (`conveno devices revoke <name>`) appends a signed revocation and publishes it.
Once the relay accepts it, the relay closes the revoked device's connection, drops what it queued
and what waits for it, and refuses its id from then on, whatever key or token it presents. The
relay then tells the account service, which deletes every session bound to that device id and
refuses to bind the id again. That call is server to server, over a Cloudflare service binding to
a named entrypoint of the account Worker (`RelayHooks`), which is not reachable from the internet
([service bindings](https://developers.cloudflare.com/workers/runtime-apis/bindings/service-bindings/),
[RPC entrypoints](https://developers.cloudflare.com/workers/runtime-apis/bindings/service-bindings/rpc/)).
The relay keeps the revoked ids until the call succeeds and retries every minute. There is no
revoke a user or a device can call on the account service: a revocation exists only as a signed
entry in the device list. Access tokens carry the device id (`did`) they were bound to at login,
and the relay accepts a connection only for that id.

How fast this takes effect depends on both services being up and honest. An honest relay enforces
the revocation at once. A relay that is down delays it; a malicious relay can ignore it and keep
serving the revoked device. The account service is told as soon as it answers, and an access token
already issued stays valid until it expires (at most 15 minutes), though the relay refuses it.
In every case, your other devices stop encrypting to the revoked device and stop accepting its
envelopes as soon as they adopt the list with the revocation.

### A lying relay is detected

A malicious relay could show different devices different lists (a split view), for example to hide
a revocation from one of them. Every envelope carries, inside its signed header, the head hash and
length of the sender's list. A device checks it against its own list: it must be the same list or
a prefix of it. If not, the device raises a conflict. Devices also fetch the relay's head on every
connect, and a relay list that is not an extension of the device's own is a conflict too. During a
conflict the device sends nothing to other devices and accepts nothing from them, and
`conveno devices` and `conveno relay status` warn loudly and exit 1, with the heads involved. To
recover, the owner runs `conveno devices` on a device that is a member of the relay's list and not
in conflict, checks that it lists only devices they recognise, and types its full head on the
device in conflict (`conveno devices accept <head>`). Detection needs the two devices to exchange
an envelope, which they do when either connects or its sessions change.

### Reset devices: the owner's way back

If no device the owner trusts is left in the list, the owner resets the devices on `/account`. It
needs a GitHub sign-in in the browser from the last 5 minutes (above); a passkey sign-in or a
device's CLI login cannot do it. In one database batch the account service deletes every other session of the
account, bound to a device or not (so a stolen laptop's browser or CLI login ends too), deletes
every pending or approved `conveno login` code (an approved one would otherwise still become a
session when its terminal polls), unbinds the session that ran the reset from any device (it gets
no relay token until it binds a new one), forgets the revoked ids, and adds one to the account's
relay epoch. Every access token carries the epoch it was issued under (claim `rep`). The account
service then calls the relay over a second service binding (`AccountAdmin`, also not reachable
from the internet) with the new epoch; if that call fails, the page says the sign-ins ended but
the relay was not reset, and another reset repeats both steps with a higher epoch. The relay forgets the device list, the queues and the key
bindings, disconnects every device, and from then on refuses every token with an older epoch,
however its request was timed against the reset; no clock is involved. It also refuses a token
whose `iat` is not later than the second of the reset, so signing in again takes at least a
second, which a real sign-in always does. The relay answers with the time of the reset by its own
clock; the account service records it and ignores any revocation report for a list the relay
stored before it, including one already on its way while the reset ran, so a thief's revocation
cannot keep the owner's device ids refused afterwards.

A thief who used a stolen session to add a passkey could sign in with it right after the reset,
before the owner deletes it, so the reset form lists every passkey to tick. The ticked passkeys
are deleted in the same batch as the sessions and login codes, before the epoch is counted, so
none can open a session the reset misses. A passkey sign-in that Better Auth was verifying while
the batch ran fails closed: when the sign-in creates its session, one statement records it only
if both the passkey and the new session still exist (the batch deletes every session created
before it, and the passkey for any after it); otherwise the session is deleted and the sign-in
refused. A `conveno login` exchanging its code while the batch ran is held to the same rule:
Better Auth consumes the code before it creates the session, so the account service reads the
code's account and relay epoch first, and keeps the new session only if it still exists and the
epoch has not moved; otherwise it deletes it and refuses the login. Deleting a passkey later, from the passkey list, is a smaller reset: with a fresh GitHub
sign-in, one batch deletes the passkey, every other session and every login code and adds one to
the relay epoch; then the account service tells the relay (`AccountAdmin.raiseEpoch`; the relay
closes the connections opened with an older token and refuses those tokens from then on). If the
relay cannot be told, the page says so and offers to tell it again; until then a connection
already open with an older token can last until the token expires, at most 15 minutes. A session
the passkey opened ends, and so do its relay connections; the device list stays, so the owner's
devices sign in again and reconnect without pairing. The page says so before and after. Every device then sees that the relay's list no longer holds it and
raises the conflict; the owner signs each device in again (`conveno login`, approved in the
browser), runs `conveno devices reset` on it, and pairs it again with the 8-digit codes. Someone
who takes over the account can do the same, so a stolen account becomes a loud outage of every
device, never quiet access to messages: a reset adds no device, and pairing still needs the codes
on two devices.

### What a stolen device gives

Its secret keys are in `<data dir>/device-key.json` (mode 0600 on macOS and Linux; on Windows an
ACL that grants only your user, set with `icacls` on a temporary file before it is renamed into
place). The temporary file is created inside a folder in the data directory that is itself
user-only, with an ACL its files inherit, so the keys never sit in a file with the data
directory's own, possibly broader, permissions. Whoever has them reads what is sent to that device
and can send as it until it is revoked.

A stolen device can race to revoke your other devices; whichever revocation the relay accepts
first wins, and from then on the other side is cut off. In an account with two devices, the thief
can sign a revocation of yours, and the relay accepts it: the thief's device is an active member.
The remedy is reset devices (above): it ends every login but the browser session you reset from,
and every login code, including any the thief holds; the relay forgets the list and refuses the
thief's old tokens by their epoch; you delete any passkey you did not add; and you pair your own
devices again. With three or more devices,
revoke the stolen one from any remaining device first. Revocation does not reach back to messages
the device already received; there is no forward secrecy for a device's long-term key.

### Known limits

- Metadata is minimised, not hidden. The relay sees device names and the list structure.
- No post-compromise security beyond revocation.
- Revocation and split-view detection rely on the relay as described above; a relay that refuses
  service, or that keeps a revoked device connected while never showing your devices a later list,
  is noticed only when two of your devices compare heads (through an envelope or by eye).
- The account service does not read the device list. Anyone who can sign in to your account can
  bind a new device id, but that id is not in the list, so it gets only the list's head; it cannot
  end another device's login or revoke it. Membership changes only through the list at the relay.
  Such a person can reset the devices (see above), which signs every device out and makes the
  owner pair them again: a visible denial of service, not access.
- If a stolen device also holds a browser signed in to GitHub, the thief can sign in to the account
  and reset the devices. End the GitHub sessions too.
- The account's plan is checked when a device connects and again when its 15-minute token expires,
  not in between.
- Denial of service by a device of your own account is limited, not prevented: each device may
  queue at most 100 envelopes and 8 MiB for another, and only active members of the list may send.

Cryptographic choices, with references: HPKE (RFC 9180) auth mode with DHKEM(X25519, HKDF-SHA256),
HKDF-SHA256 and ChaCha20Poly1305, verified against the RFC 9180 test vectors; Ed25519 (RFC 8032) with
strict encodings; X25519 (RFC 7748); the SAS exchange follows ZRTP (RFC 6189 section 4.4.1); access
tokens are JWTs (RFC 7519) checked against a JWKS (RFC 7517), with the algorithm pinned to EdDSA, a
required `kid`, and explicit typing (RFC 8725 sections 2.1, 3.1 and 3.11). The device list is a
signed hash chain in the style of a Keybase sigchain, ordered by the relay; split views are
detected by gossiping the list head, as Certificate Transparency clients gossip tree heads
(RFC 6962). All primitives come from the audited @noble libraries; the HPKE construction is also
cross-checked against hpke-js in tests.
