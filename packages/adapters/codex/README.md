# @conveno/adapter-codex

Conveno adapter for the OpenAI Codex CLI. Exports `codexAdapter` (also the default export), an `Adapter` from `@conveno/core`. Delivery tier: `next_turn`; in auto mode also end of turn and idle wake through `codex queue`.

## What it configures

| Piece | Where | Content |
| --- | --- | --- |
| MCP server | `~/.codex/config.toml` | `[mcp_servers.conveno]` with `command = "<conveno command>"`, `args = [..., "mcp", "--cli", "codex"]` and `default_tools_approval_mode = "approve"` |
| Hooks | `~/.codex/hooks.json` | `SessionStart`, `UserPromptSubmit`, `Stop`, `SessionEnd` and `Interrupt` command hooks running `<conveno command> hook codex <event>`. `timeout = 5` (seconds), except `SessionEnd` and `Interrupt`, which Codex caps at 3 s. |

- `default_tools_approval_mode` is Codex's per-server setting for MCP tool approval (`auto`, `prompt`, `writes` or `approve`). With the default `auto`, Codex asks before any tool that does not declare itself read-only and closed-world, and `codex exec` cannot ask, so it blocks the call. `approve` stops the question for the `conveno` server only; no other server and no global approval policy is touched. Conveno's tools only exchange messages between the user's own sessions. The plan says so in plain words. A mode the user already set on the `conveno` server is kept.
- The MCP change has no `viaCommand`. `codex mcp add` has no flag for the approval mode (`AddArgs` in `codex-rs/cli/src/mcp_cmd.rs`), so the whole entry is written to the file. Uninstall edits the file too.
- `plan` returns an empty list when everything is already installed. If the conveno command path changed, the existing entries are replaced, not duplicated.
- `uninstallPlan` removes only the `conveno` MCP table and handlers whose command ends in `hook codex <event>` for the events above, or `hook codex PermissionRequest` (an old permission relay hook). Other hooks and servers stay.
- Config is read from `$CODEX_HOME` when set, else `<home>/.codex`, like Codex itself.
- Codex 0.157.0 or newer is needed (`minimum` in `packages/core/src/compat.json`): 0.149.0 added `codex queue` and runs messages queued by another process, and 0.157.0 starts Codex's shared background server by itself, which is how Conveno sees Codex waiting on you. `conveno doctor` warns about an older Codex and changes nothing. Codex before 0.150.0 has no `Interrupt` event and skips that entry without a warning (checked with 0.149.0).
- Malformed TOML or JSON makes `plan` and `uninstallPlan` throw an error that names the file; nothing is changed.

## TOML editing

`@decimalturn/toml-patch` (maintained fork of `toml-patch`) keeps comments but rewrites new entries as dotted inline tables and leaves an empty `[mcp_servers]` header after removal. So the adapter edits text directly: it appends its own `[mcp_servers.conveno]` table, or removes that table and its subtables, leaving the rest of the file byte for byte. It parses the result and compares it with the expected data. Only if they differ (for example `conveno` is defined inline under `[mcp_servers]`) does it fall back to `toml-patch`, which still preserves comments.

## Hook contract

Codex runs the command with a JSON object on stdin. The adapter ignores that input and finds the session by the CLI process above the hook (`session.byHost`), takes undelivered messages (`message.deliver`), and prints, for both events:

```json
{"hookSpecificOutput":{"hookEventName":"SessionStart","additionalContext":"<formatHookContext output>"}}
```

`hookEventName` is `UserPromptSubmit` for that event, which also calls `turn.start` first. It prints nothing and exits 0 when there is no session, no messages, an unknown event, or any error.

`SessionEnd` unregisters the session whose current conversation is the thread (the window closed). `Interrupt` (Esc on a running turn; Codex runs it instead of `Stop`) calls `turn.end` with `interrupted: true` and prints nothing: see "Limits of the idle wake".

`Stop` calls `turn.end`. In auto mode with messages waiting it prints `{"decision":"block","reason":"<formatContinuation output>"}`. Codex turns a blocking Stop's `reason` into a continuation prompt and runs it in the same turn (upstream source, `codex-rs/core/src/session/turn.rs`: the `stop_outcome.should_block` branch records the hook prompt and continues the loop with `stop_hook_active = true`). The output shape is `StopCommandOutputWire` in the upstream `codex-rs/hooks/src/schema.rs` (`decision` is `"block"`, `reason` must be non-empty; `parse_stop` in `codex-rs/hooks/src/engine/output_parser.rs`).

## Auto mode on Codex: end of turn, and idle wake through `codex queue`

| Tier | How |
| --- | --- |
| Next turn | `SessionStart` and `UserPromptSubmit` add `additionalContext` |
| End of turn | `Stop` returns `decision: "block"` (auto mode) |
| Idle wake | `thread/queue/add` on Codex's app-server daemon when it runs, else `codex queue --thread <id> --message=<text>` (daemon) |

No Codex hook can start a turn in an idle session, so Conveno does it from the daemon: `codex queue --thread <id> --message=<text>` starts a turn as if you had typed the message. A `Stop` hook that waits for work would show the turn as running, stop the user from typing and make Esc interrupt a hook, so Conveno does not use one. In auto mode a session also gets waiting messages when its current turn ends, or with the next prompt the user types; `conveno status` and `list_sessions` show its unread count.

Unlike Claude Code, the `Stop` hook also continues when `stop_hook_active` is true. A message that arrives during a continuation would otherwise wait for a person, since a message arriving then would otherwise wait for the next prompt. Codex has no cap of its own on Stop continuations in the source read; Conveno's auto-mode limit (300 automatic turns per hour, 100 per chain) bounds it.

### The app-server observer

Codex's TUI runs its threads in a shared background app-server daemon by default (not with `--no-daemon`, as administrator on Windows, with a Windows-mounted WSL `CODEX_HOME`, or during the gateway sign-in wizard; `codex-rs/tui/src/lib.rs`, `daemon_startup.rs`, `startup_orchestration.rs`). That daemon listens on `$CODEX_HOME/app-server-control/app-server-control.sock`: a WebSocket upgrade on a Unix socket, then JSON-RPC (`codex-rs/app-server-transport/src/transport/unix_socket.rs`). On Windows, where Node cannot open AF_UNIX sockets, Conveno runs `codex app-server proxy`, which relays its stdio to the socket (`codex-rs/cli/src/app_server_proxy.rs`).

While a Codex session is online, the Conveno daemon keeps one read-only connection to it (`src/observer.ts`, `src/app-server/`). It never calls `thread/resume`, `thread/start` or `turn/start`, and never answers a request.

- Wake: `thread/queue/add` with `clientUserMessageId = conveno-<wake id>` (needs `experimentalApi` at `initialize`). Codex starts it like `codex queue` does. A timeout counts as `unknown`; an ephemeral thread as `unsupported`; anything else, or no daemon, falls back to `codex queue`.
- Delivery: an outside connection gets no turn notifications, only `thread/status/changed` (sent to every connection). On each change, and every 10 s while a wake waits, Conveno reads the thread's last turns (`thread/turns/list`, summary view) and looks for its `clientId`. When found, the wake's messages go from `held` to `delivered`, with or without the hooks.
- Needs you: `thread/read` and `thread/status/changed` carry `waitingOnApproval` and `waitingOnUserInput`. Conveno shows them as a need on the session ("Codex is waiting for your permission. Answer it in the Codex window."), `answerable: "in-window"`, and clears it when the flag goes. Conveno cannot answer them: approval and question requests go only to clients that opened the thread (`thread/start` or `thread/resume`), and the details (command, question) are not readable from outside until they are answered. A `PermissionRequest` hook could answer tool approvals, but it runs before the window shows the prompt, so the window would show nothing while Conveno waits; Conveno does not install it.

### Windows before their first prompt

The app-server loads a window's thread at launch, so a window nobody has typed in already shows up in `thread/loaded/list`, and `thread/read` gives its `cwd`, `originator: "codex-tui"` and `turns: []`. The observer reads every loaded thread when it connects and follows `thread/started`, `thread/closed` and a status change from `notLoaded` (a `codex resume`). It reports a thread as a window only when it is not ephemeral (title helpers are), has `threadSource: "user"`, no parent thread, and `originator: "codex-tui"`. The observer stays connected while any Codex session is online, even one with no thread yet, or is offline while its host (the shared server) still runs, so the next window is seen, and when a new Codex session registers it looks for the server at once instead of waiting out its retry delay.

The daemon (`packages/daemon/src/server/windows.ts`) turns each window into a session keyed by its thread id, so `thread/queue/add` can wake it before the first prompt (the first woken turn then fires the usual hooks with the same id):

- Codex starts one Conveno MCP process per folder and config, not per window, and it learns no thread id (only a tool call's `_meta.threadId` carries one). That process's session is bound to a window only when it is the only unbound Codex session in the folder and the folder has exactly one window nobody holds. With more windows, each gets a session of its own and the MCP session stays unbound until a tool call names its thread.
- An MCP process that registers after its window was seen joins that window's session when it is the only one in the folder without a process.
- A tool call from one window never folds another window's session away: `session.bind` from a Codex session that already holds a different thread returns the session that holds the new one.
- Sessions of windows the server lists stay online without heartbeats (their MCP process may be serving another window). A window the server unloads (`thread/closed`, about 60 s after the last client left) or a lost connection takes its session offline, also when the folder's MCP process holds that session: that process is the server's and outlives the window, so its heartbeats do not bring the session back, and its next tool call registers it again. The same window listed again brings it back under its name.
- A window `spawn_session` opened is matched to its spawn record by folder and time (PROTOCOL.md 5.6), since the MCP process cannot find it by its ancestors.
- A window whose process has exited stays loaded for about 60 s. A message sent in that gap runs a turn nobody sees (it is in the thread's history on the next `codex resume`). Conveno does not look at the TUI process to tell.

Windows that use their own embedded server (`--no-daemon`, `--oss`, `--profile`, `-c` overrides other than `features.*`, `--strict-config`, and the other cases above) are not in the shared server's list. Nothing outside them can reach a window like that, so Conveno does not try: its messages arrive after its first prompt, as before. `conveno doctor` says so. A Codex window that has no conversation 10 s after it registered is taken for one of these: `send` tells the sender that it wakes only after its first message and asks it to have the person type there, and Conveno's screen shows it as waiting for its first message.

The shared server updates itself and restarts. On Windows the observer talks to it through `codex app-server proxy`, which stays up across that restart without saying anything. So while connected, the observer lists the loaded threads again every 30 s: a new server's windows are found that way, and a list that fails or gets no answer makes it connect again, which reaches the new server and lists every window afresh.

### Answers Conveno cannot read

A helper's finished note carries Codex's last agent message of the turn. A model (or a gateway in front of one) that answers with a reasoning item only, and no message, leaves Codex with no answer text (`last_agent_message: null` in its rollout). Its starter then gets "<helper> finished: Conveno could not read its answer. Ask it if you need it." That is the model's reply, not a lost message: use a model that answers with text.

Checked live with codex-cli 0.174.0, the real TUI and the Conveno daemon from this tree (scratch `CODEX_HOME` and data folder, no sign-in, a local fake model): a message woke the TUI's thread through `thread/queue/add` and showed as delivered; a pending approval in the TUI showed as a need and cleared when answered in the window. The Windows proxy path was not run.

### Limits of the idle wake

- `codex queue` stores the message; Codex runs it when the thread is idle. After an interrupted turn (Esc) Codex leaves queued items waiting (`ext/queue/src/service.rs`, `wake_if_loaded` skips `AgentStatus::Interrupted`) until the user continues the thread; it then runs them after that turn. The `Interrupt` hook tells Conveno at once: what the last wake handed over counts as unread right away, the session shows as idle, and Conveno does not queue more until a turn starts. A new message after an interrupt starts a turn directly (`turn/start` through the app-server), because Codex would keep it queued; with no app-server it waits for the next prompt. Without the hook (Codex before 0.150.0, or hooks not yet approved), a wake with no turn after 30 s counts as unread in `conveno status` until a turn starts.
- Codex's shared server keeps a conversation loaded for a while after its window quit. Before a daemon wake Conveno looks for a `codex` window process in the thread's folder (or a folder inside or around it); with none, the session goes offline and its messages wait until Codex is opened again there (`codexWindowOpen` in `@conveno/core`). When the process list cannot be read, the wake goes ahead.
- Ephemeral threads (`codex exec --ephemeral`) refuse queueing (`thread_queue_processor.rs`). That session is not woken again; other Codex sessions are.
- A Codex without `queue` (or a running app-server too old for it) also turns the wake off, per session, until the daemon restarts. A failed run (including an argument conflict) is retried later.

Checked live with codex-cli 0.174.0 (a scratch `CODEX_HOME`, no sign-in, a local fake model server): `codex queue --thread` on an idle thread starts a turn; on a thread whose last turn was interrupted the message waits and runs right after the next turn the person starts; the `Interrupt` hook runs on Esc with `session_id` set to the thread id. Unit tests use the real daemon with fake host processes.

Codex asks the user to review and trust new or changed hooks (`/hooks`) before they run, so delivery starts after that step. Until then the `inbox` tool still works.

## Sources

- Stop hook: https://learn.chatgpt.com/docs/hooks ("`decision: "block"` ... creates a new continuation prompt that acts as a new user prompt"), and the source files named in "Hook contract" at tag `rust-v0.174.0` of the upstream source
- Hooks: https://learn.chatgpt.com/docs/hooks (locations `$CODEX_HOME/hooks.json` or `~/.codex/hooks.json`, `[hooks]` in `config.toml`, matcher groups, `timeout` in seconds, stdin fields, `hookSpecificOutput.additionalContext`, trust by hash, no feature flag needed)
- MCP: https://learn.chatgpt.com/docs/extend/mcp?surface=cli (formerly https://developers.openai.com/codex/mcp; `[mcp_servers.<name>]` with `command`, `args`, `env`; `codex mcp add <name> -- <command>`; `default_tools_approval_mode` and `tools.<tool>.approval_mode`)
- Config reference: https://developers.openai.com/codex/config-reference (`mcp_servers.<id>.default_tools_approval_mode`: auto, prompt, writes, approve)
- Approval logic: `requires_mcp_tool_approval_for_mode` in `codex-rs/core/src/mcp_tool_call.rs` at tag `rust-v0.172.0` (`approve` never requires approval), and the exec-mode message "interactive approval is unavailable in exec mode" in the same file
- Interrupt hook: upstream release notes `rust-v0.150.0` (#40511); `run_turn_interrupt_hooks` in `codex-rs/core/src/tasks/mod.rs` (runs on abort; `Stop` runs only on normal completion, `codex-rs/core/src/session/turn.rs`); input `InterruptCommandInput` in `codex-rs/hooks/src/schema.rs`; timeout cap in `codex-rs/hooks/src/engine/discovery.rs`
- Minimum version: upstream release notes `rust-v0.157.0` (#47179 automatic daemon startup), `rust-v0.149.0` (#39092 `codex queue`, #39034 dispatch of messages queued by other processes)
- Source: https://github.com/openai/codex

## Hook command quoting on Windows

The Codex hooks page (https://learn.chatgpt.com/docs/hooks) does not say which shell runs a hook command. The source does: `codex-rs/hooks/src/engine/command_runner.rs` (`build_command`, `default_shell_program`) runs `%COMSPEC% /C "<command line>"`, falling back to `cmd.exe`, on Windows, and `$SHELL -lc` elsewhere. When `conveno` on PATH is this install, the command is plain `conveno hook codex SessionStart` and none of the quoting below applies. Otherwise, on Windows the command is written for cmd.exe: words with spaces in double quotes, and forward slashes in paths, for example `"C:/Program Files/nodejs/node.exe" "C:/Users/x/AppData/Roaming/npm/node_modules/@conveno/cli/dist/bin.js" hook codex SessionStart`. cmd.exe runs a quoted program path with forward slashes, and the outer quotes that Codex adds around the whole line are stripped by `/C`. Paths without spaces are left unquoted. The docs also list a `commandWindows` override, which is not needed. Read from the docs and source only, not run on Windows.

## ACP helper

`conveno spawn codex` drives Codex through `codex-acp`, the ACP adapter maintained by the Agent Client Protocol project (https://github.com/agentclientprotocol/codex-acp, npm `@agentclientprotocol/codex-acp`, Apache-2.0), which is built on the Codex app server (`codex-rs/app-server` in the upstream source). Codex itself has no ACP mode. Conveno does not bundle the adapter: it uses `codex-acp` from PATH, or, if you agreed in `conveno setup`, runs the version pinned in `compat.json` with `npx -y`. Without either, spawn says what to install. It uses your Codex sign-in.

The adapter package bundles its own `@openai/codex`, which can be older or newer than yours. Conveno sets `CODEX_PATH` to the `codex` on your PATH, so a helper runs the same Codex as your windows (codex-acp README, "CODEX_PATH"; on Windows it starts a `.cmd` shim through cross-spawn). A `CODEX_PATH` you set yourself is kept; with no `codex` on PATH the bundled one runs.

Over ACP an idle Codex helper is woken the moment a message arrives, which the hooks cannot do. See `packages/protocol/PROTOCOL.md`, section 5.8.
