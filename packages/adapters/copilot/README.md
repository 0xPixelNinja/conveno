# @conveno/adapter-copilot

Conveno adapter for GitHub Copilot CLI (`copilot`, npm package `@github/copilot`). Exports `copilotAdapter` (named and default), an `Adapter` from `@conveno/core`. Delivery tier: `next_turn`.

## What it installs

| Piece | Where | Content |
| --- | --- | --- |
| MCP server | `~/.copilot/mcp-config.json` | `mcpServers.conveno` = `{ "tools": ["*"], "type": "local", "command": "<conveno>", "args": [..., "mcp", "--cli", "copilot"] }`, the shape `copilot mcp add` writes |
| Hooks | `~/.copilot/hooks/conveno.json` | `sessionStart`, `userPromptSubmitted`, `permissionRequest`, `postToolUse` and `agentStop` command hooks, each `{ "type": "command", "bash": "<conveno command> hook copilot <event>", "powershell": "<same>", "timeoutSec": 5 }`, with `"version": 1`. `permissionRequest` also has a `matcher` for Conveno's own tools |
| Idle-wake extension (only if the user says yes) | `~/.copilot/extensions/conveno/extension.mjs`, `"experimental": true` in `~/.copilot/settings.json`, and a `set-experimental` note next to the extension when Conveno turned it on | See "Idle wake" below |

- The plan's `viaCommand` is `copilot mcp add conveno -- <conveno command> mcp --cli copilot` (and `copilot mcp remove conveno` for uninstall); the file change is the equivalent before and after. The hook file has no CLI command and is written directly.
- Hooks live in their own file because Copilot loads every `*.json` in `~/.copilot/hooks/` and combines them, so Conveno never edits a file the user keeps hooks in. Hooks in `settings.json` or other files are untouched.
- `COPILOT_HOME` moves both files (`$COPILOT_HOME/mcp-config.json`, `$COPILOT_HOME/hooks/`). `XDG_CONFIG_HOME` does not move Copilot's files (`copilot help environment`).
- `plan` returns an empty list when everything is installed. A moved `conveno` command replaces the old entries instead of adding to them. `uninstallPlan` removes the `conveno` server and the hook entries whose `bash`, `powershell` or `command` ends in `hook copilot <event>` for one of those events (and the `preToolUse` entry older versions wrote, which `plan` also drops); everything else stays. It removes the extension, and turns `experimental` off only when the note says Conveno turned it on. `uninstallPlan(env, baseline)` also takes the files as they were before the install (from the backup, when a file changed since `init`), so a hook list or `hooks` object that was already there stays, empty if need be; without a baseline an emptied list is taken to be Conveno's and goes.
- Edits are made on the file's own text. Only the touched key or array item changes; a new item is written in the layout of its neighbour, and comments, key order, indentation and line endings elsewhere stay byte for byte. `mcp-config.json` is JSONC for Copilot (`copilot help mcp`), and the adapter reads it that way. Invalid JSON, a non-object top level, or a wrongly typed `hooks` or `mcpServers` makes `plan` throw an error that names the file and changes nothing.
- Detection runs `copilot --version`, which prints `GitHub Copilot CLI 1.0.117.` with a full stop after the number; the adapter strips it.

## Tool approval

Copilot asks before it calls an MCP tool. Saved approvals in `~/.copilot/permissions-config.json` are per project folder (docs cli-config-dir-reference, "Location keys"), so they cannot cover every session. The adapter installs a `permissionRequest` hook instead, with `"matcher": "conveno/(whoami|list_sessions|...)"`: Copilot names an MCP tool `<server>/<tool>` there and anchors the matcher as `^(?:...)$`, so the hook runs only for Conveno's own tools and answers `{ "behavior": "allow" }` (docs hooks-reference, "permissionRequest decision control"). A `permissionRequest` hook that fails is logged and skipped, so without conveno the normal prompt appears; only exit 2 denies. Older versions used `preToolUse`, which runs for every tool and denies the tool when the hook fails, so a missing conveno blocked every tool.

## Hook output

Copilot runs the hook with a JSON object on stdin and reads JSON on stdout. The adapter finds the session by the CLI process above the hook (`session.byHost`), records Copilot's `sessionId` from the input on it (`session.setNative`), takes undelivered messages (`message.deliver`), and prints, for `sessionStart` and `postToolUse`:

```json
{ "additionalContext": "<formatHookContext output>" }
```

For `sessionStart` Copilot adds it as a user message at the start of the session; for `postToolUse` it is appended to the tool result. Nothing is printed, with exit code 0, when there is no session, no messages, an unknown event, or any error.

`userPromptSubmitted` only marks the turn started and delivers nothing. The hooks reference says the output of command `userPromptSubmitted` hooks "is dropped" (https://docs.github.com/en/copilot/reference/hooks-configuration, "userPromptSubmitted"), and the 1.0.63 bundle reads only `modifiedPrompt` from it, so a message taken there could be lost. An earlier live run on 1.0.117 saw the context arrive; the adapter does not rely on that. Waiting messages go out with the next `postToolUse` or `agentStop` instead.

## Idle wake

`conveno init` asks: "Copilot idle wake needs Copilot's experimental mode, which also turns on its other experimental features. Turn it on?" The default is no. With no, there is no extension, and end-of-turn and mid-turn delivery still work. With yes, the adapter writes the extension and sets `experimental` (Copilot loads extensions only in that mode). Copilot asks once to approve the extension before it runs (docs cli-command-reference, extensions), and `"extensions": { "enabled": false }` in settings.json keeps it off; `conveno doctor` says both.

Copilot forks the extension (copilot-sdk docs/extensions.md). While the session is idle the extension runs `conveno hook copilot Listen` and sends what it prints with `session.send({ mode: "enqueue" })`. Listen and Requeue run under the extension's process, not Copilot's, so they find the session by Copilot's `sessionId`, which the hooks record. Until a hook has, Listen finds the session through the extension's parent process (the Copilot CLI) and records the id itself. A listener that finds nothing is retried after 1 s, doubling up to 30 s. On SIGTERM the extension stops the listener and requeues what it took before it exits. On Windows it runs the `conveno.cmd` shim's script with `node.exe` next to the shim or on PATH, the node the shim itself would run (npm cmd-shim); not `process.execPath`, which is `copilot.exe` in a native build.

## End-of-turn and idle delivery

For the auto-continue work. Citations are to https://docs.github.com/en/copilot/reference/hooks-configuration unless noted.

**End of turn: yes, with the `agentStop` hook.** It fires when "the main agent finishes a turn". Input (camelCase): `{ sessionId, timestamp, cwd, transcriptPath, stopReason: "end_turn", stop_hook_active: boolean }`. It may answer:

```json
{ "decision": "block", "reason": "<prompt for the next turn>" }
```

`decision: "block"` "forces another agent turn using `reason` as the prompt" ("agentStop / subagentStop decision control"). Limits:

- "After 8 consecutive block continuations, the CLI overrides the hook and ends the turn anyway." `stop_hook_active` is true when this turn was already forced to continue by a block from this hook, so a hook can stop earlier.
- The forced turn is a normal prompt: `userPromptSubmitted` fires for it too, with `prompt` set to the `reason`.
- `subagentStop` has the same `decision` and `reason` for subagents.
- Claude-named events work as well (`Stop` with Claude's field names, `copilot help config`, "Claude Code plugins, skills, hooks and settings"). The camelCase `agentStop` is the one to use.
- Installed. In auto mode (`conveno auto`, PROTOCOL.md section 6.7) the `agentStop` hook calls `turn.end` and answers `{ "decision": "block", "reason": "<the framed messages>" }`. Without auto mode, or with nothing waiting, it prints nothing and Copilot stops as usual.
- Like Codex, and unlike Claude Code, it also blocks when `stop_hook_active` is true: Copilot has no idle wake, so a message that arrives during a continuation would otherwise wait for the user. Copilot's cap of 8 blocks in a row still applies, and Conveno's auto-mode limit bounds the chain too.
- `userPromptSubmitted` calls `turn.start`: a prompt the user typed marks the session busy, and what it sends starts a new chain.

**Idle session: a notification hook can inject context that wakes an idle session, but only when Copilot itself emits a notification.** The `notification` event "fires asynchronously when the CLI emits a system notification" (types `shell_completed`, `shell_detached_completed`, `agent_completed`, `agent_idle`, `permission_prompt`, `elicitation_dialog`). Its hook may answer `{ "additionalContext": "..." }`, which "is injected into the session as a prepended user message. This can trigger further agent processing if the session is idle" ("notification hook"). That is a way to add a message at a moment Copilot chose, not a way to wake a session on demand: nothing outside the process can make Copilot emit one. Not run here.

Documented ways to start work in an existing session from outside:

- `copilot --resume <session-id> -p "<prompt>"` (or `--continue`) runs a new turn in a saved session (`copilot --help`, `copilot help sessions`). It is a second process on the same session. Whether that is safe while the first is still open in a terminal is not documented ("`--continue` skips any session open in another Copilot process").
- `copilot --acp` is an Agent Client Protocol server over stdio; a client sends prompts to sessions it owns (`copilot help acp`).
- `/after` and `/every` schedule a prompt inside one session (`copilot help commands`). They are typed by the user.
- Copilot has its own peer messaging between local sessions (`sessionManagementTools`, off by default, `copilot help config`). Conveno does not use it.

## Headless and session facts

- `-p, --prompt <text>` runs one prompt and exits; `-s, --silent` prints only the answer; `--output-format json` gives JSONL; `--allow-tool`, `--deny-tool`, `--allow-all-tools`, `--yolo`; `--resume [id|name]`, `--continue`, `--session-id <id>`, `-n, --name`; `--trust-folder` trusts the working directory for one run; `-C <dir>`; `--additional-mcp-config <json|@file>` adds servers for one run (`copilot --help`). A `-p` run in an untrusted folder skips workspace MCP servers and repository hooks, not user ones (`copilot help permissions`).
- Sessions are stored in `~/.copilot/session-state/<session-id>/` (`events.jsonl`, `workspace.yaml`, `plan.md`, `session.db`, `checkpoints/`), indexed by `~/.copilot/session-store.db` (`copilot help sessions`, `copilot help config`). The `agentStop` input gives the path of `events.jsonl` as `transcriptPath`.
- Hooks run with `COPILOT_CLI=1`, `COPILOT_PROJECT_DIR` and `COPILOT_HOOK_DIR` set (`copilot help environment`).

## Verified and not verified

Checked with `@github/copilot` 1.0.117 on Linux. The CLI ran without a GitHub account against a local OpenAI-compatible endpoint (`COPILOT_OFFLINE=true`, `COPILOT_PROVIDER_BASE_URL`; `copilot help providers-env`) that recorded each request.

- Live: `conveno init` wrote both files, `copilot mcp list` shows the server, and the model request lists the eight Conveno tools (`conveno-whoami` and the rest). A `-p` run with no allow rule is denied the tool call; with `--allow-tool=conveno` the call runs and returns the session name. The hook file in `$COPILOT_HOME/hooks/` is loaded (`COPILOT_HOME` honored). `sessionStart` and `userPromptSubmitted` run with the payloads documented above, and the `additionalContext` each returns reaches the model: as a first user message for `sessionStart`, and appended to the prompt for `userPromptSubmitted`. An `agentStop` hook answering `block` with a `reason` starts a second turn whose prompt is the `reason`; the second `agentStop` has `stop_hook_active: true`. End to end, a message sent from another session to a running Copilot session was delivered by the real `conveno hook copilot` command and appeared in the model's input, and the daemon reported `next_turn` for the target. `copilot mcp add` writes the entry shape above.
- From the documentation only: the `notification` hook, the 8-block cap, everything on Windows and macOS, and PowerShell as the shell for the `powershell` field. A Claude-named `UserPromptSubmit` hook answering with `hookSpecificOutput.additionalContext` did not add context in the same run, so the adapter uses the camelCase event.

## Hook command quoting on Windows

The hook entry has a `bash` and a `powershell` field. "A command runs `bash` on macOS and Linux and `powershell` on Windows" (`copilot help hooks`), so both are written whatever the platform of the install. When `conveno` on PATH is this install, both are plain `conveno hook copilot sessionStart`. Otherwise `bash` uses POSIX single quotes and `powershell` uses single quotes doubled inside, with `&` in front when the line starts with a quoted word (PowerShell reads a line that starts with a quoted string as an expression); every path uses forward slashes, for example `& 'C:/Program Files/nodejs/node.exe' 'C:/Users/x/AppData/Roaming/npm/node_modules/@conveno/cli/dist/bin.js' hook copilot sessionStart`. The hooks reference also has an `exec` and `args` form that skips the shell. It is not used, because `conveno` on PATH on Windows is a `.cmd` or `.ps1` shim, which needs a shell. The MCP entry is not run through a shell and keeps native paths. Not run on Windows.

## Sources

Checked 2026-11-30.

- Hooks reference (locations, events, payloads, outputs, `agentStop` blocking, `notification`, `exec`): https://docs.github.com/en/copilot/reference/hooks-configuration
- Built-in help of `@github/copilot` 1.0.117: `copilot help hooks`, `help mcp`, `help config`, `help environment`, `help permissions`, `help sessions`, `help acp`, `help providers-env`
- MCP servers in Copilot CLI: https://docs.github.com/en/copilot/how-tos/copilot-cli/customize-copilot/add-mcp-servers
- Install: https://docs.github.com/en/copilot/how-tos/copilot-cli/set-up-copilot-cli/install-copilot-cli

Dependency: `jsonc-parser`, to read files that allow comments and to locate the nodes the adapter edits.

## Peek

Copilot CLI writes `~/.copilot/session-state/<session-id>/events.jsonl` and `workspace.yaml` (`COPILOT_HOME` replaces `~/.copilot`). The folder and file names are confirmed by the adapter notes above (`copilot help sessions`). GitHub does not document the record format of `events.jsonl`: it comes from community write-ups (the events.jsonl reference gist by RockNoggin, the architecture notes in microsoft/What-I-Did-Copilot, and the open documentation request copilot-cli#3551), and the closed reference bundle does not show it, so the reader is checked against synthetic fixtures only. It matches `cwd` in `workspace.yaml` among sessions written since the session started. The reader is `src/transcript.ts`, exported as `@conveno/adapter-copilot/transcript`.

## ACP worker

`conveno spawn copilot --acp` runs `copilot --acp --stdio` (https://docs.github.com/en/copilot/reference/copilot-cli-reference/acp-server; ACP support is in public preview). Copilot CLI 1.0.117 was checked live here with `initialize` and `session/new` only, no prompt: it answered protocol version 1, created a session without a sign-in, and exited when its stdin closed. A prompt needs a GitHub sign-in or a bring-your-own-key provider. See `packages/protocol/PROTOCOL.md`, section 6.8.
