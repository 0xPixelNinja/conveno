# @conveno/adapter-antigravity

Conveno adapter for Google's Antigravity CLI (`agy`). Exports `antigravityAdapter` (also the default export), an `Adapter` from `@conveno/core`. Delivery tier: `next_turn`; in auto mode also end of turn; `live` (idle wake) while `conveno agy-relay` runs in the conversation.

## What it configures

| Piece | Where | Content |
| --- | --- | --- |
| MCP server | `~/.gemini/config/mcp_config.json` | `mcpServers.conveno` with `command` and `args` (`[..., "mcp", "--cli", "antigravity"]`) |
| Permissions | `~/.gemini/antigravity-cli/settings.json` | `"mcp(conveno/*)"` added to `permissions.allow`, so the agent can call Conveno's tools without asking. On agy 1.5.8 or newer, setup also offers an exact rule for the relay, default yes (see below). Without it agy asks the user once |
| Hooks | `~/.gemini/config/hooks.json` | One hook named `conveno` with `SessionStart`, `PreInvocation` and `Stop` command handlers, and `PreToolUse` (timeout 150) and `PostToolUse` (timeout 5) matcher groups for `ask_question`, running `<conveno command> hook antigravity <event>`, `timeout` 5 (seconds) |
| Plugin | `~/.gemini/config/plugins/conveno/plugin.json` and `rules/conveno.md` | An always-on rule telling the agent to start the relay once per conversation, in the background |

- Each file is a separate change. MCP and permission changes have `component: "mcp"`; hooks, plugin and rule have `component: "hooks"`.
- Install and uninstall also remove what earlier builds wrote: 0.2.0-rc.6's `~/.gemini/config/sidecars/conveno/sidecar.json` with its `sidecars.conveno` entry in `config.json`, the plugin sidecar `plugins/conveno/sidecars/conveno/sidecar.json`, rc.6's per-session `<conveno data dir>/antigravity/conversations/*.json`, and the `command(... agy-relay)` allow rule earlier builds wrote. Uninstall also drops the `plugins.conveno` entry `agy plugin enable/disable` writes.
- Files are edited in place with `loadJson` and `editJson` from `@conveno/core`: only the touched keys change, and uninstall gives back the original bytes. The `enabled` flag of the hook is never touched, so a user who disabled it keeps it disabled. `agy` itself reads `mcp_config.json` as strict JSON (seen live: a `//` comment makes `agy mcp list` fail with "failed to parse JSON config"), so a comment there is already an error for the CLI; the editor keeps comments in files that have them rather than rejecting the file.
- No `viaCommand`. `agy mcp add` writes the same entry with `"disabled": false` added and reformats the file; the adapter writes only what it needs.
- `uninstallPlan(env, baseline)` takes the files as they were before the install when `conveno uninstall` still has the backup. A `permissions.allow` list or `permissions` object that was already there stays, even when empty, once our rule is gone. Without a baseline an emptied list is taken to be Conveno's own and goes.
- `plan` returns an empty list when everything is installed. A changed conveno command replaces the entries instead of duplicating them.
- A hook named `conveno` that does not run `hook antigravity ...` belongs to the user: `plan` and `uninstallPlan` throw and name the file.
- Config is read from `<home>/.gemini`. Antigravity's docs name no environment variable that moves it.
- Antigravity CLI does not read hooks from `settings.json`; they only load from `hooks.json`.

## Hook contract

Antigravity runs the command with a JSON object on stdin (`conversationId`, `workspacePaths`, `transcriptPath`, `modelName`, `lastUserInput`, and for `PreInvocation` `invocationNum` and `initialNumSteps`). The adapter finds the session by the CLI process above the hook (`session.byHost`), and records `conversationId` as the session's native id (`session.setNative`), which is how the relay finds its session.

`SessionStart` and `PreInvocation` take undelivered messages (`message.deliver`) and print:

```json
{"injectSteps":[{"systemMessage":{"systemMessage":"<formatHookContext output>"}}]}
```

`PreInvocation` runs before every model call, not once per user prompt, so a message that arrives during a long tool loop is delivered at the next step. An injected system message stays in the conversation history, which is why a step is added only when a message is waiting.

Every event prints nothing and exits 0 when there is no session, nothing to say, an unknown event, or any error.

## End of turn: `Stop`

Stdin has the common fields plus `executionNum`, `terminationReason`, an optional `error`, `fullyIdle` and `continuationActive`. `terminationReason` is the `ExecutorTerminationReason` name without its prefix; `NO_TOOL_CALL` is a normal turn end, the others are `MAX_INVOCATIONS`, `MAX_FORCED_INVOCATIONS`, `MAX_TOKEN_BUDGET_EXCEEDED`, `ERROR`, `USER_CANCELED`, `TERMINAL_STEP_TYPE`, `TERMINAL_CUSTOM_HOOK` and `INJECTED_RESPONSE` (agy 1.5.21's built-in hooks guide, the `Stop` contract). `{"decision":"continue","reason":"<text>"}` re-enters the loop with `reason` as a system message.

The hook always records the end of the turn (`turn.end`, the session is idle). After a turn that ended with `NO_TOOL_CALL` and no `error`:

1. With messages waiting (auto mode), it continues with them, through the shared `endTurnContinuation`, so the daemon's auto-mode limit bounds the chain.
2. Otherwise, when no relay is connected (the session's tier is `next_turn`, not `live`) and `continuationActive` is false, it continues once with a request to start the relay. `continuationActive` is true while the agent does work a `Stop` hook asked for, so this happens at most once per turn.

`fullyIdle` is not checked. The relay is started with `IsDaemon` true, so while it runs `fullyIdle` is still true (checked live, agy 1.5.25); without it `fullyIdle` stays false.

## Idle wake: `conveno agy-relay`

agy gives the agent's own shell (`run_command`) `ANTIGRAVITY_CONVERSATION_ID`, `ANTIGRAVITY_AGENTAPI_EXE` (agy itself) and the language server's address and CSRF token; hooks and MCP servers get none of them. `<agy> agentapi send-message <conversation id> <text>` from that shell starts a turn in an idle conversation. So the agent starts the relay as a background command, told to by the plugin's rule and, when it did not, by the `Stop` hook.

The relay (packages/cli/src/agy-relay.ts):

- exits with one line when those variables are missing, when agy is not an `.exe` on Windows, or under a one-shot `agy -p` run;
- finds the Conveno session whose native id is its conversation, waiting while the hooks have not set it yet (10 minutes at most);
- runs the shared waker, so the session's tier is `live` while it is connected, and sends each batch with `agentapi send-message`, running agy directly, never through a shell, so the text stays one argument. A batch longer than 16000 characters is announced in one line and read with the `inbox` tool;
- gives each `agentapi send-message` 120 s; one killed at that limit counts as sent (agy may already have taken it), so its messages are not requeued and sent twice;
- reconnects quietly when the daemon restarts, exits quietly when agy exits, and exits with one line when another relay for the same conversation takes over.

agy tells the agent when a background command prints or ends, so the relay prints nothing while it works.

### What the relay also reads: agy's log

Antigravity runs no hook when the person declines a tool call or presses Esc (checked live, agy 1.5.25: the turn ends with no `Stop` and no `PostToolUse`), and no hook says that a command permission prompt opened. Without help the session stays busy and holds every message until the person types, and the prompt shows no need. agy's own log (`<ANTIGRAVITY_APP_DATA_DIR>/log/cli-*.log`) records both, and names the conversation, so the relay reads it (packages/cli/src/agy-log.ts and agy-watch.ts), about once a second, for its own conversation only:

- `Surfacing tool confirmation: "Bash" at step N`: a permission prompt opened. The session gets the need `agy-permission`, `in-window`, with the command from the transcript's last planner step ("Antigravity wants to run: ...").
- `Responding to tool confirmation: convID=<id>, stepIdx=N, approved=...`: it was answered; the need clears.
- `Cancel requested for cascade <id>`: the turn was cancelled (a decline, or Esc). The need clears and the turn ends (`turn.end`, no continuation) 1.5 s later unless a `Sending user message to conversation <id>` line shows the person already typed the next prompt. The waker then sends whatever waits.

The log is found by the conversation id (newest `cli-*.log` that names it), so a second agy process (a helper, the app) has a log of its own and never touches this conversation. At start the relay reads only the prompt that is open, never old cancels. If a later agy words these lines differently, nothing happens: the hooks work as before. The `Stop` and `PreInvocation` hooks also clear the permission need.

Hooks of a subagent (their `conversationId` differs from `rootConversationId`) are ignored for the turn: the session follows the root conversation, so a subagent's model call can neither move the window to its id nor end the turn.

On Windows agy runs the agent's commands in PowerShell. The rule names the relay as `node <bin.js> agy-relay` (a `conveno.ps1` shim could be blocked by the execution policy), with PowerShell's `&` in front when the node path is quoted.

Setup offers to write one `command(...)` allow rule for the relay, the exact command line the plugin rule tells the agent to run, so agy does not ask the first time. It asks "Allow Conveno's helper in Antigravity now, so it doesn't ask you the first time?" (default yes; `--accept antigravity-allow-relay` says yes without asking), and only when agy 1.5.8 or newer is installed. Before 1.5.8 a `command(...)` rule is not an exact match on every agy. agy parses a POSIX command line into statements and checks each against the rules by prefix (agy.strings changelog: 1.1.2 nested command substitutions checked against the allowlist, 1.1.5 pipelines split, 1.1.8 a chained command needs its own allow-always rule; symbols `splitCmdStatements`, `CheckCommandLists`). On Windows an exact match for PowerShell and cmd is only required since 1.5.8 ("A command with hidden extra statements, such as `git status '&& del secret.txt'`, could otherwise be approved by a rule meant only for `git status`"), and an older agy would let `<relay>; <anything>` pass. Setup removes any other relay rule an earlier version wrote and keeps the exact one the user accepted. If the version cannot be read, existing relay rules are left alone. Without the rule the user approves the relay once (agy offers allow-always); the plugin rule tells the agent that a refusal is fine.

## Hook command quoting on Windows

The hooks page does not say which shell runs a hook command. On Windows (agy 1.5.21) the quoted form below ran live: the `PreInvocation` and `Stop` hooks worked with a quoted `node.exe` path, so hooks do not go through PowerShell the way the agent's own commands do. When `conveno` on PATH is this install the command is plain `conveno hook antigravity PreInvocation` and no quoting applies. Otherwise on Windows the words with spaces are put in double quotes and paths use forward slashes (`"C:/Program Files/nodejs/node.exe" "C:/Users/x/AppData/Roaming/npm/node_modules/@conveno/cli/dist/bin.js" hook antigravity PreInvocation`), which bash, `cmd.exe` and Node all read the same way.

## Sources

- Hooks: https://antigravity.google/docs/hooks (locations, structure, events, stdin fields, `injectSteps`, `Stop` decision, `timeout` in seconds, CLI does not load hooks from `settings.json`); agy 1.5.21's built-in hooks guide for `terminationReason` values and `continuationActive`.
- Rules in a plugin: agy 1.5.21's built-in `migrate-agent-settings` skill ("Step 3: Write the plugin": `plugin.json` plus `rules/<name>.md` starting with `trigger: always_on`).
- Permissions: https://antigravity.google/docs/cli/headless ("Permissions in headless mode", `command(...)` rules in `permissions.allow`).
- MCP: https://antigravity.google/docs/mcp (`~/.gemini/config/mcp_config.json`, `.agents/mcp_config.json`)
- CLI: https://antigravity.google/docs/cli/using, https://antigravity.google/docs/cli/headless, https://antigravity.google/docs/cli/acp
- Seen live with agy 1.5.21 on Windows (signed in, interactive, default permission mode): the plugin rule loads and the agent started the relay from it; a command starting with a quoted path fails in agy's PowerShell; the `command(...)` rule Conveno wrote then let the relay start without a prompt (no longer written); `conveno agy-relay` woke the idle conversation about 1 s after `conveno send`, twice in a row; the session went back to idle after each turn; the relay was gone within 8 s of agy exiting.
