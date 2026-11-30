# @conveno/adapter-cursor

Conveno adapter for the Cursor CLI, the terminal agent installed with `curl https://cursor.com/install -fsS | bash` (`cursor-agent`, also `agent`). It is not the Cursor editor. Exports `cursorAdapter` (named and default), an `Adapter` from `@conveno/core`. Delivery tier: `next_turn`, with the limit described below.

## What it installs

| Piece | Where | Content |
| --- | --- | --- |
| MCP server | `~/.cursor/mcp.json` | `mcpServers.conveno` = `{ "type": "stdio", "command": "<conveno>", "args": [..., "mcp", "--cli", "cursor"] }` |
| Tool approval | `cli-config.json` | `"Mcp(conveno:*)"` added to `permissions.allow` |
| Hooks | `~/.cursor/hooks.json` | `sessionStart`, `postToolUse` and `stop` command hooks running `<conveno command> hook cursor <event>`, `timeout: 5` (seconds), `"loop_limit": null` on `stop`, and `"version": 1` when the file has none |

- There is no `cursor-agent mcp add`, so the MCP change has no `viaCommand` and all three files are edited directly.
- `mcp.json` and `hooks.json` are always read from `~/.cursor`. `CURSOR_CONFIG_DIR` and, on Linux and BSD, `XDG_CONFIG_HOME` (as `$XDG_CONFIG_HOME/cursor`) move only `cli-config.json`; `CURSOR_CONFIG_DIR` wins. The adapter follows exactly that.
- Without the allow rule, Cursor asks before each MCP tool call, and `cursor-agent -p` rejects the call because it cannot ask (https://cursor.com/docs/mcp.md "Tool approval", https://cursor.com/docs/cli/headless.md). `Mcp(server:tool)` with `*` wildcards is the documented rule (https://cursor.com/docs/cli/reference/permissions.md). It covers only the `conveno` server. If `cli-config.json` does not exist yet, the adapter writes the smallest file the configuration page documents as valid (`version`, `editor.vimMode`, `permissions`), and Cursor fills in the rest.
- `plan` returns an empty list when everything is installed. A moved `conveno` command replaces the old entries instead of adding to them. `uninstallPlan` removes the `conveno` server, the allow rule, and the hook entries whose command ends in `hook cursor sessionStart`, `hook cursor postToolUse` or `hook cursor stop`. Everything else stays. `uninstallPlan(env, baseline)` also takes the files as they were before the install (from the backup, when a file changed since `init`), so a hook list or `hooks` object that was already there stays, empty if need be; without a baseline an emptied list is taken to be Conveno's and goes.
- Edits are made on the file's own text. Only the touched key or array item changes; a new item is written in the layout of its neighbour, and comments, key order, indentation and line endings elsewhere stay byte for byte. The adapter reads the files as JSON with comments and trailing commas allowed, so a hand-edited file is not rejected. Invalid JSON, a non-object top level, or a wrongly typed `hooks`, `mcpServers`, `permissions` or `permissions.allow` makes `plan` throw an error that names the file and changes nothing.
- Detection runs `cursor-agent --version`, then `agent --version`. The short name is accepted only when it prints a Cursor version (a date and a commit, such as `2026.11.22-e9042b2`).

## Hook output

Cursor runs the hook command with a JSON object on stdin and reads JSON on stdout. The adapter ignores the input, finds the session by the CLI process above the hook (`session.byHost`), takes undelivered messages (`message.deliver`), and prints, for both events:

```json
{ "additional_context": "<formatHookContext output>" }
```

For `sessionStart` Cursor adds it to the conversation's initial context. For `postToolUse` it adds it to the conversation after the tool result (https://cursor.com/docs/hooks.md, "sessionStart" and "postToolUse"). Nothing is printed, with exit code 0, when there is no session, no messages, an unknown event, or any error.

### Why not at the next prompt

`beforeSubmitPrompt` is the hook that fires when you submit a prompt, and its output is only `{ "continue": boolean, "user_message": string }`: it can block a prompt, not add to it (https://cursor.com/docs/hooks.md, "beforeSubmitPrompt"). The hooks that can add context are `sessionStart`, `postToolUse` and `postToolUseFailure`. So a message reaches the agent when a new chat starts or after its next tool call. A turn that makes no tool call receives nothing, and the `inbox` tool still works. That is why the tier is `next_turn` with a caveat: in practice most agent turns call a tool.

## End-of-turn and idle delivery

For the auto-continue work. Citations are to https://cursor.com/docs/hooks.md unless noted.

**End of turn: yes, with the `stop` hook.** It "is called when the agent loop ends" with input `{ "status": "completed" | "aborted" | "error", "loop_count": <number> }` and may answer:

```json
{ "followup_message": "<message text>" }
```

When `followup_message` is a non-empty string, "Cursor will automatically submit it as the next user message". Limits:

- `loop_count` is how many times this stop hook has already triggered a follow-up in the conversation, starting at 0. The default cap is 5 automatic follow-ups per script, set per hook with `loop_limit` in `hooks.json` (`"loop_limit": null` removes the cap). So wiring this up means an entry such as `{ "command": "<conveno> hook cursor stop", "loop_limit": null }`, and the adapter has to decide a safe limit itself. `loop_limit` is a Cursor-format field; Claude-format hooks that Cursor loads from `.claude/settings.json` have no limit by default.
- When several hooks answer, "the last response wins" for fields such as `followup_message` (the configuration section), with the priority Enterprise, Team, Project, User, and a lower-priority source overriding a higher one for these fields.
- Claude-style stop answers also work and are treated as a follow-up: `{ "decision": "block", "reason": "..." }`, flat or inside `hookSpecificOutput` (https://cursor.com/docs/reference/third-party-hooks.md, "Stop / SubagentStop Response Formats"). The native `followup_message` is the one to use.
- `subagentStop` has the same `followup_message` (only consumed when its `status` is `completed`) and the same limit.
- The `stop` hook runs in the CLI: the home folder table lists `~/.cursor/hooks.json` as read by the CLI (https://cursor.com/docs/customize-cursor.md, "What each surface reads from your home folder"). The `stop` entry in the hook list applies to Agent Chat operations.
- Installed. In auto mode (`conveno auto`, PROTOCOL.md section 6.7) the `stop` hook calls `turn.end` and answers `followup_message` with the waiting messages, framed as for Claude Code and Codex. Only a turn whose `status` is `completed` continues; `aborted` and `error` only record the end, so stopping the agent by hand stops it. Without auto mode, or with nothing waiting, it prints nothing.
- `loop_limit: null` on our entry. Cursor's default of 5 counts follow-ups across the conversation, which would end auto mode for good after five tasks. Conveno's own limit applies instead: 20 automatic turns per rolling hour, and per chain of automatic turns with no person in between.
- Like Codex, Cursor has no idle wake (below), so the hook continues also after a turn that was itself a follow-up: a message that arrives during it would otherwise wait for the user.
- No hook marks a turn you type as started (`beforeSubmitPrompt` cannot add context, so it is not installed). The session shows `idle` in `conveno status` during such a turn, and the messages it sends then start a new chain, as they should.

**Idle session: there is no hook that fires on idle, and nothing documented wakes a running interactive session from outside.** The hooks list has no idle or notification event, and the Claude `Notification` hook is listed as not supported (third-party hooks, "Supported Features"). What the documentation does offer for starting work in an existing chat is:

- `cursor-agent --resume [chatId] -p "<prompt>"` (https://cursor.com/docs/cli/reference/parameters.md): a new headless turn in that chat. Whether it can run while another process has the same chat open in the terminal is not documented.
- `cursor-agent acp`, an Agent Client Protocol server over stdio (https://cursor.com/docs/cli/acp.md): a client sends `session/prompt` to a session it started or loaded with `session/load`. That drives a session the client owns, not one a user is typing into.

## Headless and session facts

- `-p` / `--print` runs non-interactively with all tools; `--output-format text|json|stream-json`; `--force` / `--yolo` runs every action; `--approve-mcps` approves all MCP servers; `--trust` trusts the workspace; `--resume [chatId]`, `--continue`, `--workspace <path>` (https://cursor.com/docs/cli/reference/parameters.md, https://cursor.com/docs/cli/headless.md).
- Session storage is not documented. The hook input carries `conversation_id` (stable across turns), `generation_id` (changes with each user message), and `transcript_path` (null when transcripts are off) (https://cursor.com/docs/hooks.md, "Input (all hooks)").
- Hook scripts get `CURSOR_PROJECT_DIR`, `CURSOR_VERSION`, `CURSOR_TRANSCRIPT_PATH` in the environment.

## Verified and not verified

Checked with `cursor-agent` 2026.11.22-e9042b2 on Linux, not signed in:

- Live: `agent mcp list` shows `conveno: ready` for the entry this adapter writes to `~/.cursor/mcp.json`, and `agent mcp list-tools conveno` lists the eight Conveno tools. `CURSOR_CONFIG_DIR` does not move `mcp.json` (a server in that directory is not read), and moves `cli-config.json`; `XDG_CONFIG_HOME` moves `cli-config.json` to `$XDG_CONFIG_HOME/cursor/`, and `CURSOR_CONFIG_DIR` wins when both are set. A minimal `cli-config.json` is kept as written, and the CLI's own file keeps its layout when the allow rule is appended. `agent mcp enable conveno` reports the user-scope server as already enabled and approved. Detection: `cursor-agent --version` and `agent --version` both print `2026.11.22-e9042b2`.
- From the documentation only: that the CLI runs `hooks.json` hooks and honors `additional_context` and `followup_message`, the `Mcp(conveno:*)` rule's effect, and everything about Windows. Running an agent turn needs a Cursor account, so none of the hook behavior was run.

## Hook command quoting on Windows

The Cursor hooks page says that "on Windows, the desktop app runs hook commands through PowerShell and pipes the JSON into the command" (https://cursor.com/docs/hooks.md, "Command-Based Hooks"). It does not say what the CLI uses. When `conveno` on PATH is this install, the command is plain `conveno hook cursor postToolUse`, which every shell parses. Otherwise, on Windows the command is written for PowerShell: single quotes around any word with a space, `&` in front when the line starts with a quoted word (PowerShell reads a line that starts with a quoted string as an expression), and forward slashes in paths, for example `& 'C:/Program Files/nodejs/node.exe' 'C:/Users/x/AppData/Roaming/npm/node_modules/@conveno/cli/dist/bin.js' hook cursor postToolUse`. If the CLI on Windows turns out to use cmd.exe, the `&` form fails for a Node path that contains a space. The MCP entry is not run through a shell and keeps native paths. Not run on Windows.

## Sources

Checked 2026-11-30.

- Hooks (events, `hooks.json` locations and format, input and output, `loop_limit`, `timeout`, exit codes): https://cursor.com/docs/hooks.md
- Third-party hook compatibility: https://cursor.com/docs/reference/third-party-hooks.md
- MCP (`mcp.json`, `~/.cursor/mcp.json`, stdio fields, tool approval): https://cursor.com/docs/mcp.md and https://cursor.com/docs/cli/mcp.md
- CLI configuration (`cli-config.json` locations, `CURSOR_CONFIG_DIR`, `XDG_CONFIG_HOME`) and permissions: https://cursor.com/docs/cli/reference/configuration.md, https://cursor.com/docs/cli/reference/permissions.md
- What the CLI reads from the home folder: https://cursor.com/docs/customize-cursor.md
- CLI flags, headless use, ACP: https://cursor.com/docs/cli/reference/parameters.md, https://cursor.com/docs/cli/headless.md, https://cursor.com/docs/cli/acp.md

Dependency: `jsonc-parser`, to read files that allow comments and to locate the nodes the adapter edits.

## ACP worker

`conveno spawn cursor --acp` runs `agent acp` (or `cursor-agent acp`), the Cursor CLI's ACP server on stdio (https://cursor.com/docs/cli/acp). Sign in once with `agent login` first; Conveno never calls `authenticate`. The docs note that team-level MCP servers from the Cursor dashboard are not loaded in ACP mode; Conveno passes its own MCP server in `session/new`. Read from the docs only; the Cursor CLI was not available here. See `packages/protocol/PROTOCOL.md`, section 6.8.
