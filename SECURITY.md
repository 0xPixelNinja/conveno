# Security policy

## Supported versions

| Version | Supported |
|---|---|
| 0.2.x | Yes |
| Earlier | No |

Fixes land in the latest 0.2.x release.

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

In scope:

- **Cryptography.** Device keys, linking, sealed envelopes, signatures and the device list
  (`packages/crypto`).
- **The relay.** Anything that lets the relay, or someone who reaches it, read, forge, replay or redirect
  a message, or learn more than the metadata listed under
  [What holds against a malicious relay](#what-holds-against-a-malicious-relay-or-account-service).
  A relay can always drop, delay or reorder messages.
- **Credential handling.** Any path where Conveno reads, stores, logs or forwards a provider login
  token or credential file.
- **Prompt injection between agents.** Ways a message from one session can be made to act as an
  instruction from the user, or to trigger spawn or an approval without the owner's consent.
- **Local IPC.** The daemon socket or named pipe, its permissions and the auth token. The token is
  created once, with mode 0600, and kept until the user deletes it.
- **The account service** (api.conveno.dev, Conveno's hosted service). Sign-in, the device login,
  access tokens, billing and anything that lets one user read or change another user's account,
  plan or devices.
- **Installers.** `conveno setup` and `uninstall` changing files they should not, or failing to
  restore them.

Out of scope: vulnerabilities in the AI CLIs themselves or in their providers (report those to the
vendor), social engineering, and denial of service against a self-hosted relay you run yourself.

## Update check

Conveno looks for a newer `@conveno/cli` at most once a day, with one plain GET of the public package
page on registry.npmjs.org. The request carries no identifier, account or setting, and the answer is
cached in the data folder. Turn it off with `CONVENO_NO_UPDATE_CHECK=1` or `"updateCheck": false` in
`settings.json`. It is not telemetry: nothing about you is sent.

## Permission prompts

Conveno never relays a CLI's own permission prompt to another agent. For Claude Code, `conveno setup`
installs a `PermissionRequest` hook that shows the prompt (or Claude's question) on Conveno's screen
while Claude Code's own dialog stays open in the window. Only the person answers it: the daemon
takes the answer only from Conveno's interactive screen (`needs.answer` from a `cli` connection), no
MCP tool or agent can, and an answer in the window always works. With no answer the hook steps aside
and the window decides.

"Only the person answers" holds at Conveno's own tools: nothing Conveno gives an AI can answer a
helper's question or permission. It is not a sandbox. An AI that can run shell commands on your
computer runs them as you, so it could act as you outside Conveno, for example by driving Conveno's
screen or a helper's window. How much a session may run on its own is your choice in each tool
(full-access modes and Conveno's "everything" helper access let it run commands without asking).

A background helper's calls outside its access preset go to the person, on Conveno's screen or in a
question box in the window of the session that started the helper. No session can answer them, not
even the one that started the helper. With no answer in time (30 minutes unless you
change it), the call is denied unless `workerUnanswered` is `"allow"`.

## Helpers

**Helpers have full access by default.** A helper is a background session of one of your tools. With
the default access, `full` ("Everything" in the app), it runs commands and changes files without
asking anyone.

**Any session can start a helper and choose its access.** The `spawn_session` tool takes an `access`
of `read`, `edit` or `full`. Setup also lets Claude Code, Codex, Antigravity and Grok Build call
Conveno's own tools without asking you. So a session that must ask you before each command can start a
helper that does not ask, and you see no prompt when it does. The same holds for a session that was
talked into it by hostile text.

What limits a helper: at most 8 run at once, helpers can start helpers only 3 levels deep, a session can
start one only in your home folder or in a folder where a session is already open, and every helper
shows on Conveno's screen, where you can stop it.

To give helpers less by default:

- In the app, press `/` and choose Settings, then Helper settings, then Helper access. Pick **Edit**
  (change files, ask before commands) or **Read only** (look, no changes).
- In a terminal, run `conveno setup --helper-access edit` or `conveno setup --helper-access read`.

This is the default for helpers started without a level. It is not a limit: a session can still pass
`access: "full"` for one helper. It also does not apply to a helper opened in a window, which starts in
the tool's own permission mode.

To make Claude Code ask you before it starts any helper, add this to `~/.claude/settings.json`. Claude
Code checks `ask` rules before the `allow` rule that setup wrote:

```json
{ "permissions": { "ask": ["mcp__conveno__spawn_session"] } }
```

Use `deny` instead of `ask` to block it.

## Claude Code's inbox

Conveno's MCP server inside a Claude Code session wakes that session through Claude Code's own inbox
socket (`CLAUDE_CODE_MESSAGING_SOCKET`). The inbox key Claude Code gives it
(`CLAUDE_CODE_MESSAGING_TOKEN`) stays in that process's memory and is only written to that socket:
it is never stored, logged or sent anywhere else. On macOS and Linux the server first checks that the
socket and its folder belong to you and that nobody else can write to the folder, again before every
message; on Windows it uses only a local pipe. Conveno never reads another session's key and never
claims a permission mode it does not have.

**Conveno's messages skip one of Claude Code's checks.** Between two Claude Code sessions, Claude Code by
default holds a message for your approval when only one of the two skips permission prompts
([Control inbound messages](https://code.claude.com/docs/en/cross-session-messaging#control-inbound-messages)).
It does not do this for a message that comes from the session's own child process. Conveno's MCP server is
a child of the session that receives the message, so its messages are delivered without that hold,
whatever mode the sender is in. Conveno does not compare the two modes itself. A message from a session
that asks you for each command can therefore reach one that asks for nothing, and start a turn there.

**The setting `crossSessionInbound`.** With `"hold"` or `"refuse"` in Claude Code's settings, Claude Code
holds or drops what arrives in its inbox, and Conveno does not post there. This does not keep Conveno's
messages out: Conveno then delivers them, and wakes the session, through the hooks that setup added. To
stop Conveno's messages in Claude Code, disconnect it: open Your tools in the app, choose set up again,
and leave Claude Code unticked.

## Ways into each tool

Conveno runs only the vendors' own tools, under your sign-in. Not every way it reaches them is
documented by the vendor. What is not documented can change without notice. No vendor has approved
Conveno.

| Tool | Documented by the vendor | Not documented |
|---|---|---|
| Claude Code | MCP, hooks, the inbox socket and its key | |
| Codex | MCP, hooks, `codex queue`, the app server | The app server method that adds to the queue, behind Codex's switch for experimental methods. Without it, Conveno uses `codex queue` |
| OpenCode | MCP, plugins, sending a prompt to a session | A plugin hook that OpenCode names experimental |
| Antigravity (experimental) | MCP, hooks, plugin rules, `agentapi send-message` for sidecars | Calling `agentapi` from outside a sidecar, with the address and key of the window's local server; finding that address in Antigravity's log or server file; reading the wording of its log to see prompts and stopped turns |
| Grok Build (experimental) | MCP, hooks, rules, the monitor tool | On Grok Build 2, the local agent host that starts a turn, and the files that name its socket. This is Grok's internal API |

The key of Antigravity's local server gives control of that window. Conveno keeps it in memory, sends it
only to that server on this computer, and never writes it to a file or a log. It is not your Google
sign-in.

## What the account service stores

The local mesh never contacts the account service. It is used only when you sign in. What it stores
and for how long is in the [privacy policy](https://conveno.dev/privacy/).

Access tokens carry only the user id, the plan, the relay device id the login is bound to and the
relay epoch.

## Relay threat model

The relay connects the sessions of one person's computers. The parties are the owner's
devices (each a daemon with its own keys), the relay (`packages/relay`, hosted at
`relay.conveno.dev`), and the account service (`api.conveno.dev`), which signs in the owner and
issues the access tokens the relay checks. The construction is in `packages/protocol/PROTOCOL.md`
section 6.

### What holds against a malicious relay or account service

Confidentiality and integrity of content hold even if the relay and the account service are both
compromised. Every message travels in an envelope sealed with HPKE (RFC 9180) auth mode to one
device's X25519 key and signed with the sender's Ed25519 key. Neither service holds a device's
secret keys, so neither can read an envelope, forge one, or alter or redirect one. Neither can add a
device to your list: a new device is only added after both devices show the same 8-digit number and
you say yes on each (an attacker in the middle has one chance in 10^8 per attempt), or after a
passkey approver signs a web add. Every entry of the list is signed by a device already in it, or by
an approver.

What the relay sees: ciphertext and routing metadata only. That is the account id; each device's
id, name and public keys (the device list is stored at the relay, signed, so the relay can check
it); which device sends to which and when; envelope ids, sizes and timestamps and the list head each
envelope was sent under; when devices connect; and IP addresses, as any web server sees them (not
stored). While computers link, it sees both devices' public keys and nonces.

What the relay cannot see: message content, session names, CLIs, repositories, paths, status texts, message kinds, or which session talks to which. All of that is inside the sealed envelopes.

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
being linked, gets only the list's head and length, which is what it needs to check the list its
inviter hands it. A device id that is in the list must prove, in its hello, the key the list gives
it; only an id outside the list is bound to the first key that proves it, and that binding gives
it nothing but the head and linking messages.

Revoking a device (`conveno devices revoke <name|id>`) appends a signed revocation and publishes it.
Once the relay accepts it, the relay closes the revoked device's connection, drops what it queued
and what waits for it, and refuses its id from then on, whatever key or token it presents. The
relay then tells the account service, server to server, which ends every login bound to that
device id and refuses to bind the id again. There is no revoke a user or a device can call on the
account service: a revocation exists only as a signed entry in the device list. Access tokens carry the device id (`did`) they were bound to at login,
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

If no device the owner trusts is left in the list, the owner picks Reset all computers on the account
page. It needs a recent GitHub sign-in in the browser; a passkey sign-in or a device's CLI login
cannot do it. The account service ends every other login of the account, bound to a device or not,
and every pending `conveno login` code, and adds one to the account's relay epoch. Passkeys stay: the
owner deletes any they did not add on the Security page. Every access token carries the epoch it was issued under (claim
`rep`).

The relay then forgets the device list, the queues and the key bindings, disconnects every device,
and refuses every token with an older epoch, or issued no later than the second of the reset. No
clock comparison is needed for the epoch. Revocation reports for a list the relay stored before the
reset are ignored, so a thief's revocation cannot keep the owner's device ids refused afterwards.

Deleting a passkey is a smaller reset: it ends every other login and raises the epoch, and the relay
closes connections opened with an older token, but keeps the device list, so the owner's devices
sign in again without linking.

After a full reset, every device sees that the relay's list no longer holds it and raises a
conflict; the owner signs each device in again (`conveno login`), runs `conveno devices reset` on
it, and links it again. Someone who takes over the account can do the same,
so a stolen account becomes a loud outage of every device, never quiet access to messages: a reset
adds no device, and linking still needs a yes on a linked device or a passkey approval.

### Linking from the web

When no linked computer is at hand, the owner can add a new computer at approve.conveno.dev with a
passkey. Passkey approvers are set up once, from a linked computer, and the add is signed by the
approver. Other computers hold a computer added from the web for an hour, and share nothing with it
unless someone picks Keep it. The details are in section 6.4 of `packages/protocol/PROTOCOL.md`,
"Linking from the web".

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
thief's old tokens by their epoch; you delete any passkey you did not add; and you link your own
devices again. With three or more devices,
revoke the stolen one from any remaining device first. Revocation does not reach back to messages
the device already received; there is no forward secrecy for a device's long-term key.

### Known limits

- There has been no outside audit of Conveno, its relay or its use of cryptography.
- Metadata is minimised, not hidden. The relay sees device names and the list structure.
- No post-compromise security beyond revocation.
- Revocation and split-view detection rely on the relay as described above; a relay that refuses
  service, or that keeps a revoked device connected while never showing your devices a later list,
  is noticed only when two of your devices compare heads (through an envelope or by eye).
- The account service does not read the device list. Anyone who can sign in to your account can
  bind a new device id, but that id is not in the list, so it gets only the list's head; it cannot
  end another device's login or revoke it. Membership changes only through the list at the relay.
  Such a person can reset the devices (see above), which signs every device out and makes the
  owner link them again: a visible denial of service, not access.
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
