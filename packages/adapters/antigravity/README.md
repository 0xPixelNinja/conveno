# @conveno/adapter-antigravity

Conveno adapter for Google's Antigravity CLI (`agy`). Exports `antigravityAdapter` (also the default export), an `Adapter` from `@conveno/core`. Delivery tier: `next_turn`; in auto mode also end of turn; `live` (idle wake) while the Conveno daemon runs the window's relay. The `Stop` hook hands a window Conveno can reach from outside to the daemon itself (see "Quiet wake"); any other window hands it over with `conveno agy-relay`.

## What it configures

| Piece | Where | Content |
| --- | --- | --- |
| MCP server | `~/.gemini/config/mcp_config.json` | `mcpServers.conveno` with `command` and `args` (`[..., "mcp", "--cli", "antigravity"]`) |
| Permissions | `~/.gemini/antigravity-cli/settings.json` | `"mcp(conveno/*)"` added to `permissions.allow`, so the agent can call Conveno's tools without asking. On agy 1.5.8 or newer, setup also adds the exact rule for the relay command, with no question (see below) |
| Hooks | `~/.gemini/config/hooks.json` | One hook named `conveno` with `SessionStart`, `PreInvocation` and `Stop` command handlers, and `PreToolUse` (timeout 150) and `PostToolUse` (timeout 5) matcher groups for `ask_question`, running `<conveno command> hook antigravity <event>`, `timeout` 5 (seconds) |
| Plugin | `~/.gemini/config/plugins/conveno/plugin.json` and `rules/conveno.md` | An always-on rule telling the agent to start the relay when a `[conveno] Start Conveno's relay now` message asks, in the foreground, and then end its turn without more text |

- Each file is a separate change. MCP and permission changes have `component: "mcp"`; hooks, plugin and rule have `component: "hooks"`.
- Install and uninstall also remove what earlier builds wrote: 0.2.0-rc.6's `~/.gemini/config/sidecars/conveno/sidecar.json` with its `sidecars.conveno` entry in `config.json`, the plugin sidecar `plugins/conveno/sidecars/conveno/sidecar.json`, rc.6's per-session `<conveno data dir>/antigravity/conversations/*.json`, and the `command(... agy-relay)` allow rule earlier builds wrote. Uninstall also drops the `plugins.conveno` entry `agy plugin enable/disable` writes.
- Files are edited in place with `loadJson` and `editJson` from `@conveno/core`: only the touched keys change, and uninstall gives back the original bytes. The `enabled` flag of the hook is never touched, so a user who disabled it keeps it disabled. `agy` itself reads `mcp_config.json` as strict JSON (seen live: a `//` comment makes `agy mcp list` fail with "failed to parse JSON config"), so a comment there is already an error for the CLI; the editor keeps comments in files that have them rather than rejecting the file.
- No `viaCommand`. `agy mcp add` writes the same entry with `"disabled": false` added and reformats the file; the adapter writes only what it needs.
- `uninstallPlan(env, baseline)` takes the files as they were before the install when `conveno uninstall` still has the backup. A `permissions.allow` list or `permissions` object that was already there stays, even when empty, once our rule is gone. Without a baseline an emptied list is taken to be Conveno's own and goes.
- `plan` returns an empty list when everything is installed. A changed conveno command replaces the entries instead of duplicating them.
- A hook named `conveno` that does not run `hook antigravity ...` belongs to the user: `plan` and `uninstallPlan` throw and name the file.
- Config is read from `<home>/.gemini`. Antigravity's docs name no environment variable that moves it.
- Antigravity CLI does not read hooks from `settings.json`; they only load from `hooks.json`.

## Hook contract

Antigravity runs the command with a JSON object on stdin (`conversationId`, `workspacePaths`, `transcriptPath`, `modelName`, `lastUserInput`, and for `PreInvocation` `invocationNum` and `initialNumSteps`). The adapter finds the session by the CLI process above the hook (`session.byHost`), and records `conversationId` as the session's native id (`session.setNative`), which is how the relay finds its session.

A hook that runs under agy's shared server (its process is the `pid` in `cli-server.json`, see "Quiet wake") asks with `holderOnly`: only the window's session that holds the conversation answers. agy runs the hooks of a turn Conveno starts in an attached window under the server, not under the window (seen live, agy 1.5.29 on Windows), and without this they went to a second row in the folder the server was started from.

`SessionStart` and `PreInvocation` take undelivered messages (`message.deliver`) and print:

```json
{"injectSteps":[{"systemMessage":{"systemMessage":"<formatHookContext output>"}}]}
```

`PreInvocation` runs before every model call, not once per user prompt, so a message that arrives during a long tool loop is delivered at the next step. An injected system message stays in the conversation history, which is why a step is added only when a message is waiting.

Every event prints nothing and exits 0 when there is no session, nothing to say, an unknown event, or any error.

## End of turn: `Stop`

Stdin has the common fields plus `executionNum`, `terminationReason`, an optional `error`, `fullyIdle` and `continuationActive`. `terminationReason` is the `ExecutorTerminationReason` name without its prefix; `NO_TOOL_CALL` is a normal turn end, the others are `MAX_INVOCATIONS`, `MAX_FORCED_INVOCATIONS`, `MAX_TOKEN_BUDGET_EXCEEDED`, `ERROR`, `USER_CANCELED`, `TERMINAL_STEP_TYPE`, `TERMINAL_CUSTOM_HOOK` and `INJECTED_RESPONSE` (agy 1.5.21's built-in hooks guide, the `Stop` contract). `{"decision":"continue","reason":"<text>"}` re-enters the loop with `reason` as a system message.

The hook always records the end of the turn (`turn.end`, the session is idle). After a turn that ended with `NO_TOOL_CALL` and no `error`:

1. With messages waiting (auto mode), it continues with them, through the shared `endTurnContinuation`, so the daemon's auto-mode limit bounds the chain.
2. Otherwise, when no relay is connected (the session's tier is `next_turn`, not `live`) and `continuationActive` is false, a window Conveno can reach from outside is handed to the daemon (`wake.host`, once per conversation, window and daemon) with nothing shown in the chat. If that is not possible, or the daemon could not reach the window by the next turn end, it continues once with a request to start the relay. `continuationActive` is true while the agent does work a `Stop` hook asked for, so this happens at most once per turn. A marker in the data dir, keyed by the conversation and the daemon's `instance` (from the handshake), makes it once per conversation per daemon: a restarted daemon has lost the relays it ran, so the next turn end asks again.

`fullyIdle` is not checked. A turn that ended with `TERMINAL_CUSTOM_HOOK` because Conveno's own `PreInvocation` hook ended it (below) counts as completed; any other hook's terminate is a failed turn.

## Idle wake: `conveno agy-relay`

agy gives the agent's own shell (`run_command`) `ANTIGRAVITY_CONVERSATION_ID`, `ANTIGRAVITY_AGENTAPI_EXE` (agy itself), `ANTIGRAVITY_APP_DATA_DIR`, and the language server's address and CSRF token (`ANTIGRAVITY_LS_ADDRESS`, `ANTIGRAVITY_CSRF_TOKEN`); hooks and MCP servers get none of them. `<agy> agentapi send-message <conversation id> <text>` with those variables starts a turn in an idle conversation, and the token works for the whole window, not only for the command that got it (checked live, agy 1.5.26). So the agent runs `conveno agy-relay` once per window, asked by the `Stop` hook, and the command hands everything to the daemon.

The command (packages/cli/src/agy-relay.ts):

- exits with one line when those variables are missing, when agy is not an `.exe` on Windows, or under a one-shot `agy -p` run;
- otherwise sends the conversation id, agy's path, the `ANTIGRAVITY_*` variables and the agy process id to the daemon (`wake.host`, over the same-user socket, after the token handshake) and exits at once with one line (`Relay on. End your turn now.`, or `Relay is already on. End your turn now.` when the window already had one; running it twice is harmless). agy shows one collapsed line, `Ran (conveno agy-relay)`, and no running task;
- leaves a marker for the conversation in Conveno's data dir (`agy-relay-handed`). The next `PreInvocation` hook takes it and prints `{"terminationBehavior":"terminate"}`, which "Stops execution immediately before calling the model" (agy 1.5.29's built-in hooks guide, `PreInvocation` contract; the output is parsed strictly, so the hook prints only that key). The model is never called after the command, so there is no reply and no tokens are spent. The rule and the Stop-hook text say Conveno ends the turn; a "Done" an older setup still gets is dropped by the daemon (#236);
- when the daemon cannot take it (none runs, or an older one), starts the same relay as a process of its own outside agy's command, with the same environment: detached with no stdio on POSIX, through WMI on Windows (agy kills every process of a command's job object when the command ends and allows no breakaway, checked live with agy 1.5.26; a process WMI creates is in no job). The environment goes to PowerShell over stdin, never on a command line.

The daemon keeps the variables in memory only: never in a log, a file or its database. It runs one relay per agy window (a newer `wake.host` for the same agy process replaces the older one) and stops them all when it stops. A relay:

- finds the Conveno session whose native id is its conversation, waiting while the hooks have not set it yet (10 minutes at most);
- runs the shared waker, so the session's tier is `live` while it is connected, and sends each batch with `agentapi send-message`, running agy directly, never through a shell, so the text stays one argument. `agentapi` gets the daemon's environment without any `ANTIGRAVITY_*` variable it inherited, plus the window's. A batch longer than 16000 characters is announced in one line and read with the `inbox` tool;
- gives each `agentapi send-message` 120 s; one killed at that limit counts as sent (agy may already have taken it), so its messages are not requeued and sent twice;
- sends nothing to a conversation the window has left. agy holds a lock on `presence/<id>.lock` in its data folder while a window shows the conversation, and lets it go at once on `/clear` or `/resume`, while no hook runs until the next prompt (seen live, agy 1.5.29 on Windows: a read of the locked file fails). The batch is requeued and waits for the window's next turn. Only checked on Windows;
- after `/clear` or `/resume`, when the session of the same agy process holds another conversation agy knows: a relay the `Stop` hook handed over follows the window there. A relay from the agent's shell stops, since its variables name the old conversation and agy would run the turn there; the next turn end in the new conversation asks for the relay again. When another window took the conversation over, it stops;
- stops within about a second of agy exiting, and reconnects quietly when the daemon restarts (only the fallback process can; a relay inside the daemon ends with it).

## Quiet wake

The relay needs the window's language server address and CSRF token, which agy gives only the agent's shell. Two kinds of window let Conveno get them without the model, so the `Stop` hook hands the window to the daemon (`wake.host`) and nothing shows in the chat. The daemon runs the same relay as above, with `agentapi send-message`.

- **Windows Conveno starts** (`conveno spawn --window`, a helper in its own window). `conveno spawn-run`, which runs inside the new terminal, starts agy with `ANTIGRAVITY_SERVER_CSRF_TOKEN` set to a fresh random token (32 bytes) made there for that window. agy takes it as its language server's token (the variable is in agy 1.5.29's binary and was measured on 1.5.28) and removes it from its own environment, so its hooks never see it (seen live, agy 1.5.29 on Windows). So `conveno spawn-run` hands the token and agy's process id (its own child) to the daemon (`wake.token`) and keeps that connection open while agy runs; the daemon forgets the token when it closes. The hook hands over agy's path and process id, and the daemon adds the token it holds for that process. With none, it does not take the window. The daemon finds the address itself. agy's log starts with `Starting language server process with pid <pid>` and names two ports: one for HTTPS (gRPC) and one for plain HTTP. `agentapi` speaks plain HTTP, and a plain request to the HTTPS port makes agy print `http: TLS handshake error ...` into its window (seen live, agy 1.5.29 on Windows). So the daemon reads the HTTP port from the newest log of that agy process and uses it when `agentapi get-conversation-metadata` knows the conversation there with that token. When none does, the relay ends (`no_address`) and the next turn end asks for the relay step as before.
- **Windows attached to agy's shared server.** `AGY_ENABLE_SHARED_SERVER=1 agy server start` starts a hidden, opt-in server and writes `<home>/.gemini/antigravity-cli/daemon/cli-server.json` (`pid`, `port`, `csrfToken`, `exePath`, and more; agy 1.5.29). A window started as `AGY_ENABLE_SHARED_SERVER=1 agy --server` attaches to it. When the hook's agy command line has `--server` and its environment has `AGY_ENABLE_SHARED_SERVER=1`, it hands over the server's address and token from that file. Seen live on Windows (agy 1.5.29): `agentapi send-message` through the server started a turn in the idle window with no keystroke, and the reply was drawn. Conveno never starts the server.

Security: the token is random per window, made inside the window's terminal, and never written to disk, a command line or a log (the agent's shell already gets the same server's token as `ANTIGRAVITY_CSRF_TOKEN`). `conveno spawn-run` sends it to the daemon over the same-user socket; the daemon keeps it in memory and sends it only to the loopback port agy's log names for that agy process. The shared server's file is agy's own, in a folder only the user can read; Conveno reads it and keeps nothing.

### What the relay also reads: agy's log

Antigravity runs no hook when the person declines a tool call or presses Esc (checked live, agy 1.5.25: the turn ends with no `Stop` and no `PostToolUse`), and no hook says that a command permission prompt opened. Without help the session stays busy and holds every message until the person types, and the prompt shows no need. agy's own log (`<ANTIGRAVITY_APP_DATA_DIR>/log/cli-*.log`) records both, and names the conversation, so the relay reads it in the daemon (packages/cli/src/agy-log.ts and agy-watch.ts), about once a second, for its own conversation only:

- `Surfacing tool confirmation: "Bash" at step N`: a permission prompt opened. The session gets the need `agy-permission`, `in-window`, with the command from the transcript's last planner step ("Antigravity wants to run: ...").
- `Responding to tool confirmation: convID=<id>, stepIdx=N, approved=...`: it was answered; the need clears.
- `Cancel requested for cascade <id>`: the turn was cancelled (a decline, or Esc). The need clears and the turn ends (`turn.end`, no continuation) 1.5 s later unless a `Sending user message to conversation <id>` line shows the person already typed the next prompt. The waker then sends whatever waits.

The log is found by the conversation id (newest `cli-*.log` that names it), so a second agy process (a helper, the app) has a log of its own and never touches this conversation. At start the relay reads only the prompt that is open, never old cancels. If a later agy words these lines differently, nothing happens: the hooks work as before. The `Stop` and `PreInvocation` hooks also clear the permission need.

Hooks of a subagent (their `conversationId` differs from `rootConversationId`) are ignored for the turn: the session follows the root conversation, so a subagent's model call can neither move the window to its id nor end the turn.

On Windows agy runs the agent's commands in PowerShell. The rule names the relay as `conveno.cmd agy-relay` when the PATH `conveno` is this install (a `conveno.ps1` shim could be blocked by the execution policy), else Conveno's launcher, with PowerShell's `&` in front when a path is quoted. On POSIX it is `conveno agy-relay` when the PATH `conveno` is this install, else the launcher.

Setup writes one `command(...)` allow rule for the relay, the exact command line the plugin rule tells the agent to run, so agy never asks for it. There is no question; `--accept antigravity-allow-relay` is still accepted and changes nothing. It is written only when agy 1.5.8 or newer is installed. Before 1.5.8 a `command(...)` rule is not an exact match on every agy. agy parses a POSIX command line into statements and checks each against the rules by prefix (agy.strings changelog: 1.1.2 nested command substitutions checked against the allowlist, 1.1.5 pipelines split, 1.1.8 a chained command needs its own allow-always rule; symbols `splitCmdStatements`, `CheckCommandLists`). On Windows an exact match for PowerShell and cmd is only required since 1.5.8 ("A command with hidden extra statements, such as `git status '&& del secret.txt'`, could otherwise be approved by a rule meant only for `git status`"), and an older agy would let `<relay>; <anything>` pass. Setup replaces any other relay rule an earlier version wrote with the current one. If the version cannot be read, existing relay rules are left alone. Uninstall removes every `command(<...> agy-relay)` rule and nothing else.

## Remote control (serve)

`agy remote-control serve` is one process (the language server) that holds many chats ("conversations"), each in its own project folder. Conveno shows each chat as its own session.

Verified live (agy on Linux, 2026-12-14):

- The host process is `agy remote-control serve`. It starts one `conveno mcp --cli antigravity` for all chats (working folder of the serve process, no `ANTIGRAVITY_*` variables).
- Hooks run under the serve process for every chat. `PreInvocation` stdin has `artifactDirectoryPath`, `conversationId`, `cwd`, `hookEventName`, `initialNumSteps`, `invocationNum`, `lastUserInput`, `modelName`, `rootConversationId`, `transcriptPath` and `workspacePaths` (one folder per chat); `Stop` adds `continuationActive`, `executionNum`, `fullyIdle`, `terminationReason` and `error`. No `SessionStart` runs for a remote chat.
- Every MCP `tools/call` carries `params._meta` with `antigravity.google/conversation_id`, `antigravity.google/root_conversation_id`, `antigravity.google/artifacts_dir` and a progress token. `initialize` names no conversation (client name `antigravity-client`).
- Each chat ran `conveno agy-relay`, which hands the daemon agy's path, pid and the `ANTIGRAVITY_*` variables (language server address and CSRF token, good for the whole window). A second chat's relay replaced the first one's before this change.

What Conveno does with it:

- The MCP server reads its own command line (`isAgyServe` in `@conveno/core`: agy, then `remote-control`, then `serve`) and registers with `variant: "serve"`. That session stands for no chat and is hidden from lists (like Codex's shared MCP session). Plain `agy` windows and the desktop app are not changed.
- A hook that names a root conversation, or an MCP call whose `_meta` does, goes through `session.bind` with the serve process id. The daemon finds or makes the chat's session (`variant: "serve"`, `nativeId` the conversation, name `antigravity@<folder>-N`). The hook sends `workspacePaths[0]` (else `cwd`) as `workspace`; an MCP call has none, so a chat the MCP server saw first starts in the serve process's folder and moves to its workspace, with its automatic name, when its first hook arrives. Only chats that take a turn or call a tool while serve runs appear; agy's history is not read. A subagent's hooks are ignored as before (and its tool hooks bind the root conversation); its MCP calls act as the root chat (`root_conversation_id` is read first).
- Turns, needs, mail (`PreInvocation` `injectSteps`) and every MCP tool use that chat's session. `list_sessions` leaves the chat itself out; `spawn_session` starts in the chat's folder.
- Wakes are per chat: the daemon keys a hosted wake by serve pid and conversation. The address and token a relay hands over are kept in memory for the serve process, and the other chats of that process are woken with them (`agentapi send-message <conversation>`), now and when a chat appears later. A chat's relay never follows the window to another conversation.
- A chat's session has no MCP heartbeat of its own: it lives while the serve process does. When that process exits, every chat session goes offline. A chat seen again under a new serve process (same conversation) comes back with its id and mail.

### When agy moves its server (adaptive routes)

Verified live on Linux, 2026-12-20: `agy remote-control serve` (pid 2401020) updated itself to 1.6.1 and restarted its language server inside the same pid. The HTTP port changed from 43655 to 39481, and agy rewrote `~/.gemini/antigravity-cli/daemon/cli-server.json` (mode 0600) with `pid`, `port`, `csrfToken`, `startedAt`, `version`, `logFile` and `mode` (`"remote-control"`). The serve process also started a new `conveno mcp` child under the same pid. Conveno at that time kept the Dec 14 address from the relay hand-over, requeued sends forever with nothing logged, and showed the chat as `live`.

What Conveno does now:

- A serve chat's wake takes its route from `cli-server.json` when the file's `pid` is the serve process and that process is alive (`mode` is not checked; the pid is the proof). It reads the file again before each send. When `startedAt` or the port changes, it uses the new port and token and its log reader follows the new `logFile`. A serve chat then needs no `conveno agy-relay` hand-over. The hand-over still works when there is no usable file.
- A refused connection, a 401/403, or an unknown conversation counts as a stale route. The wake reads the route again and retries once. If that also fails, or 5 sends in a row fail some other way, the wake ends. The daemon log gets one line such as `wake of the antigravity serve chat 38995289 (pid N): ended (route_stale: port 43655 refused)`. The session shows `wakeable: false` and `wakeIssue` (in `conveno status --json`, whoami's "Idle wake" line and `conveno doctor`). Messages stay queued.
- The next `Stop` hands the chat to the daemon again, even though it already did once for that conversation and daemon. If the route has not changed since it went stale, the daemon refuses and the hook asks for the relay step.
- A hook of the serve process, and a new MCP registration under the same pid, make its wakes read the route again. An idle wake checks its route about every 60 s (`agentapi get-conversation-metadata`).
- A window `conveno spawn-run` started, or one handed over from the agent's shell, reads the port again from the newest log of its agy process after a failure. The token stays the one it has. If agy made a new token, the next turn end asks for the relay step again.
- The log reader also switches by itself when a newer `cli-*.log` of the same agy process appears.
- On Linux the agy pid is paired with its start time (`/proc/<pid>/stat` field 22), so a reused pid ends the wake. Elsewhere it is the pid only.

Not verified: whether the CSRF token changed at the 1.6.1 restart (assumed yes, and handled); whether older agy versions write `startedAt`, `logFile` or `mode`; the exact text `agentapi` prints for a refused connection or a rejected token (matched loosely: `connection refused`, `401`/`403`, `Unauthenticated`, `PermissionDenied`, `csrf`); interactive windows restarting their server inside the same pid; all of this on Windows and macOS. agy 1.6.1's binary has `agy server restart` ("Safely restart the server ... --wait / --force") and the string "shared server (pid %d) is managed by remote-control; run `agy remote-control stop` instead", so `agy server restart` probably refuses a serve process. Not run.

Not verified: that the serve process's own command line and the MCP server's ancestry give the same host pid on Windows and macOS; that `workspacePaths` is always set for a chat; how agy treats a conversation another agent API client created; whether `agentapi send-message` works for a chat with no hook seen yet. A chat that never calls a hook or a tool is invisible.

## Desktop app

The Antigravity desktop app has the same shape as `serve`: one language server hosts every chat's
hooks and starts one Conveno MCP server. Conveno treats it as a multi-chat host (stored variant
`hub`): a session per chat in the chat's workspace folder (`workspacePaths[0]`, else `cwd`), the
app's MCP session hidden, MCP calls acting as the chat named in `_meta`, chats offline when the
language server exits. Listed sessions say `variant: "app"` and `serve: true`. Chats are not woken.

Verified live on Windows, Antigravity.exe 2.40.0, Conveno 0.2.8-rc.5 (2026-12-14):
- process tree explorer, Antigravity.exe, language_server.exe (`--standalone --override_ide_name
  antigravity --subclient_type hub`), cmd, node `conveno mcp --cli antigravity`; one MCP server
  for the whole app, started in the install folder
- hooks (PreInvocation, Stop) run under that language server and carry `conversationId`,
  `rootConversationId`, `workspacePaths` and a `transcriptPath` under `~/.gemini/antigravity/brain`
- MCP `tools/call` carries `_meta` `antigravity.google/conversation_id` and `root_conversation_id`
- no SessionStart for chats that existed before an app restart

Detection (`isAgyAppHost`): a `language_server*` program with `--override_ide_name antigravity` and
`--subclient_type hub`. Not verified: the app on macOS or Linux (program name and flags assumed the
same). An older app whose MCP host is not such a language server stays a single `app` session.

## Hook command quoting on Windows

The hooks page does not say which shell runs a hook command. On Windows (agy 1.5.21) the quoted form below ran live: the `PreInvocation` and `Stop` hooks worked with a quoted `node.exe` path, so hooks do not go through PowerShell the way the agent's own commands do. When `conveno` on PATH is this install the command is plain `conveno hook antigravity PreInvocation` and no quoting applies. Otherwise on Windows the words with spaces are put in double quotes and paths use forward slashes (`"C:/Program Files/nodejs/node.exe" "C:/Users/x/AppData/Roaming/npm/node_modules/@conveno/cli/dist/bin.js" hook antigravity PreInvocation`), which bash, `cmd.exe` and Node all read the same way.

## Sources

- Hooks: https://antigravity.google/docs/hooks (locations, structure, events, stdin fields, `injectSteps`, `Stop` decision, `timeout` in seconds, CLI does not load hooks from `settings.json`); agy 1.5.21's built-in hooks guide for `terminationReason` values and `continuationActive`.
- Rules in a plugin: agy 1.5.21's built-in `migrate-agent-settings` skill ("Step 3: Write the plugin": `plugin.json` plus `rules/<name>.md` starting with `trigger: always_on`).
- Permissions: https://antigravity.google/docs/cli/headless ("Permissions in headless mode", `command(...)` rules in `permissions.allow`).
- MCP: https://antigravity.google/docs/mcp (`~/.gemini/config/mcp_config.json`, `.agents/mcp_config.json`)
- CLI: https://antigravity.google/docs/cli/using, https://antigravity.google/docs/cli/headless, https://antigravity.google/docs/cli/acp
- agy 1.5.29 linux-x64 binary (official manifest, sha512 checked, run only with `--help`): `main.shouldAttachSharedServer` needs `AGY_ENABLE_SHARED_SERVER` on and the `--server` flag (`--no-server`, `AGY_CLI_EMBEDDED=1` and `ANTIGRAVITY_VSCODE_HOST=1` turn it off); the strings `ANTIGRAVITY_SERVER_CSRF_TOKEN`, `cli-server.json` and `Language server listening on loopback port at %d for local HTTP (SDK/gRPC)`; the built-in hooks guide's `PreInvocation` contract (`terminationBehavior` `"terminate"`, strict output schema).
- Seen live with agy 1.5.29 on Windows (signed in): `agy server start`, `cli-server.json`, an attached window woken by `agentapi send-message` through the server, and the hooks of that turn running under the server's process.
- Seen live with agy 1.5.26 on Linux and Windows (API key, interactive): the relay command returns at once and agy shows one collapsed `Ran (conveno agy-relay)` line in the first conversation and nothing after `/clear`; the daemon-run relay woke the idle window within about 2 s, after `/clear`, after 15 minutes idle, and after a daemon restart and one more turn; it stopped when agy exited; permission prompts, a declined command and task results worked through it.
- Seen live with agy 1.5.21 on Windows (signed in, interactive, default permission mode): the plugin rule loads and the agent started the relay from it; a command starting with a quoted path fails in agy's PowerShell; the `command(...)` rule Conveno wrote then let the relay start without a prompt; `conveno agy-relay` woke the idle conversation about 1 s after `conveno send`, twice in a row; the session went back to idle after each turn; the relay was gone within 8 s of agy exiting.
