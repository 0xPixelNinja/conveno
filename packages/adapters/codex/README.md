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
- Codex 0.149.0 or newer is needed (`minimum` in `packages/core/src/compat.json`): it added `codex queue` and runs messages queued by another process. `conveno doctor` warns about an older Codex and changes nothing. Codex before 0.150.0 has no `Interrupt` event and skips that entry without a warning (checked with 0.149.0).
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
| Idle wake | `codex queue --thread <id> --message=<text>` (daemon) |

No Codex hook can start a turn in an idle session, so Conveno does it from the daemon: `codex queue --thread <id> --message=<text>` starts a turn as if you had typed the message. A `Stop` hook that waits for work would show the turn as running, stop the user from typing and make Esc interrupt a hook, so Conveno does not use one. In auto mode a session also gets waiting messages when its current turn ends, or with the next prompt the user types; `conveno status` and `list_sessions` show its unread count.

Unlike Claude Code, the `Stop` hook also continues when `stop_hook_active` is true. A message that arrives during a continuation would otherwise wait for a person, since a message arriving then would otherwise wait for the next prompt. Codex has no cap of its own on Stop continuations in the source read; Conveno's auto-mode limit (20 automatic turns per hour, and per chain) bounds it.

### Limits of the idle wake

- `codex queue` stores the message; Codex runs it when the thread is idle. After an interrupted turn (Esc) Codex leaves queued items waiting (`ext/queue/src/service.rs`, `wake_if_loaded` skips `AgentStatus::Interrupted`) until the user continues the thread; it then runs them after that turn. The `Interrupt` hook tells Conveno at once: what the last wake handed over counts as unread right away, the session shows as idle, and Conveno does not queue more until a turn starts (new messages wait for the next prompt). Without the hook (Codex before 0.150.0, or hooks not yet approved), a wake with no turn after 30 s counts as unread in `conveno status` until a turn starts.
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
- Minimum version: upstream release notes `rust-v0.149.0` (#39092 `codex queue`, #39034 dispatch of messages queued by other processes)
- Source: https://github.com/openai/codex

## Hook command quoting on Windows

The Codex hooks page (https://learn.chatgpt.com/docs/hooks) does not say which shell runs a hook command. The source does: `codex-rs/hooks/src/engine/command_runner.rs` (`build_command`, `default_shell_program`) runs `%COMSPEC% /C "<command line>"`, falling back to `cmd.exe`, on Windows, and `$SHELL -lc` elsewhere. When `conveno` on PATH is this install, the command is plain `conveno hook codex SessionStart` and none of the quoting below applies. Otherwise, on Windows the command is written for cmd.exe: words with spaces in double quotes, and forward slashes in paths, for example `"C:/Program Files/nodejs/node.exe" "C:/Users/x/AppData/Roaming/npm/node_modules/@conveno/cli/dist/bin.js" hook codex SessionStart`. cmd.exe runs a quoted program path with forward slashes, and the outer quotes that Codex adds around the whole line are stripped by `/C`. Paths without spaces are left unquoted. The docs also list a `commandWindows` override, which is not needed. Read from the docs and source only, not run on Windows.

## ACP worker

`conveno spawn codex` drives Codex through `codex-acp`, the ACP adapter maintained by the Agent Client Protocol project (https://github.com/agentclientprotocol/codex-acp, npm `@agentclientprotocol/codex-acp`, Apache-2.0), which is built on the Codex app server (`codex-rs/app-server` in the upstream source). Codex itself has no ACP mode. Conveno does not bundle the adapter: it uses `codex-acp` from PATH, or, if you agreed in `conveno setup`, runs the version pinned in `compat.json` with `npx -y`. Without either, spawn says what to install. It uses your Codex sign-in.

The adapter package bundles its own `@openai/codex`, which can be older or newer than yours. Conveno sets `CODEX_PATH` to the `codex` on your PATH, so a worker runs the same Codex as your windows (codex-acp README, "CODEX_PATH"; on Windows it starts a `.cmd` shim through cross-spawn). A `CODEX_PATH` you set yourself is kept; with no `codex` on PATH the bundled one runs.

Over ACP an idle Codex worker is woken the moment a message arrives, which the hooks cannot do. See `packages/protocol/PROTOCOL.md`, section 5.8.
