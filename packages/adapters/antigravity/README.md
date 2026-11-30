# @conveno/adapter-antigravity

Conveno adapter for Google's Antigravity CLI (`agy`). Exports `antigravityAdapter` (also the default export), an `Adapter` from `@conveno/core`. Delivery tier: `next_turn`.

## What it configures

| Piece | Where | Content |
| --- | --- | --- |
| MCP server | `~/.gemini/config/mcp_config.json` | `mcpServers.conveno` with `command` and `args` (`[..., "mcp", "--cli", "antigravity"]`) |
| Permission | `~/.gemini/antigravity-cli/settings.json` | `"mcp(conveno/*)"` added to `permissions.allow`, so the agent can call Conveno's tools without asking |
| Hooks | `~/.gemini/config/hooks.json` | One hook named `conveno` with `SessionStart` and `PreInvocation` command handlers running `<conveno command> hook antigravity <event>`, `timeout` 5 (seconds) |

- The three files are separate changes. MCP and permission changes both have `component: "mcp"`; the hook change has `component: "hooks"`.
- Files are edited in place with `loadJson` and `editJson` from `@conveno/core`: only the touched keys change, and uninstall gives back the original bytes. The `enabled` flag of the hook is never touched, so a user who disabled it keeps it disabled. `agy` itself reads `mcp_config.json` as strict JSON (seen live: a `//` comment makes `agy mcp list` fail with "failed to parse JSON config"), so a comment there is already an error for the CLI; the editor keeps comments in files that have them rather than rejecting the file.
- No `viaCommand`. `agy mcp add` writes the same entry with `"disabled": false` added and reformats the file; the adapter writes only what it needs.
- `plan` returns an empty list when everything is installed. A changed conveno command replaces the entries instead of duplicating them.
- A hook named `conveno` that does not run `hook antigravity ...` belongs to the user: `plan` and `uninstallPlan` throw and name the file.
- Config is read from `<home>/.gemini`. Antigravity's docs name no environment variable that moves it.
- Antigravity CLI does not read hooks from `settings.json`; they only load from `hooks.json`.

## Hook contract

Antigravity runs the command with a JSON object on stdin (`conversationId`, `workspacePaths`, `transcriptPath`, `modelName`, `lastUserInput`, and for `PreInvocation` `invocationNum` and `initialNumSteps`). The adapter ignores it and finds the session by the CLI process above the hook (`session.byHost`), takes undelivered messages (`message.deliver`) and prints, for both events:

```json
{"injectSteps":[{"systemMessage":{"systemMessage":"<formatHookContext output>"}}]}
```

It prints nothing and exits 0 when there is no session, no messages, an unknown event, or any error. `PreInvocation` runs before every model call, not once per user prompt, so a message that arrives during a long tool loop is delivered at the next step. An injected system message stays in the conversation history, which is why a step is added only when a message is waiting.

## End-of-turn and idle delivery

How the CLI could continue with a waiting message when the agent finishes, and whether an idle session can be woken. Read from the docs; the `agy` binary installs and runs without sign-in, but a model turn needs one, so no hook payload was captured live.

**End of turn: `Stop` hook.** A `Stop` handler in `hooks.json` runs when the agent loop is about to stop. Stdin has the common fields plus `executionNum`, `terminationReason` (`model_stop`, `max_steps_exceeded`, `error`), an optional `error`, and the boolean `fullyIdle`. To keep the agent going the handler prints:

```json
{"decision":"continue","reason":"<text for the agent>"}
```

`decision: "continue"` prevents the stop and re-enters the loop; `reason` is injected as a system message, so it becomes what the agent works on next. Any other `decision` allows the stop. The payload has no field like Claude Code's `stop_hook_active`, so a continuation loop guard must count by `executionNum` or by the daemon. A handler that continues on every stop would never end. The docs do not give exit-code semantics, so print the JSON and exit 0.

Two other places can add work without `Stop`: `PostInvocation` can print `{"terminationBehavior":"force_continue","injectSteps":[...]}`, and every `injectSteps` item also accepts `userMessage` (a plain string) in place of `systemMessage`. Both are documented, neither is used by this adapter.

**Idle wake: not available locally.** Nothing documented lets a local process start a turn in an idle session. Hooks only run when the agent loop runs. `agy` has two other entry points, and neither is a local wake path:

- Remote Control (`agy --remote-control`, `/remote-control`, `agy remote-control start`) opens a tunnel for the web and desktop apps of the same Google account; prompts typed there stream into the terminal. The docs describe no local socket or API.
- `agy acp` serves the Agent Client Protocol over stdio for the editor that started it, so only that parent process can send prompts.

So an auto-continue integration can use `Stop` with `decision: "continue"` at the end of a turn, and for an idle session falls back to the next prompt (`PreInvocation`) or the `inbox` tool.

## Hook command quoting on Windows

The hooks page does not say which shell runs a hook command, and it was not run on Windows. When `conveno` on PATH is this install the command is plain `conveno hook antigravity PreInvocation` and no quoting applies. Otherwise on Windows the words with spaces are put in double quotes and paths use forward slashes (`"C:/Program Files/nodejs/node.exe" "C:/Users/x/AppData/Roaming/npm/node_modules/@conveno/cli/dist/bin.js" hook antigravity PreInvocation`), which bash, `cmd.exe` and Node all read the same way. Windows PowerShell would need a leading `&` before a quoted program path; use `conveno` on PATH there.

## Sources

- Hooks: https://antigravity.google/docs/hooks (locations, structure, events, stdin fields, `injectSteps`, `Stop` decision, `timeout` in seconds, CLI does not load hooks from `settings.json`)
- MCP: https://antigravity.google/docs/mcp (`~/.gemini/config/mcp_config.json`, `.agents/mcp_config.json`)
- CLI: https://antigravity.google/docs/cli/using, https://antigravity.google/docs/cli/headless, https://antigravity.google/docs/cli/acp
- Remote Control: https://antigravity.google/docs/remote-control
- Seen live with `agy` 1.5.20 under a throwaway `HOME`: `agy --version`, `conveno init` wrote the three files; `agy mcp list` shows the `conveno` server next to the user's own; `hooks.json` and `permissions.allow` load without error; `conveno uninstall` restores all three byte for byte. A model turn needs a sign-in, so the hook payloads and the `Stop` behaviour are from the docs only.
