# @conveno/adapter-grok

Conveno adapter for Grok, xAI's official `grok-build` CLI (binary `grok`, Apache-2.0, https://github.com/xai-org/grok-build). It is not the community `grok-cli`. Exports `grokAdapter` (also the default export), an `Adapter` from `@conveno/core`. Delivery tier: `inbox`.

## What it configures

| Piece | Where | Content |
| --- | --- | --- |
| MCP server | `$GROK_HOME/config.toml`, default `~/.grok/config.toml` (`%USERPROFILE%\.grok\config.toml` on Windows) | `[mcp_servers.conveno]` with `command` and `args` (`[..., "mcp", "--cli", "grok"]`) |
| Permission | same file | `[[permission.rules]]` with `action = "allow"`, `tool = "mcp"`, `pattern = "conveno__*"`, so the agent can call Conveno's tools without asking |

- One file, one change (`component: "mcp"`). No hooks are installed: see below.
- The two tables are appended as text, so the rest of the file stays byte for byte. The result is parsed and compared with the expected data; only if it differs (for example the user already wrote `rules = [...]` inline under `[permission]`) the adapter falls back to `@decimalturn/toml-patch`, which keeps comments. Removal drops the sections by header, and gives the original bytes back for a file that ended with a newline.
- A permission rule is ours only when it has exactly the keys `action`, `tool` and `pattern` with those values. A rule with more keys is the user's and stays.
- `plan` returns an empty list when both pieces are present. A changed conveno command replaces the server table instead of duplicating it. Extra keys the user added to the server table do not count as a difference; they are dropped only when the table is replaced.
- Malformed TOML makes `plan` and `uninstallPlan` throw an error that names the file; nothing is changed.
- No `viaCommand`: `grok mcp add` has no flag for the permission rule, so the file is edited directly.

## Why `inbox`

Messages reach a Grok session through Conveno's `inbox` tool. The adapter's `hook()` prints nothing. Grok's hooks cannot add text to the next prompt:

- `UserPromptSubmit`: "stdout of an allowing hook is discarded (no `additionalContext`)" (`10-hooks.md`, UserPromptSubmit Decision Control). The hook can only block a prompt you typed.
- `SessionStart` and the other passive events: stdout is ignored.
- `PreToolUse`, `PostToolUse` and `PostToolUseFailure` accept `additionalContext`, but it arrives after a tool call ran and only while the agent is using tools. That is not a prompt-time hook, so it is not used here.

One risk to know about: Grok also loads hooks from `~/.claude/settings.json` by default (`10-hooks.md`, Hook Locations, `[compat.claude] hooks`). With the Claude adapter installed, Grok runs `conveno hook claude SessionStart` and `UserPromptSubmit`, and discards their output. `conveno hook` takes the first process above it that is not a Conveno launcher as the host, which would then be Grok. This was read from the docs and `process-info.ts`, not run, because a Grok turn needs a sign-in. If it is confirmed it would consume messages for a Grok session without showing them; the fix belongs in the shared hook code (check that the session's CLI matches the hook's CLI), not in this adapter.

## End-of-turn and idle delivery

How Grok could continue with a waiting message when the agent finishes, and whether an idle session can be woken. Read from the `grok-build` docs and source at commit `2bdd1d6a`; `grok` 1.0.92 installs and runs without sign-in (`grok --version`, `grok mcp list`, `grok mcp doctor`, `grok inspect`), but a turn needs one, so no hook payload was captured.

**End of turn: `Stop` hook.** A hook in `~/.grok/hooks/*.json` (or `[[hooks.Stop]]` in `config.toml`):

```json
{"hooks":{"Stop":[{"hooks":[{"type":"command","command":"conveno hook grok Stop","timeout":5}]}]}}
```

runs when the agent is about to finish a turn. Stdin is camelCase JSON with the common fields `hookEventName` (`stop`), `hook_event_name` (`Stop`), `sessionId`, `cwd`, `workspaceRoot`, `timestamp`, `permissionMode`, `promptId`, plus `stopHookActive` and `lastAssistantMessage` (clipped at 32,768 characters) and a `reason`: `end_turn` for a real turn end, and `channel_closed` or `shutdown` for the extra fire at session end, whose output is ignored. To continue, print one of:

```json
{"decision":"block","reason":"<text>"}
{"hookSpecificOutput":{"hookEventName":"Stop","additionalContext":"<text>"}}
```

The first is fed to the model as a user message, the second as hook feedback; both start another round in the same turn. Exit code 2 with the text on stderr also blocks. Limits: `stopHookActive` is true while the agent is already continuing because of an earlier block this turn; after 8 continuations in one turn Grok overrides the hook and ends the turn, and the counter resets on the next user prompt. Text over 10,000 characters is clipped. The gate runs only for genuine completions (not after Ctrl+C, a refusal or the turn limit; an API error fires `StopFailure` and a cancelled turn `StopCancelled`, both observe-only). The default timeout for `Stop` is 600 seconds, and any hook failure fails open, so the agent just stops.

**During a turn.** `PostToolUse` with `{"hookSpecificOutput":{"hookEventName":"PostToolUse","additionalContext":"<text>"}}` (and `PreToolUse`, same shape) adds a note next to the tool result, wrapped in a reminder tag that names the hook. Output from a hook that exits non-zero loses its `additionalContext`.

**Idle wake: no supported path.** Nothing documented lets another process start a turn in an idle interactive session.

- Grok wakes itself for background work: a finished background command or subagent, a monitor event, or a `/loop` timer starts a turn (`20-background-tasks.md`). Hooks do not take part, and these are not a message channel.
- `grok agent` serves ACP over stdio, WebSocket (`serve --bind`, `--secret`), or through a shared leader process (`--leader`, socket `~/.grok/leader.sock`, `grok leader list`). In leader mode, which is opt in (`--leader` or `[cli] use_leader`), a second client can attach to a session and drive a turn, and the turn streams into the first client's screen (`leader_two_clients_shared_session.rs` in `xai-grok-pager-pty-harness`). That is the nearest thing to a wake, but it needs the user to have started Grok in leader mode, and the leader socket protocol is not documented as a public interface. It is not used here.
- `~/.grok/active_sessions.json` lists open TUI sessions (`session_id`, `pid`, `cwd`, `opened_at`), which maps a process to a session but does not send anything (`xai-grok-active-sessions`). The `xai-grok-diag-server` crate serves `/ready`, `/statusz` and `/logs` for the standalone workspace server and takes no prompts.

So an auto-continue integration can use `Stop` with `decision: "block"` at the end of a turn, guarded by `stopHookActive`, and an idle session gets its messages when it next calls `inbox`.

## Sources

- Hooks: `crates/codegen/xai-grok-pager/docs/user-guide/10-hooks.md` (locations, JSON format, events, stdin fields, Stop Decision Control, PreToolUse and PostToolUse output, UserPromptSubmit limit, exit codes, timeouts)
- Configuration: `05-configuration.md`, `26-config-reference.md` (`$GROK_HOME`, `[mcp_servers.<name>]`, `[permission]` and `permission.rules`)
- Permissions: `22-permissions-and-safety.md` (`{ action, tool, pattern }` rules, `tool = "mcp"`, MCP rules in `server__tool` form with `*`, merging of scopes)
- Agent mode and leader: `15-agent-mode.md`, `crates/codegen/xai-grok-pager/src/app/cli.rs`
- Background tasks: `20-background-tasks.md`
- Docs index: https://docs.x.ai/ (`docs.x.ai__llms.txt`), install script https://x.ai/cli/install.sh
- Seen live with `grok` 1.0.92 under a throwaway `HOME`: `conveno init` wrote the file; `grok mcp list` and `grok inspect` show the `conveno` server and two loaded permission rules; `grok mcp doctor` completes the MCP handshake and lists 8 tools; `conveno uninstall` restores the file byte for byte.

## Peek

Grok Build writes `$GROK_HOME/sessions/<url-encoded cwd>/<session id>/chat_history.jsonl` (default `~/.grok`; a long cwd becomes `<slug>-<hash>` with a `.cwd` file). Items are tagged `user`, `assistant`, `tool_result`, `system`, `reasoning` and carry no timestamps. Sources: reference/src/grok-build `xai-dirs/src/lib.rs`, `xai-grok-config/src/paths.rs`, `xai-grok-shell/src/session/persistence.rs`, `xai-grok-sampling-types/src/conversation.rs`. The reader is `src/transcript.ts`, exported as `@conveno/adapter-grok/transcript`.
