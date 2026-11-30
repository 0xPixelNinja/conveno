# @conveno/adapter-opencode

Conveno adapter for OpenCode. Exports `opencodeAdapter` (named and default).

- Detect: runs `opencode --version`.
- Install: adds a local MCP server named `conveno` that runs `<conveno command> mcp --cli opencode` to the global config.
- Install on OpenCode 1.x: also writes the Conveno plugin, `<config dir>/plugins/conveno.js`.
- Uninstall: removes only our `conveno` entry, from `mcp.servers` and from `mcp`, and deletes the plugin file if it starts with Conveno's marker line.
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

So the adapter keeps writing `mcp.servers.conveno` for 2.2.0 and later and leaves existing `mcp.<name>` entries alone. The legacy layout is deprecated, so writing it for 2.x would only add to what has to be migrated later. V1 is still written for versions below 2.2.0 and for an unknown version with no `mcp.servers`. Not run against a live OpenCode 2.3.2 on Windows.

## Where 2.x is published

`npm view opencode-ai dist-tags.latest` is 1.19.6, so the `opencode-ai` package is still the 1.x line. The V2 docs install 2.x as `@opencode/cli` on npm (`latest` is 2.4.2), `brew install anomalyco/tap/opencode-v2`, or `curl -fsSL https://opencode.ai/v2/install | bash`. `opencode --version` reports the installed line either way, which is what the adapter reads.

## Sources

- https://opencode.ai/docs/mcp-servers/ (local server fields: `type`, `command`, `cwd`, `environment`, `disabled`)
- https://opencode.ai/docs/config/ (global path `~/.config/opencode/opencode.json(c)`; JSON and JSONC are both supported)

The docs list no Windows-specific global path, so `~/.config/opencode` is used on every OS.

## Config location overrides

1. `OPENCODE_CONFIG`, when set, names one config file. That file is the only one the adapter reads or writes (it is created if missing).
2. Otherwise `$XDG_CONFIG_HOME/opencode/` when `XDG_CONFIG_HOME` is an absolute path.
3. Otherwise `~/.config/opencode/`.

Source for the default location: https://opencode.ai/docs/config/ (global config at `~/.config/opencode/opencode.json(c)`). That page does not describe `OPENCODE_CONFIG` or `XDG_CONFIG_HOME`; honouring them follows the XDG convention and the variable OpenCode's own tooling uses for a custom config file. Check them against the docs when they list them.

## Plugin (OpenCode 1.x): end of turn and idle wake

OpenCode 1.x loads every `.js` and `.ts` file in the global plugin folder at startup (https://opencode.ai/docs/plugins/, "From local files": `~/.config/opencode/plugins/`; `packages/opencode/src/config/plugin.ts`, `load`, globs `{plugin,plugins}/*.{ts,js}` in each config directory, the global one included, at tag v1.19.6). Each exported function is called with a context that holds an SDK `client` and returns hooks (`packages/opencode/src/plugin/index.ts`, `getLegacyPlugins`: every export must be a function).

`conveno init` writes `conveno.js` there. It has one export, `ConvenoPlugin`, no imports beyond `node:child_process`, and the conveno command baked in. The first line is the marker `// conveno-plugin: 1`; a different file at that path makes `plan` fail with an error rather than overwrite it. What the plugin does:

1. On `session.idle` of a top-level session (no `parentID`, checked with `client.session.get`), it runs `conveno hook opencode Idle` with the session id on stdin. That calls `turn.end`; in auto mode with messages waiting it prints the continuation prompt, and the plugin sends it with `client.session.promptAsync({ path: { id }, body: { parts: [{ type: "text", text }] } })` (`POST /session/{id}/prompt_async`, `packages/sdk/js/src/gen/sdk.gen.ts`).
2. Otherwise it starts `conveno hook opencode Listen`, the same listener as Claude Code's (`waitForWork`), which prints the prompt when work arrives while the session is idle. The plugin sends it the same way.
3. It stops the listener when that session turns busy (`session.status` with `type: "busy"`), when another session goes idle, and in `dispose`. The listener also stops by itself when OpenCode exits, its session goes offline, or a newer listener replaces it.

The hook finds its session by its host process like every other hook: the plugin runs inside the OpenCode process, which is also the process that started the MCP server. On Windows a bare `conveno` command is a `.cmd` shim, so the plugin starts it through the shell there; every argument is a fixed word.

| Tier | OpenCode 1.x | OpenCode 2.x |
| --- | --- | --- |
| Next turn | no | no |
| End of turn | plugin (auto mode) | no |
| Idle wake | plugin (auto mode) | no |

OpenCode 2.x has a different plugin API (`Plugin.define` with `setup(ctx)`, `ctx.event.subscribe`, `ctx.session.prompt`) and "V1 plugin implementations do not run in V2" (https://opencode.ai/docs/build/plugins/migrate-v1/, https://opencode.ai/docs/build/plugins/server/). The 2.x docs read do not say which global folder it loads plugins from, so no plugin is installed for 2.x or for a version `opencode --version` does not report; those sessions read messages through the inbox tool.

Next-turn delivery would need the plugin to add text to the user's message (`chat.message`), which means building OpenCode part objects with their own ids; it is not done.

Not verified against a running OpenCode: the plugin source is loaded as an ES module in the tests and the hooks run against the real daemon, but OpenCode itself was not available here.

## Peek

OpenCode keeps sessions in SQLite, `opencode.db` in `$XDG_DATA_HOME/opencode` (default `~/.local/share/opencode`, also on Windows and macOS; `opencode-<channel>.db` for other channels; `OPENCODE_DB` overrides). The reader opens it read-only with `node:sqlite` and matches the top-level session whose `directory` is the session's cwd and that was updated since it started. It reads the `message` and `part` tables (the v1 session store); the newer `session_message` table is not read. Sources: reference/src/opencode `packages/core/src/database/database.ts`, `packages/core/src/global.ts`, `packages/core/src/session/sql.ts`, `packages/schema/src/v1/session.ts`.

## ACP worker

`conveno spawn opencode --acp` runs `opencode acp` (https://opencode.ai/docs/cli/acp/, `packages/opencode/src/cli/cmd/acp.ts` in the reference clone) and drives it over stdio. OpenCode 1.19.6 was checked live here with `initialize` and `session/new` only, no prompt: it answered protocol version 1, created a session without a sign-in, started the Conveno MCP server passed in `session/new`, and exited when its stdin closed. See `packages/protocol/PROTOCOL.md`, section 6.8.
