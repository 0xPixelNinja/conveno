# @conveno/adapter-claude

Conveno adapter for Claude Code. Exports `claudeAdapter` (named and default), an `Adapter` from `@conveno/core`. Delivery tier: `next_turn`; in auto mode also end of turn and idle wake.

## What it installs

1. MCP server `conveno` at user scope, in `~/.claude.json` under `mcpServers`:
   `{ "type": "stdio", "command": "<conveno>", "args": [..., "mcp", "--cli", "claude"], "env": {} }`.
   The plan's `viaCommand` is `claude mcp add --scope user conveno -- <conveno command> mcp --cli claude`; the file change is the equivalent before/after.
2. Hooks in `~/.claude/settings.json`:

   | Event | Handlers |
   | --- | --- |
   | `SessionStart` | `<conveno> hook claude SessionStart` (`timeout: 5`), then the listener |
   | `UserPromptSubmit` | `<conveno> hook claude UserPromptSubmit` (`timeout: 5`) |
   | `Stop` | `<conveno> hook claude Stop` (`timeout: 5`), then the listener |

   `PermissionRequest` (`<conveno> hook claude PermissionRequest`, `timeout: 100`) is added only when asked for (`conveno init --with-permission-relay`, or the first `conveno permissions relay on`). It is the **experimental** permission relay (`src/permissions.ts`): Claude Code runs it when it is about to ask the user for a permission, and with the relay off for the session (the default) it prints nothing, so the normal prompt appears. With the relay on it asks the orchestrator and prints `hookSpecificOutput.decision.behavior` `allow` or `deny`, or nothing when no answer comes in about 80 seconds. See `SECURITY.md`.

   The listener is `{ "type": "command", "command": "<conveno> hook claude Listen", "asyncRewake": true, "timeout": 86400 }`. Each handler sits in its own matcher group without a matcher.

Existing keys, servers and hooks are left alone. Indentation and trailing newline of the existing file are kept. Planning again after an install returns no changes. A stale conveno path from an earlier install is replaced, not duplicated. Uninstall removes only the `conveno` server and hook handlers whose command ends in `hook claude SessionStart`, `UserPromptSubmit`, `Stop` or `Listen`. An install from 0.1.x (no `Stop` hook, no listener) shows as `needs update` in `conveno doctor` until `conveno init` runs again.

Invalid JSON, a non-object top level, or a non-object `hooks` or `mcpServers` makes `plan` throw an error that names the file and changes nothing.

If `CLAUDE_CONFIG_DIR` is set, both files live in that directory (`.claude.json` and `settings.json`).

## Hook output

`hook(event, input, ctx)` looks up the session with `session.byHost({ pid })`, where `pid` is the CLI process above the hook.

- `SessionStart`: calls `message.deliver` and, when messages exist, prints
  `{ "hookSpecificOutput": { "hookEventName": "SessionStart", "additionalContext": "<formatHookContext(messages)>" } }`.
- `UserPromptSubmit`: calls `turn.start` (the session is busy, and what it sends starts a new chain), then the same as `SessionStart` with `hookEventName: "UserPromptSubmit"`.
- `Stop`: calls `turn.end`. In auto mode with messages waiting it prints `{ "decision": "block", "reason": "<formatContinuation(...)>" }`, which keeps Claude going with them. When the input has `stop_hook_active: true` (Claude is already continuing because of a Stop hook) it calls `turn.end` with `allowContinue: false` and never blocks; anything waiting is then picked up by the listener armed on the same Stop, as a new turn that counts against Conveno's auto-mode limit.
- `Listen` (background, `asyncRewake`): `waitForWork` from `@conveno/core`. When the daemon hands it messages (auto mode on, not paused, session idle) it writes the framed prompt to stderr and exits 2, which wakes Claude even when idle. It exits 0 and prints nothing when a newer listener replaces it, the session goes offline, Claude Code exits (it checks the host pid every 2 s), the daemon connection breaks, or after 23 h 55 min, five minutes before Claude Code's `timeout` would kill it.

Any error, unknown event or missing session gives empty output and exit code 0. Only `Listen` ever exits 2, and only with a framed prompt: `conveno hook` exits 0 on every failure (no daemon, bad input, an exception), and a missing `conveno` makes the shell exit 127, not 2, so a broken install cannot wake Claude over and over (the failure the 2.1.287 changelog entry about `asyncRewake` describes).

## Auto mode on Claude Code

| Tier | How | Needs |
| --- | --- | --- |
| Next turn | `SessionStart` and `UserPromptSubmit` add `additionalContext` | nothing |
| End of turn | `Stop` returns `decision: "block"` with the messages as `reason` | auto mode |
| Idle wake | the `Listen` hook (`asyncRewake`) exits 2 with the messages on stderr | auto mode |

The listener is armed on `SessionStart` and on every `Stop`, so each turn re-arms it and the newest replaces the one before (`turn.wake` with a fresh listener id). One listener runs per open session: a Node process that waits on the daemon's event subscription. After Esc interrupts a turn Claude Code runs no `Stop` hook, so the session counts as busy until the next prompt and is not woken in the meantime.

Not verified against a running Claude Code: the listener and the `Stop` block were tested with the real daemon, the real `conveno hook` binary under `sh -c` and fake host processes, not inside Claude Code itself.

## Sources

Checked 2026-11-27.

- MCP, `claude mcp add --scope user`, `~/.claude.json`: https://code.claude.com/docs/en/mcp
- Hooks format, SessionStart and UserPromptSubmit input and `additionalContext` output, timeout in seconds: https://code.claude.com/docs/en/hooks
- Stop input (`stop_hook_active`), `decision: "block"` with `reason`, the 8-continuation cap: https://code.claude.com/docs/en/hooks ("Stop input", "Stop decision control"); `reference/docs/claude-code/code.claude.com__llms-full.txt` around line 129903
- `asyncRewake`: "runs in the background and wakes Claude on exit code 2", stderr shown as a system reminder; "an `asyncRewake` hook that exits with code 2 wakes Claude immediately even when the session is idle"; "Claude Code still enforces `timeout` on a hook you run with `asyncRewake`": https://code.claude.com/docs/en/hooks ("Command hook fields", "Run hooks in the background"); `reference/docs/claude-code/code.claude.com__llms-full.txt` lines 127418, 131250, 131327
- Default command hook timeout 600 s and no documented maximum: same page, "Common fields"

- PermissionRequest input (`tool_name`, `tool_input`, `cwd`) and decision output (`hookSpecificOutput.decision.behavior`): https://code.claude.com/docs/en/hooks#permissionrequest
- Settings file locations, `CLAUDE_CONFIG_DIR`: https://code.claude.com/docs/en/settings

Dependency: `jsonc-parser` (already used by the OpenCode adapter). The file fallback edits the existing text with `modify` and `applyEdits`, so only our keys change; duplicate keys, string escapes, key order and line endings elsewhere stay byte for byte. Claude Code rewrites `~/.claude.json` constantly, so a whole-file rewrite would lose or reformat its data.

The docs do not show the exact user-scope layout of `~/.claude.json`. The `mcpServers` top-level key and the `type`/`command`/`args`/`env` entry shape follow what `claude mcp add` writes; verify with `claude mcp get conveno`.

## Hook command quoting on Windows

Hook commands in shell form are run by Git Bash on Windows, or by PowerShell when Git Bash is not installed (https://code.claude.com/docs/en/hooks, "Exec form and shell form": "`sh -c` on macOS and Linux, Git Bash on Windows, or PowerShell when Git Bash isn't installed"). When the CLI finds that `conveno` on PATH is this install, the command is plain `conveno hook claude SessionStart`, which every shell parses, and the rest of this section does not apply. Otherwise the adapter writes the command for bash and uses forward slashes in every Windows path, for example `"C:/Program Files/nodejs/node.exe" "C:/Users/x/AppData/Roaming/npm/node_modules/@conveno/cli/dist/bin.js" hook claude SessionStart`. A backslash would otherwise need doubling inside the JSON string and again for bash, which is how `C:\\Program Files` ended up in the command before. Windows accepts `/` in every path Node and Git Bash use, so the command means the same file with nothing to escape. Paths without spaces are left unquoted. The MCP entry in `~/.claude.json` is not run through a shell and keeps native paths.

Not covered: without Git Bash, Claude Code runs the command in PowerShell, where a line that starts with a quoted string is a parse error (the docs' "Common Windows errors" describe the same failure). Install Git for Windows, which Claude Code uses by default. The docs also describe an exec form (`args` field, no shell); it is not used because the docs do not say which Claude Code version added it. The shell was read from the docs only and not run on Windows.

## Peek

Claude Code writes each session to `<config dir>/projects/<project>/<session-id>.jsonl` (`<project>` is the working directory with every character that is not a letter or digit turned into `-`; Windows can use a hash). Hooks receive `session_id` and `transcript_path`, which the adapter sends to the daemon so peek reads the exact file; without them it picks the newest file of the directory written since the session started, and checks the `cwd` inside files when the directory name is a hash. The record format is internal to Claude Code, so the reader takes only user and assistant text, tool calls and tool results, and skips sub-agent, meta and reasoning records. Sources: https://code.claude.com/docs/en/sessions (reference/docs/claude-code), https://code.claude.com/docs/en/hooks (common input fields).

## ACP worker

`conveno spawn claude --acp` drives Claude Code through `claude-agent-acp`, the ACP adapter maintained by the Agent Client Protocol project (https://github.com/agentclientprotocol/claude-agent-acp, npm `@agentclientprotocol/claude-agent-acp`, Apache-2.0; it replaces the deprecated `@zed-industries/claude-code-acp`). Claude Code has no ACP server of its own, so install the adapter with `npm i -g @agentclientprotocol/claude-agent-acp`; it runs Claude Code through the Claude Agent SDK with your existing Claude Code sign-in. Conveno does not depend on it and does not install it. Without it, `--acp` says what to install and `--headless` falls back to `claude -p`. Delivery to such a worker is over ACP (`session/prompt`), so the hooks above do not run for it. Read from the adapter's repository and npm metadata only; it was not run here, because a handshake needs a Claude Code sign-in. See `packages/protocol/PROTOCOL.md`, section 6.8.
