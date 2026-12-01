# @conveno/adapter-opencode

Conveno adapter for OpenCode. Exports `opencodeAdapter` (named and default).

- Detect: runs `opencode --version`.
- Install: adds a local MCP server named `conveno` that runs `<conveno command> mcp --cli opencode` to the global config.
- Supported: the latest 1.x (1.19.x) and 2.4 or later. 2.2 and 2.3 still get a working config, but `conveno doctor` asks you to update for waking.
- Install on a known OpenCode version (1.x or 2.x): also writes the Conveno plugin, `<config dir>/plugins/conveno.js`, in the form that version loads (see Plugin).
- Uninstall: removes only our `conveno` entry, from `mcp.servers` and from `mcp`, and deletes the plugin file if it starts with Conveno's marker line (`// conveno-plugin:`, any version).
- Delivery tier: `inbox`. With the plugin, sessions in auto mode also get end of turn and idle wake.

The config file is `~/.config/opencode/opencode.jsonc` if present, else `opencode.json`, else a new `opencode.json`. Edits are made with `jsonc-parser`, so comments and trailing commas in existing files are kept. A file that does not parse is left untouched and the error says where.

## Config shape

The current OpenCode docs (V2) put servers under `mcp.servers`, not directly under `mcp`, and have no `enabled` field: servers connect automatically and `disabled: true` turns one off. V2 entry:

```jsonc
{ "mcp": { "servers": { "conveno": { "type": "local", "command": ["conveno", "mcp", "--cli", "opencode"] } } } }
```

V1 (older releases) used `mcp.<name>` with `enabled`:

```jsonc
{ "mcp": { "conveno": { "type": "local", "command": ["conveno", "mcp", "--cli", "opencode"], "enabled": true } } }
```

Choice of shape: the adapter runs `opencode --version`.

1. Known version below 2.2.0: always V1, even with no existing config. 2.2.0 is the first V2 release in the GitHub release list (https://github.com/sst/opencode/releases; no 2.0.x or 2.1.x tags exist, and the 1.x line continued to 1.19.6).
2. Known version 2.2.0 or later: V2.
3. Unknown version: V2 only if the config already has an `mcp.servers` object, otherwise V1 (including no config, no `mcp` key, or an empty `mcp`). V1 is the safer default: every 1.x release reads it, and the 1.19.6 source (`packages/opencode/src/config/v2-compat.ts`, `normalizeMcp`) shows 1.x also normalises the V2 `mcp.servers` envelope, while the V2 docs only promise V2. Earlier 1.x releases were not checked against `mcp.servers`; in 1.19.6 an `mcp` entry without a `type` is logged and ignored, not fatal.

When it writes one shape it removes our entry from the other. Uninstall removes our entry from both shapes.

## Is `mcp.servers` right for 2.x? (checked 2026-11-27)

Yes, and a config with entries directly under `mcp` still works next to it. A real opencode.jsonc written for 1.x has `mcp.<name>` entries, which raised the question of whether `servers` would be read as a server called "servers". It is not:

- Docs, https://opencode.ai/docs/mcp-servers/: local servers go under `mcp.servers.<name>`, "V2 does not place server names directly under `mcp`", and the off switch is `disabled`, not `enabled`. https://opencode.ai/docs/config/ shows the same layout. Neither page shows a V1 layout.
- Schema, https://opencode.ai/config.json: `mcp.properties.servers` is the V2 map (`Mcp.LocalConfigEncoded`, with `disabled`). `mcp.additionalProperties` still accepts the legacy `mcp.<name>` entry (`McpLocalConfig`, with `enabled`) and marks it `"deprecated": true`.
- Source, tag v2.3.2 (https://github.com/sst/opencode), `packages/core/src/config/normalize.ts`: for each key under `mcp`, a key named `servers` whose value is not itself a server (`type` is not `local` or `remote`) is read as the native map. Every other key is migrated as a legacy server (`packages/core/src/v1/config/migrate.ts`, `migrateMcp`, `enabled` becomes `!disabled`), and both sets are merged.

So the adapter keeps writing `mcp.servers.conveno` for 2.2.0 and later and leaves existing `mcp.<name>` entries alone. The legacy layout is deprecated, so writing it for 2.x would only add to what has to be migrated later. V1 is still written for versions below 2.2.0 and for an unknown version with no `mcp.servers`. Run live against OpenCode 2.4.3 on Linux on 2026-11-30: `opencode debug config` shows the entry, the server's `GET /api/mcp` reports `conveno` as `connected`, and the model called `conveno.whoami` through it. Not run on Windows or macOS.

## Where 2.x is published

`npm view opencode-ai dist-tags.latest` is 1.19.6, so the `opencode-ai` package is still the 1.x line. The V2 docs install 2.x as `@opencode/cli` on npm (`latest` is 2.4.3), `brew install anomalyco/tap/opencode-v2`, or `curl -fsSL https://opencode.ai/v2/install | bash`. `opencode --version` reports the installed line either way, which is what the adapter reads.

## Sources

- https://opencode.ai/docs/mcp-servers/ (local server fields: `type`, `command`, `cwd`, `environment`, `disabled`)
- https://opencode.ai/docs/config/ (global path `~/.config/opencode/opencode.json(c)`; JSON and JSONC are both supported)

The docs list no Windows-specific global path, so `~/.config/opencode` is used on every OS.

## Config location overrides

1. `OPENCODE_CONFIG`, when set, names one config file. That file is the only one the adapter reads or writes (it is created if missing).
2. Otherwise `$XDG_CONFIG_HOME/opencode/` when `XDG_CONFIG_HOME` is an absolute path.
3. Otherwise `~/.config/opencode/`.

Source for the default location: https://opencode.ai/docs/config/ (global config at `~/.config/opencode/opencode.json(c)`). That page does not describe `OPENCODE_CONFIG` or `XDG_CONFIG_HOME`; honouring them follows the XDG convention and the variable OpenCode's own tooling uses for a custom config file. Check them against the docs when they list them.

## `opencode mcp list` shows nothing on 2.x

The nightly check saw `No MCP servers configured` from `opencode mcp list` on 2.4.3 while `opencode debug config` showed `mcp.servers.conveno`. The config is fine. It is a race in OpenCode: `mcp list` asks the background server for `GET /api/mcp` (`packages/cli/src/commands/handlers/mcp/list.ts` at tag v2.4.3), and the first request to a folder boots that folder's services and answers before the configured servers register (`packages/core/src/mcp/index.ts`, `reconcile`: "Initial connections stay asynchronous so one slow server does not block Location startup"). Live on 2.4.3: the first `opencode mcp list` after the server started printed `No MCP servers configured`, the second and third printed `✓ conveno  connected`; `curl /api/mcp` did the same (`"data":[]`, then `{"name":"conveno","status":{"status":"connected"}}`). A compat check should ask twice or wait before it judges.

## Plugin: end of turn and idle wake

Both lines load a file from the global plugin folder, `~/.config/opencode/plugins/` (`$XDG_CONFIG_HOME/opencode/plugins/` when set; `packages/util/src/global-roots.ts` at v2.4.3 uses `XDG_CONFIG_HOME` or `~/.config` on every OS). The two plugin APIs differ, so `conveno init` writes the one for the version `opencode --version` reports, to the same path, and replaces ours when the version changes line. An unknown version gets no plugin. A file at the path that does not start with `// conveno-plugin:` makes `plan` fail rather than being overwritten.

### 1.x (`// conveno-plugin: 1`)

OpenCode 1.x loads every `.js` and `.ts` file in the global plugin folder at startup (https://opencode.ai/docs/plugins/, "From local files"; `packages/opencode/src/config/plugin.ts`, `load`, in the `opencode-v1` reference at v1.19.6). Each exported function is called with a context that holds an SDK `client` and returns hooks (`packages/opencode/src/plugin/index.ts`, `getLegacyPlugins`: every export must be a function). `ConvenoPlugin`:

1. On `session.idle` of a top-level session (no `parentID`, checked with `client.session.get`), it runs `conveno hook opencode Idle` with the session id on stdin. That calls `turn.end`; in auto mode with messages waiting it prints the continuation prompt, and the plugin sends it with `client.session.promptAsync` (`POST /session/{id}/prompt_async`).
2. Otherwise it starts `conveno hook opencode Listen`, the same listener as Claude Code's (`waitForWork`), which prints the prompt when work arrives while the session is idle. The plugin sends it the same way.
3. `promptAsync` always answers 204; a prompt that cannot run arrives later as a `session.error` event (`{ sessionID?, error }`). The plugin keeps the ids it just sent and runs `Requeue` for them if that event comes before the session turns busy (verified in 1.19.6: `handlers/session.ts:311-328` publishes it when `prompt` fails; `prompt` stores the user message at `session/prompt.ts:1057` and only then enters the loop that sets `busy`, `session/run-state.ts:64`; so an error after `busy` means the prompt did run. A `session.idle` is published only when a run ends or a cancel finds no runner, `session/status.ts:39-45`, `run-state.ts:76-80`, never for a prompt that fails before `busy`; an idle event does not clear the batch, since a cancel could publish one before the error).
4. It stops the listener when that session turns busy (`session.status` with `type: "busy"`), when another session goes idle, and in `dispose`.

### 2.x (`// conveno-plugin: 2`)

Facts, from https://opencode.ai/docs/plugins/ , https://opencode.ai/docs/build/plugins/, https://opencode.ai/docs/build/plugins/server/ and https://opencode.ai/docs/build/plugins/migrate-v1/, and the v2.4.3 source:

- Loading: global `plugins/` holds direct `.ts` and `.js` files and plugin directories (docs, "Discover"); a standalone file is admitted as a server source (`packages/core/src/plugin/module.ts`, `load`: "Legacy auto-discovery still admits standalone server sources"). Changes reload without a restart. The plugin shows in `GET /api/plugin` with `source.path` set to our file.
- Shape: the default export is `{ id, setup(ctx) }`, the object `Plugin.define` returns (`module.ts`, `Module` schema), so our file imports nothing from `@opencode/plugin`. `setup` may return a cleanup function. V1 plugins (named function exports) are not loaded: "V1 plugin implementations do not run in V2".
- Process: the plugin runs inside the OpenCode server process (checked: `process.pid` in `setup` is the pid of `opencode serve`), which is also the parent of the MCP server it starts, so hooks it spawns find the session by host process.
- Events: `ctx.event.subscribe({ types, signal })`. The ephemeral `session.status` and the deprecated `session.idle` (`packages/schema/src/session-status-event.ts`) are **not** delivered to plugins on 2.4.3: a plugin that subscribed to everything saw `session.execution.started`, `session.text.*`, `session.step.*`, `session.execution.succeeded` and no `session.status` or `session.idle`. The plugin uses the durable `session.execution.started`, `succeeded`, `failed` and `interrupted` (`packages/schema/src/session-event.ts`; `interrupted` has `reason` of `user`, `shutdown`, `superseded` or `inactivity`).
- Sending a prompt: `ctx.session.prompt({ sessionID, text })`, the same call as `POST /api/session/{sessionID}/prompt`. It returns once the message is queued and starts the agent when the session is idle (`delivery` defaults to `steer`; `packages/schema/src/session-inbox.ts`). The plugin tracks busy sessions from the execution events and sends `delivery: "steer"` to a busy one (it reaches the agent before its next model call) and `"queue"` to an idle one and from the idle hook. Which 2.x release first has `experimental.idle`, `delivery` and the execution events is UNVERIFIED (the clone has one tag), so the plugin checks each at run time instead of relying on `V2_MIN`.
- Events of every location reach every plugin instance, so the plugin checks `ctx.session.get({ sessionID })` for `parentID` (top-level only) and `location.directory === ctx.location.directory`.

What it does: `succeeded` runs `Idle` (continuation in auto mode with messages waiting); `failed`, or `interrupted` by the user or for inactivity, runs `Stopped` (records the end with `allowContinue: false`, never continues); `interrupted` as superseded or shutdown does nothing. If `Idle` or `Stopped` printed nothing it starts `Listen` for idle wake. `started` of the listener's session, a newer end, and unloading the plugin stop the listener. The prompt goes through `hook-delivery.ts` like every other adapter, so `ownSession` and the single auto limit apply.

Verified live on OpenCode 2.4.3 (Linux, free built-in model, no sign-in): with the session idle and auto on, a message from another session woke it (the prompt began "[conveno] Auto mode: 1 message arrived ..."); a message sent while a turn ran became the next prompt right after it ended.

Several folders on 2.x (issue #25): all terminals share one background server (`opencode` connects to it; `packages/cli/src/services/server-connection.ts`), and it is the host process of every Conveno MCP server it starts, so every Conveno session of 2.x has the same `hostPid`. The plugin therefore sends `ctx.location.directory` as `directory` in the hook's stdin JSON, the adapter's `hook` puts it on `HookContext.cwd`, and `ownSession` passes it to `session.byHost` as `cwd`. The daemon keeps the sessions that share the pid and whose registered `cwd` is the same folder (same comparison as peek) and answers when exactly one is left. The 1.x plugin sends no directory: each 1.x folder has its own process.

Still ambiguous: two OpenCode sessions in the same folder. The stdio MCP server is started once per folder, not per session, so they are one Conveno session, and `byHost` gives `null` only if two Conveno sessions exist for that folder and pid. Use separate folders (or worktrees) when you want separate Conveno sessions.

Verified live on OpenCode 2.4.3 (Linux, throwaway HOME and XDG dirs, one `opencode serve`, the free built-in model, no sign-in): sessions in two folders, auto on in both. A message sent to each woke only that folder's session; the other session's context did not contain it. Closing one folder's MCP server (`POST /api/experimental/mcp/conveno/disconnect` for that folder) closed its stdio, the MCP server unregistered, and `conveno status` showed that session offline while the other stayed online; the server process itself stayed alive, so the offline mark came from the stdio close and not from `isAlive(hostPid)`.

| Tier | OpenCode 1.x | OpenCode 2.x |
| --- | --- | --- |
| Next turn | no | no |
| End of turn | plugin (auto mode) | plugin (auto mode) |
| Idle wake | plugin (auto mode) | plugin (auto mode) |

Next-turn delivery would need the plugin to add text to the user's message (1.x `chat.message`, 2.x `ctx.session.hook("prompt", ...)`); it is not done.

Not verified: the 1.x plugin against a running OpenCode 1.x (it is loaded as an ES module in the tests and the hooks run against the real daemon); Windows and macOS for either line; `Stopped` after a real failure or user interrupt (unit-tested only); several folders on one 2.x server.

## Peek

OpenCode keeps sessions in SQLite, `opencode.db` in `$XDG_DATA_HOME/opencode` (default `~/.local/share/opencode`, also on Windows and macOS; `opencode-<channel>.db` for other channels; `OPENCODE_DB` overrides). The reader opens it read-only with `node:sqlite` and matches the top-level session whose `directory` is the session's cwd and that was updated since it started. It reads two stores from the same file. OpenCode 2.x writes `session_v2`, `session_message` (rows of type `user` and `assistant`; `synthetic`, `idle` and the like are skipped) and `session_part` (assistant `text` and `tool` parts, `reasoning` skipped); the reader tries these first. OpenCode 1.x wrote `session`, `message` and `part`, and a file carried over from 1.x can hold both, so the reader falls back to them when the 2.x tables have no matching session. The location is the same on Linux, macOS and Windows (`$XDG_DATA_HOME` or `~/.local/share`, under the user's home folder), because OpenCode uses xdg-basedir paths on every OS (`packages/util/src/global-roots.ts` at v2.4.3). Tests use synthetic databases only; the 2.x layout was also checked against a database written by a live 2.4.3 in a throwaway home. Sources: reference/src/opencode `packages/core/src/database/database.ts`, `packages/core/src/global.ts`, `packages/core/src/session/sql.ts`, `packages/schema/src/v1/session.ts`.

## ACP worker

`conveno spawn opencode --acp` runs `opencode acp` (https://opencode.ai/docs/cli/acp/, `packages/opencode/src/cli/cmd/acp.ts` in the reference clone) and drives it over stdio. OpenCode 1.19.6 was checked live here with `initialize` and `session/new` only, no prompt: it answered protocol version 1, created a session without a sign-in, started the Conveno MCP server passed in `session/new`, and exited when its stdin closed. See `packages/protocol/PROTOCOL.md`, section 6.8.
