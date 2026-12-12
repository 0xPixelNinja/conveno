# @conveno/adapter-grok

Conveno adapter for Grok, xAI's official `grok-build` CLI (binary `grok`, Apache-2.0, https://github.com/xai-org/grok-build). It is not the community `grok-cli`. Exports `grokAdapter` (also the default export), an `Adapter` from `@conveno/core`. Delivery tier: `inbox`; in auto mode also end of turn; `live` (idle wake) while the window's listener (Grok 2) or watcher (Grok 1) runs.

## What it configures

| Piece | Where | Content |
| --- | --- | --- |
| MCP server | `$GROK_HOME/config.toml`, default `~/.grok/config.toml` (`%USERPROFILE%\.grok\config.toml` on Windows) | `[mcp_servers.conveno]` with `command` and `args` (`[..., "mcp", "--cli", "grok"]`) |
| Permission rules | same file | `[[permission.rules]]` allowing `tool = "mcp"`, `pattern = "conveno__*"`, and `tool = "bash"` for `<conveno> watch *` (Monitor is checked as a Bash command) |
| Hooks | `$GROK_HOME/hooks/conveno.json` | Nine hooks, each running `<conveno command> hook grok <Event>` with `timeout` 5: `Stop`, `PostToolUse`, `UserPromptSubmit`, `StopFailure`, `StopCancelled`, `SessionStart`, `SessionEnd`, `Notification` with matcher `idle_prompt|permission_prompt|elicitation_dialog`, and `PreToolUse` with matcher `ask_user_question` |
| Wake instructions | `$GROK_HOME/rules/conveno.md` | Rules Grok loads for every project. On Grok 1 and before 2.0.15 they tell the agent to start the watcher; from Grok 2.0.15 they say Conveno wakes the session itself and keep the watcher steps for the one message that asks for them |

- Three changes: the config file is `component: "mcp"`; the hook file and the rules file are `component: "hooks"`.
- The hook file is separate because one file cannot take two changes, and because Grok loads every `*.json` in `$GROK_HOME/hooks` as trusted global hooks, so there is no trust prompt. Hooks can also live in `config.toml`; both load. A hook file Conveno made and that holds only its hooks is deleted on uninstall. If `conveno.json` already held other hooks, only our groups are removed, and a list that was already there stays, even empty (see the baseline below).
- `uninstallPlan(env, baseline)` takes the files as they were before the install when `conveno uninstall` still has the backup. Without a baseline an emptied list is taken to be Conveno's own and goes.
- The config tables are appended as text, so the rest of the file stays byte for byte. If the result does not parse to the expected data (for example the user wrote `rules = [...]` inline), the adapter falls back to `@decimalturn/toml-patch`, which keeps comments. Removal drops the sections by header.
- A permission rule is ours only when it has exactly the keys `action`, `tool` and `pattern` with our values. A rule with more keys is the user's and stays.
- `plan` returns an empty list when everything is present. A changed conveno command replaces the server table, the hook commands and the rules instead of duplicating them.
- Malformed TOML makes `plan` and `uninstallPlan` throw an error that names the file; nothing is changed.
- The hook command is written to mean the same in every shell Grok may use (Git Bash, PowerShell, cmd.exe; `GROK_SHELL` overrides): double quotes only when a word needs them, forward slashes in Windows paths (`xai-grok-hooks` `runner/command.rs`, `xai-grok-config/src/shell.rs`).
- Grok also loads hooks from `~/.claude/settings.json` by default. With the Claude adapter installed, Grok runs its Conveno hooks too. The shared helpers check that the session that owns the host process is of the hook's own CLI, so those hooks deliver nothing in a Grok session, and Grok's own hook never takes messages for a Claude session.

## Delivery

`delivery()` reports `endOfTurn` and `idleWake`, no next-turn delivery. Facts are from the user guide (`crates/codegen/xai-grok-pager/docs/user-guide`, mostly `10-hooks.md`) and the source of `grok-build`.

**Next turn: none.** `UserPromptSubmit` output is discarded: an allowing hook cannot add `additionalContext` (10-hooks.md, UserPromptSubmit Decision Control). The hook is installed only to mark the session busy and takes no messages. So `deliveryTier` is `inbox`: a message reaches an idle session through the `inbox` tool, or the watcher below.

**During a turn.** `PostToolUse` prints `{"hookSpecificOutput":{"hookEventName":"PostToolUse","additionalContext":"<text>"}}`; Grok adds it next to the tool result. Messages that arrive while Grok works reach it after its next tool call. Output from a hook that exits non-zero loses its `additionalContext`.

**End of turn.** `Stop` runs when the agent is about to finish. Stdin is camelCase JSON: `reason` (`end_turn`, or `channel_closed` and `shutdown` for an extra observe-only fire at session end), `stopHookActive`, `backgroundTasks`, `subagentType` in a subagent, and more. With messages waiting after a genuine turn end, the hook prints `{"hookSpecificOutput":{"hookEventName":"Stop","additionalContext":"<text>"}}`, which keeps the agent working and shows as hook feedback, not as an error. The daemon's auto-mode limit bounds the chain; Grok overrides the gate after 8 continuations in a turn. The session-end fire only records. Text over 10,000 characters is clipped, and any hook failure fails open.

**Idle wake on Grok 2 (2.0.15 and later): the window listener.** Each Grok 2 window runs its own agent host on a Unix socket, a named pipe on Windows, only its user can open. Its `agent.v1.AgentHostService/SendMessage` (Connect, JSON over HTTP/2) starts a turn in a session; the host queues it behind a running turn. `$GROK_HOME/agent-host/session-leases/<conversation id>.lock` names the window's pid (line 1) and the socket (line 2). On Windows line 2 is a file (`agent-host\daemon-<pid>.sock`) whose text is `<pipe name> <pid>`; the listener connects to `\\.\pipe\<pipe name>` (checked live on 2.0.15). The `SessionStart` hook (about 1 s after the window opens, before any prompt) starts `conveno grok-wake <conversation id>` in the background through the hook runner's `startBackground`. On Windows that starts it through WMI (`Win32_Process.Create`, `startViaWmi` in `@conveno/client`): Grok runs each hook in a job object and ends the job with the hook, which killed a plain detached child a few seconds after the window opened. A plain detached start is the fallback. The first window after boot starts it before the daemon is up (`hookWithoutDaemon`), and the listener waits for the daemon. `packages/adapters/grok/src/agent-host.ts` holds the lease reader, `sendMessage` and `sessionStatus` (`ListSessions`); `packages/cli/src/grok-wake.ts` is the listener.
- **What it does.** It runs the shared waker (`turn.wake`) for the window's Conveno session and sends each batch with `SendMessage`, the same framed text the other tools get. A fresh window's session is registered after `SessionStart` ran, so the listener binds the conversation itself (the one session under the window's pid, with no conversation yet). While it listens the daemon reports the tier as `live`, so the `Stop` hook asks for no watcher.
- **The model.** Each message carries the session's `requestedModel` and `modelId`, read from `ListSessions` just before the send. Without them the host runs the turn on its own start model, not the session's, and the turn can end `FAILED` before any output (seen live on 2.0.15). A session with no model in its row gets the message without one. No caller id is sent: the host would make that id the session's client, and it has no sign-in for it. `deliveredAs` is `QUEUE` also when the turn starts at once.
- **Busy and idle.** A turn started this way fires no `UserPromptSubmit` and no `Stop` (checked live on 2.0.15), so after each send the listener polls `ListSessions` (1 s) and calls `turn.end` without continuing once the host says idle. A status that is not idle (running, waiting for the person) counts as busy.
- **Before the first prompt.** A window that has not run a turn yet is not woken: its session has no model, and a woken turn there fails with "Model unavailable". Messages wait in the inbox until the first prompt typed in the window; after that the listener wakes it.
- **Gates.** Version 2.0.15 or later (`agentHostSupported`, read with `grok --version`; an unreadable version goes on and the status probe decides), a lease that names a Unix socket or a Windows pipe, an interactive run (`GROK_AGENT_HOST_RUN_KIND`), and a host that answers `ListSessions` for the conversation. Anything else ends the listener, and the watcher below serves the window: the `Stop` hook asks for it as before. Three failed sends in a row end it too. A send with no answer in time is reported `unknown` and never sent twice.
- **One listener per window.** A marker file `<data dir>/grok-wake/<conversation id>` holds the listener's pid; a second start for the same conversation exits. The listener ends when the window's process (lease line 1) ends, and when the daemon calls it superseded (`/new`, a resume: the new conversation starts its own at its own `SessionStart`). It logs one line per start and stop, never message text, to `<data dir>/logs/grok-wake.log`. `conveno uninstall` removes the markers.
- **Risk.** The agent host service is Grok's internal API. The version gate and the fallback keep a change there from costing delivery; the socket gives full control of the session to any process of the same user, so Conveno sends only messages the daemon handed this session.

**Idle wake on Grok 1 and as the fallback: the watcher.** Nothing documented lets another process start a turn in an idle session, but every line a persistent `monitor` prints wakes the agent (`xai-grok-tools` `monitor/tool.rs`; 20-background-tasks.md). So the rules file asks the agent to run `conveno watch <session name>` in one persistent monitor (it finds the name with the `whoami` tool). The watcher is `packages/cli/src/watch.ts`; it runs the shared waker and prints one `[conveno]` line per message, with the full text left in the inbox. While a session has a connected watcher the daemon reports its tier as `live`.

- **The first turn.** The `Stop` hook makes the watcher deterministic. At a genuine turn end, when the daemon's tier for the session is not `live`, the payload's `backgroundTasks` lists no monitor running `watch`, and `stopHookActive` is false, the same output asks the model to start the watcher now. `stopHookActive` is the guard: one ask per stop chain. If the model skips it, the next turn end asks again. The ask is not made in a subagent or at the session-end fire. In a one-shot run (`grok -p`) the ask still happens once; the watcher then prints that the run is one-shot and ends, because a one-shot run waits for persistent monitors (`headless.rs`, `cli.rs`).
- **Limits.** A line is cut by Grok at 500 bytes and a batch at 3000 bytes (`monitor/event.rs`, `monitor/types.rs`); the watcher measures UTF-8 bytes and keeps lines at 480 and a batch at 2900, so text in any script is never cut mid-way by Grok. At most 5 message lines print per wake, then a count of the rest. Grok also ends a monitor that prints too fast, so the watcher prints nothing while it waits.
- **No stderr.** A stderr line wakes the agent too, so the watcher writes only `[conveno]` lines on stdout, and only on fatal exit besides messages. If a line cannot be written, the batch is requeued.
- **Daemon down.** The watcher waits for the daemon in silence (2 s, doubling to 30 s), up to 5 minutes, then prints one line saying not to start it again and exits. This stops a start, exit, wake, start loop. The next `Stop` asks for a watcher again when the daemon is back. Other end lines (`superseded`, session offline, CLI exited) also say not to start it again; the rules file tells the agent to obey that.

## Busy and idle

Grok's hooks guide lists five registrations for a complete busy and idle indicator (10-hooks.md, "A complete busy and idle indicator"). Conveno installs them, and four more:

| Hook | What Conveno does |
| --- | --- |
| `UserPromptSubmit` | `turn.start`: the session is busy. Fires for typed prompts and for automatic wakes. Output is discarded; no messages are taken. |
| `Stop` | `turn.end`: idle, or hands over messages (above) |
| `StopFailure` | `turn.end` without continuing: a failed turn does not leave the session busy |
| `StopCancelled` | the same, after Ctrl+C, a declined tool call, or `max_turns` |
| `Notification` (matcher `idle_prompt`) | the backstop: fires after any turn end, interrupted or failed ones too, and again once the session has settled |
| `SessionStart` | moves the window's session to the conversation and starts the listener |
| `SessionEnd` | clears a turn that never reported its end |
| `Notification` (matcher `permission_prompt`, `elicitation_dialog`) | sets the `grok-permission` or `grok-question` need: the session is waiting for you |
| `PreToolUse` (matcher `ask_user_question`) | sets the `grok-question` need before Grok asks the person a question |

Events from a subagent (`subagentType` set) are skipped. The guide also says to track `promptId`, because a cancelled turn's report can arrive after the next prompt starts. Conveno does not: a late idle report can mark a busy session idle until its next tool result or turn end corrects it.

## Sources

- Hooks: `10-hooks.md` (locations, JSON format, events, stdin fields, Stop Decision Control, StopFailure and StopCancelled, busy and idle indicator, PostToolUse output, UserPromptSubmit limit, exit codes, timeouts)
- Configuration: `05-configuration.md`, `26-config-reference.md` (`$GROK_HOME`, `[mcp_servers.<name>]`, `[permission]`)
- Permissions: `22-permissions-and-safety.md`; rules: `12-project-rules.md`; background tasks and monitors: `20-background-tasks.md`
- Source: `xai-grok-tools` `monitor/{tool,event,types}.rs`, `xai-grok-hooks` (`discovery.rs`, `runner/command.rs`), `xai-grok-config/src/shell.rs`
- The agent-host listener was checked live on Grok 2.0.15 (Linux and Windows). The Grok 1 monitor watcher is from the docs and source only.

## ACP helper

`conveno spawn grok` runs `grok agent --no-leader stdio`, using the ACP server built into Grok. No extra adapter needs to be installed. Delivery works over ACP rather than hooks, so the hooks described above do not run for an ACP helper. See `packages/protocol/PROTOCOL.md`, section 5.8.

The launch configuration is documented from source and has not been tested with a signed-in Grok session.
