# @conveno/adapter-codex

Conveno adapter for the OpenAI Codex CLI. Exports `codexAdapter` (also the default export), an `Adapter` from `@conveno/core`. Delivery tier: `next_turn`; in auto mode also end of turn and idle wake through `codex queue`.

## What it configures

| Piece | Where | Content |
| --- | --- | --- |
| MCP server | `~/.codex/config.toml` | `[mcp_servers.conveno]` with `command = "<conveno command>"`, `args = [..., "mcp", "--cli", "codex"]` and `default_tools_approval_mode = "approve"` |
| Hooks | `~/.codex/hooks.json` | `SessionStart`, `UserPromptSubmit` and `Stop` command hooks running `<conveno command> hook codex <event>`, `timeout = 5` (seconds), and, only when asked for (`conveno init --with-permission-relay`, or the first `conveno permissions relay on`), a `PermissionRequest` hook with `timeout = 100`, the **experimental** permission relay (`src/permissions.ts`). Codex runs it when it is about to ask for approval. With the relay off for the session (the default) it prints nothing and Codex shows its normal prompt. With it on, the orchestrator's `allow` or `deny` is printed as `hookSpecificOutput.decision.behavior`; Codex reads `updatedInput`, `updatedPermissions` and `interrupt` as errors for this event, so they are never printed. Source: https://developers.openai.com/codex/hooks (PermissionRequest). For `apply_patch` the relay reads the files out of the patch. SECURITY.md has the threat model. |

- `default_tools_approval_mode` is Codex's per-server setting for MCP tool approval (`auto`, `prompt`, `writes` or `approve`). With the default `auto`, Codex asks before any tool that does not declare itself read-only and closed-world, and `codex exec` cannot ask, so it blocks the call. `approve` stops the question for the `conveno` server only; no other server and no global approval policy is touched. Conveno's tools only exchange messages between the user's own sessions. The plan says so in plain words. A mode the user already set on the `conveno` server is kept.
- The MCP change has no `viaCommand`. `codex mcp add` has no flag for the approval mode (`AddArgs` in `codex-rs/cli/src/mcp_cmd.rs`), so the whole entry is written to the file. Uninstall edits the file too.
- `plan` returns an empty list when everything is already installed. If the conveno command path changed, the existing entries are replaced, not duplicated.
- `uninstallPlan` removes only the `conveno` MCP table and handlers whose command ends in `hook codex SessionStart`, `hook codex UserPromptSubmit` or `hook codex Stop` or `hook codex PermissionRequest`. Other hooks and servers stay.
- Config is read from `<home>/.codex`. `CODEX_HOME` is not read; pass a different `home` in `AdapterEnv` if needed.
- Malformed TOML or JSON makes `plan` and `uninstallPlan` throw an error that names the file; nothing is changed.

## TOML editing

`@decimalturn/toml-patch` (maintained fork of `toml-patch`) keeps comments but rewrites new entries as dotted inline tables and leaves an empty `[mcp_servers]` header after removal. So the adapter edits text directly: it appends its own `[mcp_servers.conveno]` table, or removes that table and its subtables, leaving the rest of the file byte for byte. It parses the result and compares it with the expected data. Only if they differ (for example `conveno` is defined inline under `[mcp_servers]`) does it fall back to `toml-patch`, which still preserves comments.

## Hook contract

Codex runs the command with a JSON object on stdin. The adapter ignores that input and finds the session by the CLI process above the hook (`session.byHost`), takes undelivered messages (`message.deliver`), and prints, for both events:

```json
{"hookSpecificOutput":{"hookEventName":"SessionStart","additionalContext":"<formatHookContext output>"}}
```

`hookEventName` is `UserPromptSubmit` for that event, which also calls `turn.start` first. It prints nothing and exits 0 when there is no session, no messages, an unknown event, or any error.

`Stop` calls `turn.end`. In auto mode with messages waiting it prints `{"decision":"block","reason":"<formatContinuation output>"}`. Codex turns a blocking Stop's `reason` into a continuation prompt and runs it in the same turn (`codex-rs/core/src/session/turn.rs`: the `stop_outcome.should_block` branch records the hook prompt and continues the loop with `stop_hook_active = true`). The output shape is `StopCommandOutputWire` in `codex-rs/hooks/src/schema.rs` (`decision` is `"block"`, `reason` must be non-empty; `parse_stop` in `codex-rs/hooks/src/engine/output_parser.rs`).

## Auto mode on Codex: end of turn, no idle wake

| Tier | How |
| --- | --- |
| Next turn | `SessionStart` and `UserPromptSubmit` add `additionalContext` |
| End of turn | `Stop` returns `decision: "block"` (auto mode) |
| Idle wake | `codex queue --thread <id> --message=<text>` (daemon) |

Codex has no hook that can start a turn in an idle session. The only way to keep a Codex session waiting for work is a `Stop` hook that does not return: Codex shows the turn as running while it waits, the user cannot type, and Esc would have to interrupt a hook. Conveno does not do that. A Codex session in auto mode gets waiting messages when its current turn ends, or with the next prompt the user types; `conveno status` and `list_sessions` show its unread count.

Unlike Claude Code, the `Stop` hook also continues when `stop_hook_active` is true. A message that arrives during a continuation would otherwise wait for a person, since nothing can wake Codex later. Codex has no cap of its own on Stop continuations in the source read; Conveno's auto-mode limit (20 automatic turns per hour, and per chain) bounds it.

### Limits of the idle wake

- `codex queue` stores the message; Codex runs it when the thread is idle. After an interrupted turn (Esc) Codex leaves queued items waiting (`ext/queue/src/service.rs`, the dispatcher returns on `AgentStatus::Interrupted`) until the user continues the thread. Conveno cannot tell this from a slow start, so a wake with no turn after 30 s counts as unread in `conveno status` until a turn starts.
- Ephemeral threads (`codex exec --ephemeral`) refuse queueing (`thread_queue_processor.rs`). That session is not woken again; other Codex sessions are.
- A Codex without `queue` (or a running app-server too old for it) also turns the wake off, per session, until the daemon restarts. A failed run (including an argument conflict) is retried later.

Not verified against a running Codex: tested with the real daemon and fake host processes.

Codex asks the user to review and trust new or changed hooks (`/hooks`) before they run, so delivery starts after that step. Until then the `inbox` tool still works.

## Sources

- Stop hook: https://learn.chatgpt.com/docs/hooks ("`decision: "block"` ... creates a new continuation prompt that acts as a new user prompt"), and the source files named in "Hook contract" at tag `rust-v0.172.0` (`reference/src/codex`)
- Hooks: https://learn.chatgpt.com/docs/hooks (locations `$CODEX_HOME/hooks.json` or `~/.codex/hooks.json`, `[hooks]` in `config.toml`, matcher groups, `timeout` in seconds, stdin fields, `hookSpecificOutput.additionalContext`, trust by hash, no feature flag needed)
- MCP: https://learn.chatgpt.com/docs/extend/mcp?surface=cli (formerly https://developers.openai.com/codex/mcp; `[mcp_servers.<name>]` with `command`, `args`, `env`; `codex mcp add <name> -- <command>`; `default_tools_approval_mode` and `tools.<tool>.approval_mode`)
- Config reference: https://developers.openai.com/codex/config-reference (`mcp_servers.<id>.default_tools_approval_mode`: auto, prompt, writes, approve)
- Approval logic: `requires_mcp_tool_approval_for_mode` in `codex-rs/core/src/mcp_tool_call.rs` at tag `rust-v0.172.0` (`approve` never requires approval), and the exec-mode message "interactive approval is unavailable in exec mode" in the same file
- Source: https://github.com/openai/codex

## Hook command quoting on Windows

The Codex hooks page (https://learn.chatgpt.com/docs/hooks) does not say which shell runs a hook command. The source does: `codex-rs/hooks/src/engine/command_runner.rs` (`build_command`, `default_shell_program`) runs `%COMSPEC% /C "<command line>"`, falling back to `cmd.exe`, on Windows, and `$SHELL -lc` elsewhere. When `conveno` on PATH is this install, the command is plain `conveno hook codex SessionStart` and none of the quoting below applies. Otherwise, on Windows the command is written for cmd.exe: words with spaces in double quotes, and forward slashes in paths, for example `"C:/Program Files/nodejs/node.exe" "C:/Users/x/AppData/Roaming/npm/node_modules/@conveno/cli/dist/bin.js" hook codex SessionStart`. cmd.exe runs a quoted program path with forward slashes, and the outer quotes that Codex adds around the whole line are stripped by `/C`. Paths without spaces are left unquoted. The docs also list a `commandWindows` override, which is not needed. Read from the docs and source only, not run on Windows.

## Peek

Codex writes each session to `$CODEX_HOME/sessions/YYYY/MM/DD/rollout-<timestamp>-<thread id>.jsonl` (default `~/.codex`). The first line is `session_meta` with the thread id and `cwd`; messages and tool calls are `response_item` lines. Hooks receive `session_id` and `transcript_path`. Without them the reader matches the `cwd` in the first line, among files written since the session started. Compressed `.jsonl.zst` rollouts are not read. Sources: reference/src/codex `codex-rs/rollout/src/recorder.rs`, `rollout_file_name.rs`, `codex-rs/history/src/rollout_payload.rs`, `codex-rs/protocol/src/models.rs`, `codex-rs/hooks/src/schema.rs`.

## ACP worker

`conveno spawn codex --acp` drives Codex through `codex-acp`, the ACP adapter maintained by the Agent Client Protocol project (https://github.com/agentclientprotocol/codex-acp, npm `@agentclientprotocol/codex-acp`, Apache-2.0), which is built on the Codex app server (`codex-rs/app-server` in the reference clone). Codex itself has no ACP mode. Install the adapter with `npm i -g @agentclientprotocol/codex-acp`; it uses your Codex sign-in. Conveno does not depend on it and does not install it. Over ACP an idle Codex worker is woken the moment a message arrives, which the hooks cannot do. Without the adapter, `--acp` says what to install and `--headless` falls back to `codex exec`. Read from the adapter's repository and npm metadata only, not run here. See `packages/protocol/PROTOCOL.md`, section 6.8.
