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
   | `PostToolUse` | `<conveno> hook claude PostToolUse` (`timeout: 5`), no matcher, so after every tool call |
   | `PostToolUseFailure` | `<conveno> hook claude PostToolUseFailure` (`timeout: 5`): ends the call's "needs you" |
   | `PermissionRequest` | `<conveno> hook claude PermissionRequest` (`timeout: 3600`): shows the prompt on Conveno's screen and waits for an answer there |
   | `PermissionDenied` | `<conveno> hook claude PermissionDenied` (`timeout: 5`): ends the call's "needs you" |
   | `Notification` | `<conveno> hook claude Notification` (`timeout: 5`), matcher `permission_prompt\|elicitation_dialog` |
   | `Stop` | `<conveno> hook claude Stop` (`timeout: 5`), then the listener |
   | `Interrupt` | `<conveno> hook claude Interrupt` (`timeout: 5`), then the listener: a turn the person stopped ends as interrupted (Claude Code 2.1.335 and newer; older versions skip it with a warning) |
   | `StopFailure` | `<conveno> hook claude StopFailure` (`timeout: 5`), then the listener: a turn that ended on an API error (rate limit, sign-in, server error) reports as failed, with the error text |
   | `SessionEnd` | `<conveno> hook claude SessionEnd` (`timeout: 5`): ends the turn (the session is idle) without delivering anything, so a turn cut short by Esc or `/clear` does not leave the session busy |

   Every handler is in exec form: `{ "type": "command", "command": "conveno", "args": ["hook", "claude", "Stop"], "timeout": 5 }`. The listener is `{ "type": "command", "command": "conveno", "args": ["hook", "claude", "Listen"], "asyncRewake": true, "timeout": 1728000 }` (20 days). Each handler sits in its own matcher group, without a matcher except on `Notification`.
3. `"mcp__conveno"` in `permissions.allow` of `~/.claude/settings.json`, so Claude Code calls Conveno's tools without asking.


Existing keys, servers and hooks are left alone. Indentation and trailing newline of the existing file are kept. Planning again after an install returns no changes. A stale conveno path from an earlier install is replaced, not duplicated. Uninstall removes only the `conveno` server and hook handlers whose `args` (or, for the shell form older versions wrote, whose command) end in `hook claude` and one of the events above or `Listen`. An event that was in the file (empty) before the install is left as it was. A shell-form install shows as `needs update` and `conveno init` replaces it. An install from 0.1.x (no `Stop` hook, no listener) shows as `needs update` in `conveno doctor` until `conveno init` runs again.

Invalid JSON, a non-object top level, or a non-object `hooks` or `mcpServers` makes `plan` throw an error that names the file and changes nothing.

If `CLAUDE_CONFIG_DIR` is set, both files live in that directory (`.claude.json` and `settings.json`).

## Hook output

`hook(event, input, ctx)` binds Claude Code's own session id, `CLAUDE_CODE_SESSION_ID` (or the input's `session_id`, the same value), to the window's session with `session.bind({ cli, nativeId, hostPid, turnStart })`. One Claude Code window is one Conveno session that follows its conversation: Claude Code gives hooks a new id on `/clear`, `--resume` and `--continue` while the MCP server keeps the one it was started with (https://code.claude.com/docs/en/env-vars, `CLAUDE_CODE_SESSION_ID`), so `SessionStart` and `UserPromptSubmit` (`turnStart: true`) move the window's session to the new id, and every other hook of an id that is not the window's current one is ignored. A second MCP registration in the same process (`/mcp` reconnect) attaches to the same session.

Setting `wakeBeforeFirstPrompt` in `<data dir>/settings.json` (default on): a window you opened wakes on a Conveno message even before its first prompt. Set it to `false` to turn that off: then the `Listen` armed by a `SessionStart` with `source: "startup"` exits at once, so an idle window that has not had a first prompt is not woken. Resume, clear, compact, fork and every `Stop` listen as before, and so does a session another session started.

- `SessionStart`: calls `message.deliver` and, when messages exist, prints
  `{ "hookSpecificOutput": { "hookEventName": "SessionStart", "additionalContext": "<formatHookContext(messages)>" } }`.
- `UserPromptSubmit`: calls `turn.start` (the session is busy, and what it sends starts a new chain), then the same as `SessionStart` with `hookEventName: "UserPromptSubmit"`.
- `PostToolUse`: mid-turn. Calls `message.deliver` and, when messages exist, prints them as `additionalContext` with `hookEventName: "PostToolUse"`; Claude Code puts the text next to the tool result. Inside a subagent (the input has `agent_id`) it takes nothing, because the main conversation would not see it.
- `Stop`: calls `turn.end`. In auto mode with messages waiting it prints `{ "hookSpecificOutput": { "hookEventName": "Stop", "additionalContext": "<formatContinuation(...)>" } }`, which keeps Claude going with them under the same loop protection as `decision: "block"` (`stop_hook_active` and the 8-continuation cap) but is shown as hook feedback, not a hook error. When the input has `stop_hook_active: true` (Claude is already continuing because of a Stop hook) it calls `turn.end` with `allowContinue: false` and never continues; anything waiting is then picked up by the listener armed on the same Stop, as a new turn that counts against Conveno's auto-mode limit.
- `Listen` (background, `asyncRewake`): when no daemon is running yet (the first window after login, before its MCP server has started one), `conveno hook` keeps trying to connect for up to a minute. Then `waitForWorkBatch` from `@conveno/core`. When the daemon hands it messages (auto mode on, not paused, session idle) it writes the framed prompt to stderr and exits 2, which wakes Claude even when idle. When the daemon connection breaks (the daemon restarted or was stopped) it tries again after 5 s, doubling up to a minute, finds its session again and keeps listening. It exits 0 and prints nothing when a newer listener replaces it, the session goes offline and does not come back, Claude Code exits (it checks the host pid every 2 s), or a few minutes before Claude Code's `timeout` would kill it. In a non-interactive run (`CLAUDE_CODE_ENTRYPOINT` `sdk-cli`, set by `claude -p`, or `sdk-ts`/`sdk-py`, set by the Agent SDKs) it exits 0 at once: Claude Code runs an `asyncRewake` hook in the foreground there unless input is streamed (2.1.332 bundle, function `lj`), so a listener would hold the run up until its timeout. A non-interactive run whose host was started with `--input-format stream-json` (the sessions `claude remote-control` runs, a bridge to claude.ai) does listen, the same plain `turn.wake` listener as an interactive window, since Claude Code runs the hook in the background when input is streamed. The host's command line is read from the host pid, the hook's parent and then the ancestors. Not yet verified live.

Any error, unknown event or missing session gives empty output and exit code 0. Only `Listen` ever exits 2, and only with a framed prompt: `conveno hook` exits 0 on every failure (no daemon, bad input, an exception), and a missing `conveno` cannot be spawned at all, so it never exits 2 (how Claude Code reports that spawn failure was not checked), so a broken install cannot wake Claude over and over (the failure the 2.1.287 changelog entry about `asyncRewake` describes).

## Idle wake through Claude Code's inbox

Claude Code gives every session an inbox (cross-session messaging, https://code.claude.com/docs/en/cross-session-messaging) and exports its socket path and a per-session key to its children as `CLAUDE_CODE_MESSAGING_SOCKET` and `CLAUDE_CODE_MESSAGING_TOKEN`. Conveno's MCP server is such a child. When the session is woken, the server writes `{"type":"auth","token":...}` (required on Windows, optional elsewhere) and `{"type":"user","message":{"role":"user","content":...},"msg_id":...}` to the socket, which starts a turn in an idle session. Claude Code delivers a message from the session's own child in every permission mode when no `crossSessionInbound` value applies.

- The server uses the inbox when Claude Code is 2.1.331 or newer (its MCP `clientInfo.version`), the variables are set, the socket and its folder belong to the user and nobody else can write to the folder (checked again before every post; on Windows: a local `\\.\pipe\...` path and a key), and no `crossSessionInbound` `hold` or `refuse` applies in managed, user or project settings.
- It leaves a note in `<data dir>/claude-inbox` before it registers the session. The `Listen` hook still decides when the session may be woken (also before a new window's first prompt, unless `wakeBeforeFirstPrompt` is `false`); where it would listen and the note's process is alive, it arms the note and exits instead, and the server waits on the daemon (`turn.wake`, the same listener protocol) from then on.
- Claude Code answers nothing on the socket. The `UserPromptSubmit` hook marks the note when a turn starts; a post with no turn within 20 s counts as held (a `hold` the server cannot see, such as one from `--settings`): the messages are reported `held` (not requeued, so they cannot arrive twice), the note is removed, and the hook listener takes over from the next `Stop`.
- Three failed posts in a row, a newer listener, or the server exiting also hand idle wake back to the hook listener.
- The key stays in the server's memory: it is only written to that socket.
- `whoami` shows `Idle wake: Claude Code inbox` or `Idle wake: background hook (<why>)`. `conveno doctor` says which one Claude Code uses and warns when `crossSessionInbound` holds or drops messages.

Claude Code frames such a message as one from another session ("not typed by your user"), whatever Conveno's own framing says, and Claude acts on it within its own permissions. A message there never counts as the person's answer to a prompt or question (checked in 2.1.334: Claude says so), which is why "needs you" below answers through the PermissionRequest hook instead.

## Needs you

`PermissionRequest` fires the moment Claude Code asks the person for a tool permission, an `AskUserQuestion` question or leaving plan mode, and Claude Code shows its own dialog at the same time (checked in 2.1.334 and 2.1.337). The hook sets a need on the session (`needs.set`, `answerable: "here"`, with `expiresAt`) and waits (`needs.wait`):

- Answered on Conveno's screen: it prints a `decision`. Allow, "don't ask again" (Claude Code's own `permission_suggestions` as `updatedPermissions`), or deny with a short message. A question with one single-choice question is answered with `updatedInput.answers`, by option or typed text; several questions or a multiple choice show as answerable in the window only.
- Answered in the window: the window wins, `PostToolUse` (or `PostToolUseFailure`) clears the need, and the wait ends. Claude Code ends the waiting hook when the person says no in the window; the hook then clears its need.
- No answer within about an hour: the need stays, answerable in the window only, and the hook prints nothing, so the dialog decides. Claude Code kills a hook at its `timeout` and keeps its dialog (checked).
- Not in a non-interactive run (`claude -p`, the Agent SDK, an ACP helper).

`Notification` with `permission_prompt` (a prompt with no PermissionRequest, such as a sandboxed command's network request) and `elicitation_dialog` (an MCP form) sets a need answerable in the window only: an `Elicitation` hook runs before its form shows, so waiting there would hold the window up. `UserPromptSubmit`, `Stop` and `SessionEnd` clear what is left. These hooks only ask the daemon when the conversation has shown a need (a marker in `<data dir>/claude-needs`).

## Auto mode on Claude Code

| Tier | How | Needs |
| --- | --- | --- |
| Next turn | `SessionStart` and `UserPromptSubmit` add `additionalContext` | nothing |
| Mid-turn | `PostToolUse` adds `additionalContext` next to the tool result | nothing |
| End of turn | `Stop` returns `hookSpecificOutput.additionalContext` with the messages | auto mode |
| Idle wake | the MCP server posts to Claude Code's inbox; without it, the `Listen` hook (`asyncRewake`) exits 2 with the messages on stderr | auto mode |

The listener is armed on `SessionStart` and on every `Stop`, so each turn re-arms it and the newest replaces the one before (`turn.wake` with a fresh listener id). One listener runs per open session: a Node process that waits on the daemon's event subscription. After Esc, Claude Code 2.1.335 and newer run the `Interrupt` hook, which ends the turn and arms the listener. Older versions run no hook, so the session counts as busy until the next prompt.

Checked in a running Claude Code 2.1.337 on Linux (bypass and default modes): inbox wake, a hidden `hold` falling back to the hook listener, which then woke the session, and every "needs you" path above. On Windows (2.1.336) the MCP server's inbox variables and an authenticated post waking a session were checked; a post without the key was dropped. The end-of-turn continuation was tested with the real daemon, the real `conveno hook` binary and fake host processes, not inside Claude Code itself. Exec form, the `PostToolUse` delivery, the `Stop` `additionalContext` output, the session-id lookup and the listener's reconnect are checked against the docs and the 2.1.332 bundle, and tested with a fake daemon client only.

## Sources

Checked 2026-11-27.

- MCP, `claude mcp add --scope user`, `~/.claude.json`: https://code.claude.com/docs/en/mcp
- Hooks format, SessionStart and UserPromptSubmit input and `additionalContext` output, timeout in seconds: https://code.claude.com/docs/en/hooks
- Stop input (`stop_hook_active`), `decision: "block"` with `reason`, the 8-continuation cap: https://code.claude.com/docs/en/hooks ("Stop input", "Stop decision control")
- `asyncRewake`: "runs in the background and wakes Claude on exit code 2", stderr shown as a system reminder; "an `asyncRewake` hook that exits with code 2 wakes Claude immediately even when the session is idle"; "Claude Code still enforces `timeout` on a hook you run with `asyncRewake`": https://code.claude.com/docs/en/hooks ("Command hook fields", "Run hooks in the background")
- Default command hook timeout 600 s and no documented maximum: same page, "Common fields"
- Stop `hookSpecificOutput.additionalContext` (Claude Code 2.1.163), PostToolUse `additionalContext`, `agent_id` only inside a subagent: https://code.claude.com/docs/en/hooks ("Stop decision control", "PostToolUse decision control", "Common input fields")
- Exec form (`args`): same page, "Exec form and shell form", around line 127424
- `CLAUDE_CODE_SESSION_ID` in hooks and stdio MCP servers, and when the two differ: https://code.claude.com/docs/en/env-vars, around line 126331

- Settings file locations, `CLAUDE_CONFIG_DIR`: https://code.claude.com/docs/en/settings

Dependency: `jsonc-parser` (already used by the OpenCode adapter). The file fallback edits the existing text with `modify` and `applyEdits`, so only our keys change; duplicate keys, string escapes, key order and line endings elsewhere stay byte for byte. Claude Code rewrites `~/.claude.json` constantly, so a whole-file rewrite would lose or reformat its data.

The docs do not show the exact user-scope layout of `~/.claude.json`. The `mcpServers` top-level key and the `type`/`command`/`args`/`env` entry shape follow what `claude mcp add` writes; verify with `claude mcp get conveno`.

## Hook commands on Windows

Hooks use exec form (`args`): Claude Code spawns `command` directly with `args` as the argument vector, with no shell on any platform, so Git Bash, PowerShell and `sh` make no difference and nothing needs quoting (https://code.claude.com/docs/en/hooks, "Exec form and shell form"). `args` came in Claude Code 2.1.139 (changelog: "Added hook `args: string[]` field (exec form)"), well below the `minimum` in `compat.json` (2.1.331), so the shell form is not kept for older versions, and doctor warns about them. Windows paths stay native. On Windows exec form needs a real executable, not the `conveno.cmd` shim npm installs, so when the command is a bare `conveno` the adapter writes `"command": "node"` with conveno's script as the first argument, the `node` plus script pattern the docs give for npm tools; a node plus script command from the CLI is written as it is.

## ACP helper

`conveno spawn claude` drives Claude Code through `claude-agent-acp`, the ACP adapter maintained by the Agent Client Protocol project (https://github.com/agentclientprotocol/claude-agent-acp, npm `@agentclientprotocol/claude-agent-acp`, Apache-2.0; it replaces the deprecated `@zed-industries/claude-code-acp`). Claude Code has no ACP server of its own, so install the adapter with `npm i -g @agentclientprotocol/claude-agent-acp`; it runs Claude Code through the Claude Agent SDK with your existing Claude Code sign-in. Conveno does not depend on it and does not install it. Without it, spawn says what to install. `--window` opens the real Claude Code in a terminal instead, with no adapter. Delivery to such a helper is over ACP (`session/prompt`), so the hooks above do not run for it. Read from the adapter's repository and npm metadata only; it was not run here, because a handshake needs a Claude Code sign-in. See `packages/protocol/PROTOCOL.md`, section 5.8.
