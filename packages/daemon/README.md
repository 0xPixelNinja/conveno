# @conveno/daemon

`convenod`: the local daemon. It serves the Conveno IPC protocol (JSON-RPC 2.0 over NDJSON) on a
Unix socket or Windows named pipe, stores sessions and messages in SQLite, and tracks which sessions
are alive. All rules (naming, liveness, orchestrator, mailbox) come from `@conveno/core`.

This is a private workspace package. `@conveno/cli` bundles it and ships it as `dist/daemon.js`.

## API

```ts
startDaemon(opts: {
  dataDir: string;
  socketPath?: string;                 // default: defaultSocketPath() from protocol
  idleExitMs?: number;                 // default 10 min; Infinity disables
  now?: () => Date;
  isAlive?: (pid: number) => boolean;  // default: process.kill(pid, 0), EPERM counts as alive
  sweepIntervalMs?: number;            // default 15 s
  onIdleExit?: () => void;
  pathExists?: (path: string) => boolean; // default: existsSync; for the missing-folder rule
}): Promise<{ socketPath: string; close(): Promise<void>; sweep(): void }>
```

`sweep()` runs one liveness and idle check immediately; tests use it with a fake clock.
The daemon entry (`src/bin.ts`, shipped as `dist/daemon.js` inside `@conveno/cli`) reads the data directory from core's `dataDir()` and exits on
SIGINT or SIGTERM after closing cleanly.

## Behaviour

- Auth: a random 32-byte token is written to `<data>/daemon.token` on first start (mode 0600; on
  Windows the file inherits the per-user data directory ACL, no explicit ACL is set). The token never
  crosses the socket. The handshake is mutual: `hello` carries the client's nonce and returns an
  HMAC proof of it plus a challenge; the client answers with `auth` and an HMAC proof of the
  challenge. Every other method returns `-32001` until `auth` succeeds. A wrong proof gets `-32001`
  and the connection is closed, as does a connection that has not finished within 5 s. A protocol
  version other than `conveno/1` gets `-32005`.
- Storage: `<data>/conveno.db` through `node:sqlite`, WAL mode, schema tracked in a `migrations` table.
- Single instance: `<data>/daemon.lock` holds the pid and socket path of the owner. A lock is stale
  unless its pid is alive and the socket recorded in the lock answers (or the lock is under 5 s old). On POSIX a leftover socket file is removed only when nothing answers on it.
- Shutdown: `daemon.shutdown` replies `{ ok: true }`, then stops listening, closes the store, removes the socket (POSIX) and the lock file, and exits 0. `conveno daemon stop` uses it.
- Log: unexpected errors, with their stacks, go to `<data>/logs/daemon.log` (mode 0600). At 1 MiB the file moves to `daemon.log.1`, replacing the older one. Request parameters are never logged. The reply to the client names this path.
- Start log: a client that starts the daemon sends its stdout and stderr to `<data>/logs/daemon-start.log`, truncated at each start. It catches what the daemon prints before its own log is open, such as a crash at startup, and a failed start shows its last lines.
- Hook lookup: `session.byHost` takes the hook's host pid and returns the one online session whose `hostPid` equals it. No walking to ancestors; none or two matches give `null`.
- Liveness: every 15 s sessions with no heartbeat for 45 s, or whose `hostPid` (the CLI hosting the MCP server) is gone, go `offline`.
  The orchestrator role is vacated, never passed on. After a daemon restart each session gets a full
  window to heartbeat again. A heartbeat from an offline session brings it back if its host process
  lives and its name is free; otherwise it must register again.
- Limits: a recipient may hold 1000 unread messages (`-32004` beyond that). One `message.inbox` or
  `message.deliver` response carries at most about 900 KB of messages; the rest stay unread for the
  next call.
- Pruning: the sweep deletes an offline session, with its mailbox, by these rules in order. (1) A
  session with unread (queued) messages is kept for 7 days offline, so mail sent to a closed session
  survives a weekend; after that it and its mail are deleted. (2) A session replaced by a newer live
  session with the same name, CLI and repo is deleted 5 minutes after it went offline. It cannot come
  back, because a heartbeat is refused while another live session holds its name. (3) Any other
  offline session is deleted after 24 hours: it returns only while its host process lives, and a new
  run of the CLI registers as a new session. (4) An offline session whose recorded working directory, or
  repository root when it has one, has been missing from disk for 5 minutes is deleted, unless it
  has unread messages (rule 1 applies instead) or its host process still runs (it can come back
  with a heartbeat). The grace keeps a briefly unmounted drive or share from wiping its sessions. This clears the sessions of deleted temp repos and old checkouts. Online
  sessions are never deleted.
- Forget: `session.forget` removes offline sessions on request (`conveno forget`), by id, by name or
  `*` glob, and by how long ago they were last seen. It never removes an online session and reports
  those it skipped. A removed session's mailbox goes with it in one transaction; messages it sent to
  others stay. `dryRun` reports without changing anything.
- Status text is reduced to one line: control characters become spaces and whitespace collapses.
- Clients cannot send `system` messages, and `conveno`, `orchestrator`, `system` and `user` are
  reserved session names. Binding a session to the connection that registered it is planned.
- Idle exit: after `idleExitMs` with no online sessions.
- `session.unregister` marks the session offline (the row stays so old messages keep their sender).
- `session.list` `repo` matches the repo root path or its basename.
- Peek: `session.peek` reads the last turns of another session's transcript on this machine through
  the adapter's `transcript` reader (`transcripts` option; `convenod` wires Claude Code, Codex,
  OpenCode, Copilot and Grok, and Cursor and Antigravity answer "not supported"). The daemon redacts
  every turn with `@conveno/redact`, cuts each to 4000 characters, fits the newest turns in
  `maxChars`, and writes a line to `logs/daemon.log` for each peek, refusal and miss (never the
  text). `session.setPeekable` is the owner's switch (stored per session, default on) and
  `session.setCliInfo` stores the CLI session id and transcript path a hook reports, matched by
  host pid like `session.byHost`. Migration `005_peek_metadata` adds the three columns.
- `spawn.*` and `peek.request` return `-32601` because they are not implemented yet. Starting sessions (`conveno spawn`) does not go through the daemon; see `packages/protocol/PROTOCOL.md` section 6.6.

- Tickets: `ticket.create`, `ticket.answer`, `ticket.list` and `ticket.cancel` route a worker's question to the orchestrator (or a named session) and the answer back. They live in the `tickets` table (migration `006_tickets`) and survive a restart. A question expires after 24 hours and tells the asker; the sweep does it. Forgetting a session deletes the tickets it asked and closes those addressed to it. `permission.relay` and `permission.request` are the experimental permission relay; its state is the `permission_relay` table. Both are in `packages/protocol/PROTOCOL.md` sections 5, 6.4.1 and 6.8.
- `spawn.*` and `peek.*` return `-32601` because they are not implemented yet. Starting sessions (`conveno spawn`) does not go through the daemon; see `packages/protocol/PROTOCOL.md` section 6.6.

Known gap, planned: there is no socket backpressure. A client that stops reading can make the
daemon buffer its pending writes in memory.

No runtime dependencies beyond `protocol` and `core`.

## Relay client

`src/relay/` connects this machine to the owner's other machines through the relay (Conveno Pro).
`server.ts` only wires it in: remote sessions are added to `session.list`, `message.send` falls back
to them when no local session matches, and `relay.status` and `devices.*` are answered by it.

- It connects only when this device is paired (or a pairing runs) and `account.json` holds a Pro
  login. The access token comes from `currentAccessToken` in `@conveno/core`, which renews it when
  it is about to expire; only then is the account server contacted. When the relay closes the
  connection at the token's expiry, the next attempt uses a renewed token. Otherwise
  `relay.status` says why the relay is off, from the stored token alone.
- Files: `device-key.json` (this device's Ed25519 and X25519 secret keys, written when it first pairs or connects, mode 0600; on Windows an
  ACL that grants only the current user, set with `icacls` from System32 on a temporary file before it
  is renamed into place; the temporary file is created in `.key-staging`, a folder that is itself
  user-only and passes that ACL on, so the keys are never in a file with broader access; a key file
  from before that is fixed once, recorded by `device-key.json.acl`) and
  `relay.db` with its `-wal` and `-shm` files (mode 0600: the signed device list, an unresolved
  conflict about it, this device's name, the ids of envelopes already accepted, messages waiting
  for their sender's session list, and the local alias ids of remote sessions). The relay device id is
  separate from the session store's. Deleting both files (with the daemon stopped) gives the machine
  a new identity, which is how a revoked machine can be paired again.
- Before it first connects, it binds the Pro login to this device id at the account service, so
  the access token carries it as `did`. It reconnects with exponential backoff up to 60 seconds, and
  waits 60 seconds after an authentication error. When the relay says the list revokes this device,
  it stops.
- The relay sends its device list on every connect. The daemon adopts it only if it extends its
  own; otherwise, or when another device's envelope was sent under a list that does not fit this
  one, it records a conflict, sends nothing to other devices and accepts nothing from them until
  the owner runs `conveno devices accept <head>`. A relay list that leaves this device out (the
  relay sends such a device only the head) or no list at all (after the owner reset the devices)
  is a conflict too, which only `conveno devices reset` and pairing again end. Pairing and
  revocation count only once the relay accepted the new list. The relay, not the daemon, tells the
  account service about a revocation.
- An envelope's id is recorded as seen in the same `relay.db` transaction as the message it holds,
  and is checked against the seen ids before its signature, so a replay costs no signature check.
- Sessions on other devices are listed as `<device>:<session>` with a local alias id, so they never
  collide with local sessions. A message from another device is delivered only from a session that
  device publishes. Bounces are accepted only for message ids this daemon sent (kept 24 hours). An
  envelope is acknowledged to the relay only after it is handled; a message that arrives before its
  sender's session list is stored in `relay.db` (up to 50 per device, for 2 minutes) first.
- `startDaemon({ relay: false })` disables it; tests pass `relay: { connect, accessToken }` to use
  an in-memory relay (`src/relay/test-relay.ts`).

