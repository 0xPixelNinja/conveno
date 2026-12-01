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
- Without the allow rule, Cursor asks before each MCP tool call, and `cursor-agent -p` rejects the call because it cannot ask (https://docs.grok.com/build/agents-window/mcp.md "Tool approval", [old Cursor CLI page, moved]). `Mcp(server:tool)` with `*` wildcards is the documented rule ([old Cursor CLI page, moved]). It covers only the `conveno` server. If `cli-config.json` does not exist yet, the adapter writes the smallest file the configuration page documents as valid (`version`, `editor.vimMode`, `permissions`), and Cursor fills in the rest.
- `plan` returns an empty list when everything is installed. A moved `conveno` command replaces the old entries instead of adding to them. `uninstallPlan` removes the `conveno` server, the allow rule, and the hook entries whose command ends in `hook cursor sessionStart`, `hook cursor postToolUse` or `hook cursor stop`. Everything else stays. `uninstallPlan(env, baseline)` also takes the files as they were before the install (from the backup, when a file changed since `init`), so a hook list or `hooks` object that was already there stays, empty if need be; without a baseline an emptied list is taken to be Conveno's and goes.
- Edits are made on the file's own text. Only the touched key or array item changes; a new item is written in the layout of its neighbour, and comments, key order, indentation and line endings elsewhere stay byte for byte. The adapter reads the files as JSON with comments and trailing commas allowed, so a hand-edited file is not rejected. Invalid JSON, a non-object top level, or a wrongly typed `hooks`, `mcpServers`, `permissions` or `permissions.allow` makes `plan` throw an error that names the file and changes nothing.
- Detection runs `cursor-agent --version`, then `agent --version`. The short name is accepted only when it prints a Cursor version (a date and a commit, such as `2026.11.22-e9042b2`).

## Hook output

Cursor runs the hook command with a JSON object on stdin and reads JSON on stdout. The adapter finds the session by the CLI process above the hook (`session.byHost`), records the input's `conversation_id` as the session's native id (`session.setNative`, once per chat; the lookup stays by process because the first hook of a new chat carries an id the daemon has not seen), takes undelivered messages (`message.deliver`), and prints, for both events:

```json
{ "additional_context": "<formatHookContext output>" }
```

For `sessionStart` Cursor adds it to the conversation's initial context. For `postToolUse` it adds it to the conversation after the tool result (https://docs.grok.com/build/agents-window/hooks.md, "sessionStart" and "postToolUse"). Nothing is printed, with exit code 0, when there is no session, no messages, an unknown event, or any error.

### Why not at the next prompt

`beforeSubmitPrompt` is the hook that fires when you submit a prompt, and its output is only `{ "continue": boolean, "user_message": string }`: it can block a prompt, not add to it (https://docs.grok.com/build/agents-window/hooks.md, "beforeSubmitPrompt"). The hooks that can add context are `sessionStart`, `postToolUse` and `postToolUseFailure`. So a message reaches the agent when a new chat starts or after its next tool call. A turn that makes no tool call receives nothing, and the `inbox` tool still works. That is why the tier is `next_turn` with a caveat: in practice most agent turns call a tool.

## End-of-turn and idle delivery

For the auto-continue work. Citations are to https://docs.grok.com/build/agents-window/hooks.md unless noted.

**End of turn: yes, with the `stop` hook.** It "is called when the agent loop ends" with input `{ "status": "completed" | "aborted" | "error", "loop_count": <number> }` and may answer:

```json
{ "followup_message": "<message text>" }
```

When `followup_message` is a non-empty string, "Cursor will automatically submit it as the next user message". Limits:

- `loop_count` is how many follow-ups this stop hook has triggered since the user last typed a prompt, starting at 0. Cursor resets it to 0 on every typed prompt and on a new or switched chat (cursor-agent 2026.11.22, `7000.index.js`: `tr.current=0` at prompt submit), so it is not a count for the whole conversation. The default cap is 5 automatic follow-ups per script and typed prompt, set per hook with `loop_limit` in `hooks.json` (`"loop_limit": null` removes the cap). So wiring this up means an entry such as `{ "command": "<conveno> hook cursor stop", "loop_limit": null }`, and the adapter has to decide a safe limit itself. `loop_limit` is a Cursor-format field; Claude-format hooks that Cursor loads from `.claude/settings.json` have no limit by default.
- When several hooks answer, "the last response wins" for fields such as `followup_message` (the configuration section), with the priority Enterprise, Team, Project, User, and a lower-priority source overriding a higher one for these fields.
- Claude-style stop answers also work and are treated as a follow-up: `{ "decision": "block", "reason": "..." }`, flat or inside `hookSpecificOutput` (https://docs.grok.com/build/agents-window/reference/third-party-hooks.md, "Stop / SubagentStop Response Formats"). The native `followup_message` is the one to use.
- `subagentStop` has the same `followup_message` (only consumed when its `status` is `completed`) and the same limit.
- The `stop` hook runs in the CLI: the home folder table lists `~/.cursor/hooks.json` as read by the CLI (https://docs.grok.com/build/agents-window/customize-cursor.md, "What each surface reads from your home folder"). The `stop` entry in the hook list applies to Agent Chat operations.
- Installed. In auto mode (`conveno auto`, PROTOCOL.md section 6.7) the `stop` hook calls `turn.end` and answers `followup_message` with the waiting messages, framed as for Claude Code and Codex. Only a turn whose `status` is `completed` continues; `aborted` and `error` only record the end. Limit: cursor-agent 2026.11.22 does not send `aborted`. After Esc it still runs the hook with `status: "completed"` (`7000.index.js`, the `stop` call is hardcoded `"completed"`), and then does not send the follow-up: it only queues it, and the queue is not run after a user abort (`"user_aborted"!==Is.current` guards the queue). The hook cannot tell this case apart, so messages taken by that `stop` are marked delivered but wait in Cursor's own queue. When Cursor sends them is not verified. Reading `inbox` always works. Without auto mode, or with nothing waiting, it prints nothing.
- `loop_limit: null` on our entry. Cursor's default of 5 counts follow-ups in one chain of automatic turns, which would end auto mode after five tasks without a typed prompt. Conveno's own limit applies instead: 20 automatic turns per rolling hour, and per chain of automatic turns with no person in between.
- Like Codex, Cursor has no idle wake (below), so the hook continues also after a turn that was itself a follow-up: a message that arrives during it would otherwise wait for the user.
- No hook marks a turn you type as started (`beforeSubmitPrompt` cannot add context, so it is not installed). The session shows `idle` in `conveno status` during such a turn, and the messages it sends then start a new chain, as they should.

**Idle session: there is no hook that fires on idle, and nothing documented wakes a running interactive session from outside.** The hooks list has no idle or notification event, and the Claude `Notification` hook is listed as not supported (third-party hooks, "Supported Features"). What the documentation does offer for starting work in an existing chat is:

- `cursor-agent --resume [chatId] -p "<prompt>"` ([old Cursor CLI page, moved]): a new headless turn in that chat. Whether it can run while another process has the same chat open in the terminal is not documented.
- `cursor-agent acp`, an Agent Client Protocol server over stdio ([old Cursor CLI page, moved]): a client sends `session/prompt` to a session it started or loaded with `session/load`. That drives a session the client owns, not one a user is typing into.

## Headless and session facts

- `-p` / `--print` runs non-interactively with all tools; `--output-format text|json|stream-json`; `--force` / `--yolo` runs every action; `--approve-mcps` approves all MCP servers; `--trust` trusts the workspace; `--resume [chatId]`, `--continue`, `--workspace <path>` ([old Cursor CLI page, moved], [old Cursor CLI page, moved]).
- Session storage is not documented. The hook input carries `conversation_id` (stable across turns), `generation_id` (changes with each user message), and `transcript_path` (null when transcripts are off) (https://docs.grok.com/build/agents-window/hooks.md, "Input (all hooks)").
- Hook scripts get `CURSOR_PROJECT_DIR`, `CURSOR_VERSION`, `CURSOR_TRANSCRIPT_PATH` in the environment.

## Verified and not verified

Checked with `cursor-agent` 2026.11.22-e9042b2 on Linux, not signed in:

- Live: `agent mcp list` shows `conveno: ready` for the entry this adapter writes to `~/.cursor/mcp.json`, and `agent mcp list-tools conveno` lists the eight Conveno tools. `CURSOR_CONFIG_DIR` does not move `mcp.json` (a server in that directory is not read), and moves `cli-config.json`; `XDG_CONFIG_HOME` moves `cli-config.json` to `$XDG_CONFIG_HOME/cursor/`, and `CURSOR_CONFIG_DIR` wins when both are set. A minimal `cli-config.json` is kept as written, and the CLI's own file keeps its layout when the allow rule is appended. `agent mcp enable conveno` reports the user-scope server as already enabled and approved. Detection: `cursor-agent --version` and `agent --version` both print `2026.11.22-e9042b2`.
- From the documentation only: that the CLI runs `hooks.json` hooks and honors `additional_context` and `followup_message`, the `Mcp(conveno:*)` rule's effect, and everything about Windows. Running an agent turn needs a Cursor account, so none of the hook behavior was run.

## Hook command quoting on Windows

Cursor runs every hook command through a POSIX shell, on Windows too. In cursor-agent 2026.11.22, `hookCommandsArePowerShell()` returns `false` and the command runs as `<command> <<'CURSOR_HOOK_EOF'` followed by the JSON and the end marker (`4721.index.js`, `executeCommandScript`). Windows needs Git for Windows with Git Bash (`index.js`: "requires Git for Windows, including Git Bash"; the same text for the worker). So the adapter writes the command in bash form on every platform: POSIX single quotes around any word with a space or other special character, and on Windows forward slashes instead of backslashes (bash reads `\` as an escape, and Windows accepts `/`). There is no `&` call operator. When `conveno` on PATH is this install, the command is plain `conveno hook cursor postToolUse`. Otherwise, for example: `'C:/Program Files/nodejs/node.exe' 'C:/Users/x/AppData/Roaming/npm/node_modules/@conveno/cli/dist/bin.js' hook cursor postToolUse`. The Cursor hooks page's statement that the desktop app uses PowerShell is about the editor, not this CLI. The MCP entry is not run through a shell and keeps native paths. Not run on Windows.

## Sources

Checked 2026-11-30, links updated 2026-12-01. `cursor.com/docs/*` now redirects to `docs.grok.com`. The hooks, MCP, third-party hooks and home-folder pages still describe the Cursor agent. The `cursor.com/docs/cli/*` pages (headless, parameters, permissions, configuration, MCP, ACP) now redirect to pages for another CLI, so the statements that cite them below were checked on 2026-11-30 and are not re-verifiable from those links.

- Hooks (events, `hooks.json` locations and format, input and output, `loop_limit`, `timeout`, exit codes): https://docs.grok.com/build/agents-window/hooks.md
- Third-party hook compatibility: https://docs.grok.com/build/agents-window/reference/third-party-hooks.md
- MCP (`mcp.json`, `~/.cursor/mcp.json`, stdio fields, tool approval): https://docs.grok.com/build/agents-window/mcp.md and [old Cursor CLI page, moved]
- CLI configuration (`cli-config.json` locations, `CURSOR_CONFIG_DIR`, `XDG_CONFIG_HOME`) and permissions: [old Cursor CLI page, moved], [old Cursor CLI page, moved]
- What the CLI reads from the home folder: https://docs.grok.com/build/agents-window/customize-cursor.md
- CLI flags, headless use, ACP: [old Cursor CLI page, moved], [old Cursor CLI page, moved], [old Cursor CLI page, moved]

Dependency: `jsonc-parser`, to read files that allow comments and to locate the nodes the adapter edits.

## ACP worker

`conveno spawn cursor --acp` runs `agent acp` (or `cursor-agent acp`), the Cursor CLI's ACP server on stdio ([old Cursor CLI page, moved]). Sign in once with `agent login` first; Conveno never calls `authenticate`. The docs note that team-level MCP servers from the Cursor dashboard are not loaded in ACP mode; Conveno passes its own MCP server in `session/new`. Read from the docs only; the Cursor CLI was not available here. See `packages/protocol/PROTOCOL.md`, section 6.8.
