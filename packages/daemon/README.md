# @conveno/daemon

`convenod`: the local daemon. It serves the Conveno IPC protocol (JSON-RPC 2.0 over NDJSON) on a
Unix socket or Windows named pipe, stores sessions and messages in SQLite, and tracks which sessions
are alive. All rules (naming, liveness, mailbox) come from `@conveno/core`.

This is a private workspace package. `@conveno/cli` bundles it and ships it as `dist/daemon.js`.

## API

```ts
startDaemon(opts: {
  dataDir: string;
  socketPath?: string;                 // default: defaultSocketPath() from protocol
  now?: () => Date;
  isAlive?: (pid: number) => boolean;  // default: process.kill(pid, 0), EPERM counts as alive
  sweepIntervalMs?: number;            // default 15 s
  pathExists?: (path: string) => boolean; // default: existsSync; for the missing-folder rule
}): Promise<{ socketPath: string; close(): Promise<void>; sweep(): void }>
```

`sweep()` runs one liveness check immediately; tests use it with a fake clock.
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
- Hook lookup: `session.byHost` takes the hook's host pid and returns the one online session whose `hostPid` equals it, narrowed by `cwd` and `nativeId` when given. No walking to ancestors; none or two matches give `null`.
- Liveness: every 15 s a session with no heartbeat for 45 s becomes away (`awaySince`), which changes
  nothing else: it keeps its mail, questions to the person and permission requests. Away
  for 10 minutes while its host runs, it counts as closed (`offline`), still with nothing else
  changing. A session whose `hostPid` (the CLI hosting the MCP server) is gone goes `offline` at once:
  its permission requests end, its questions go and its done watchers are told. Any call or heartbeat
  brings an away or closed session back with its id (a taken name is replaced). After a daemon
  restart, and after a sleep or clock step (wall and monotonic clocks disagree between sweeps), every
  session gets a full window to heartbeat again.
- Identity: `session.register` adopts an existing row instead of making a new one when `resume`
  (or the same host process) matches it, so an MCP reconnect, `--resume` or a reopened window keeps
  the id, name and mail. A merged or replaced id stays an alias for 7 days.
- Helpers: a helper is a background session driven over ACP (`helper` on the session view). Its
  starter is the session that started it (`startedBy`), fixed for life; a merge of the starter
  moves it to the survivor. When a helper goes idle, the daemon posts one short "finished" note
  from the helper to its starter and keeps the whole last answer for the dashboard
  (`helper.lastAnswer`). `helper.stop` stops a helper: a session may stop only helpers it started,
  the person any helper on this computer. A helper whose starter is closed is stopped when it is idle.
- Limits: a recipient may hold 1000 unread messages (`-32004` beyond that). One `message.inbox` or
  `message.deliver` response carries at most about 900 KB of messages; the rest stay unread for the
  next call.
- Offline cleanup: an offline session is kept 7 days when it has unread mail, 24 hours when it has none, and 5 minutes when a newer live session took its name
  in the same CLI and repo (its unread mail moves to that one first). Nothing is wiped at start.
  Open questions (`needs`) and done watches are kept in the store across a restart.
  `session.list` returns open sessions (away ones included); `includeOffline` also returns closed ones.
- Status text is reduced to one line: control characters become spaces and whitespace collapses.
- Clients cannot send `system` messages, and `conveno`, `lead`, `orchestrator`, `you`,
  `system` and `user` are reserved session names. Binding a session to the connection that registered it is planned.
- No idle exit: the daemon runs until `daemon.shutdown`, a signal or a crash. The CLI sets it to start at login
  (`conveno setup`, `conveno daemon start`).
- `session.unregister` marks the session offline (the row stays so old messages keep their sender).
- `session.list` `repo` matches the repo root path or its basename.
- `spawn.*` is not served by the daemon. Starting sessions (`conveno spawn`) does not go through it; see `packages/protocol/PROTOCOL.md` section 5.6.

Known gap, planned: there is no socket backpressure. A client that stops reading can make the
daemon buffer its pending writes in memory.

No runtime dependencies beyond `protocol` and `core`.

## Relay client

`src/relay/` connects this computer to the owner's other computers through the relay.
`server.ts` only wires it in: remote sessions are added to `session.list`, `message.send` falls back
to them when no local session matches, and `relay.status` and `devices.*` are answered by it.

- It connects only when this device is linked (or a link is in progress) and `account.json` holds a
  login. Any plan connects: the relay turns a new device away (`device_limit`) once the plan's
  limit is reached (2 computers on the free plan), and the daemon then looks for a fresh token
  every few minutes, since a plan bought meanwhile shows only in a new one. A linked computer that the relay pauses (Pro ended, and it is not among the most recently used) reports the same state. The access token comes from `currentAccessToken` in `@conveno/core`, which renews it when
  it is about to expire; only then is the account server contacted. When the relay closes the
  connection at the token's expiry, the next attempt uses a renewed token. Otherwise
  `relay.status` says why the relay is off, from the stored token alone.
- Files: `device-key.json` (this device's Ed25519 and X25519 secret keys, written when it first links or connects, mode 0600; on Windows an
  ACL that grants only the current user, set with `icacls` from System32 on a temporary file before it
  is renamed into place; the temporary file is created in `.key-staging`, a folder that is itself
  user-only and passes that ACL on, so the keys are never in a file with broader access; a key file
  from before that is fixed once, recorded by `device-key.json.acl`) and
  `relay.db` with its `-wal` and `-shm` files (mode 0600: the signed device list, an unresolved
  conflict about it, this device's name, the ids of envelopes already accepted, messages waiting
  for their sender's session list, and the local alias ids of remote sessions). The relay device id is
  separate from the session store's. Deleting both files (with the daemon stopped) gives the computer
  a new identity, which is how a revoked computer can be linked again.
- Before it first connects, it binds the login to this device id at the account service, so
  the access token carries it as `did`. It reconnects with exponential backoff up to 60 seconds, and
  waits 60 seconds after an authentication error. When the relay says the list revokes this device,
  it stops.
- The relay sends its device list on every connect. The daemon adopts it only if it extends its
  own; otherwise, or when another device's envelope was sent under a list that does not fit this
  one, it records a conflict, sends nothing to other devices and accepts nothing from them until
  the owner runs `conveno devices accept <head>`. A relay list that leaves this device out (the
  relay sends such a device only the head) or no list at all (after the owner reset the devices)
  is a conflict too, which only `conveno devices reset` and linking again end. Linking and
  revocation count only once the relay accepted the new list. The relay, not the daemon, tells the
  account service about a revocation.
- A computer added from the web (a passkey approver signs the add) is held for an hour: this daemon
  ignores its messages and shares nothing with it until the hour is over or someone picks Keep it.
- An envelope's id is recorded as seen in the same `relay.db` transaction as the message it holds,
  and is checked against the seen ids before its signature, so a replay costs no signature check.
- Sessions on other devices are listed as `<device>:<session>` with a local alias id, so they never
  collide with local sessions. A message from another device is delivered only from a session that
  device publishes. Bounces are accepted only for message ids this daemon sent (kept 24 hours). An
  envelope is acknowledged to the relay only after it is handled; a message that arrives before its
  sender's session list is stored in `relay.db` (up to 50 per device, for 2 minutes) first.
- `startDaemon({ relay: false })` disables it; tests pass `relay: { connect, accessToken }` to use
  an in-memory relay (`src/relay/test-relay.ts`).

