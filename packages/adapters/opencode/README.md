# @conveno/adapter-opencode

Conveno adapter for OpenCode. Exports `opencodeAdapter` (named and default).

- Supported: OpenCode 2.2.1 or newer. OpenCode 1 is not supported. 2.2.1 is the first release with the `experimental.idle` plugin hook the plugin needs (checked in the tagged sources: `packages/plugin/src/promise/session.ts` has it at v2.2.1, not at v2.2.0). Live-tested on 2.4.5.
- Detect: runs `opencode --version`.
- Install: adds a local MCP server named `conveno` under `mcp.servers` that runs `<conveno command> mcp --cli opencode`, and writes the Conveno plugin, `<config dir>/plugins/conveno.js`. An entry an OpenCode 1 setup left directly under `mcp` is removed. A known version older than 2.2.1 makes setup stop with a plain message to update (`opencode upgrade --major` from 1.x, `opencode upgrade` from 2.2.0); the setup screen offers the same update. An unknown version gets the MCP entry and no plugin.
- Uninstall: removes only our `conveno` entry, from `mcp.servers` and from `mcp`, and deletes the plugin file if it starts with Conveno's marker line (`// conveno-plugin:`). That includes the OpenCode 1 plugin an older Conveno wrote at the same path.
- Delivery tier: `inbox`. With the plugin, sessions in auto mode also get end of turn and idle wake.

The config file is `<config dir>/opencode.jsonc` if present, else `opencode.json`, else a new `opencode.json`. Edits are made with `jsonc-parser`, so comments and trailing commas in existing files are kept. A file that does not parse is left untouched and the error says where.

## Config shape

Servers go under `mcp.servers` and have no `enabled` field: servers connect automatically and `disabled: true` turns one off.

```jsonc
{ "mcp": { "servers": { "conveno": { "type": "local", "command": ["conveno", "mcp", "--cli", "opencode"] } } } }
```

## Is `mcp.servers` right for 2.x? (checked 2026-11-27)

Yes, and a config with entries directly under `mcp` still works next to it. A real opencode.jsonc written for 1.x has `mcp.<name>` entries, which raised the question of whether `servers` would be read as a server called "servers". It is not:

- Docs, https://opencode.ai/docs/mcp-servers/: local servers go under `mcp.servers.<name>`, "V2 does not place server names directly under `mcp`", and the off switch is `disabled`, not `enabled`. https://opencode.ai/docs/config/ shows the same layout. Neither page shows a V1 layout.
- Schema, https://opencode.ai/config.json: `mcp.properties.servers` is the V2 map (`Mcp.LocalConfigEncoded`, with `disabled`). `mcp.additionalProperties` still accepts the legacy `mcp.<name>` entry (`McpLocalConfig`, with `enabled`) and marks it `"deprecated": true`.
- Source, tag v2.3.2 (https://github.com/sst/opencode), `packages/core/src/config/normalize.ts`: for each key under `mcp`, a key named `servers` whose value is not itself a server (`type` is not `local` or `remote`) is read as the native map. Every other key is migrated as a legacy server (`packages/core/src/v1/config/migrate.ts`, `migrateMcp`, `enabled` becomes `!disabled`), and both sets are merged.

So the adapter keeps writing `mcp.servers.conveno` for 2.2.0 and later and leaves existing `mcp.<name>` entries alone. The legacy layout is deprecated, so writing it for 2.x would only add to what has to be migrated later. V1 is still written for versions below 2.2.0 and for an unknown version with no `mcp.servers`. Run live against OpenCode 2.4.3 on Linux on 2026-11-30: `opencode debug config` shows the entry, the server's `GET /api/mcp` reports `conveno` as `connected`, and the model called `conveno.whoami` through it. Not run on Windows or macOS.

## Sources

- https://opencode.ai/docs/mcp-servers/ (local server fields: `type`, `command`, `cwd`, `environment`, `disabled`)
- https://opencode.ai/docs/config/ (global path `~/.config/opencode/opencode.json(c)`; JSON and JSONC are both supported)

The docs list no Windows-specific global path, so `~/.config/opencode` is used on every OS.

## Config location overrides

1. `OPENCODE_CONFIG`, when set, names one config file. That file is the only config file the adapter reads or writes (it is created if missing). The plugin still goes to the config directory below.
2. The config directory is `OPENCODE_CONFIG_DIR` when it is an absolute path. OpenCode then reads its global config and its `plugins/` folder there instead of the default (`packages/util/src/global.ts` and `packages/cli/src/server-process.ts` at v2.4.5). Checked live on 2.4.5: with `OPENCODE_CONFIG_DIR` set, `conveno setup` wrote `opencode.json` and `plugins/conveno.js` there and the server loaded both.
3. Otherwise `$XDG_CONFIG_HOME/opencode/` when `XDG_CONFIG_HOME` is an absolute path.
4. Otherwise `~/.config/opencode/`.

## `opencode mcp list` shows nothing on 2.x

The nightly check saw `No MCP servers configured` from `opencode mcp list` on 2.4.3 while `opencode debug config` showed `mcp.servers.conveno`. The config is fine. It is a race in OpenCode: `mcp list` asks the background server for `GET /api/mcp` (`packages/cli/src/commands/handlers/mcp/list.ts` at tag v2.4.3), and the first request to a folder boots that folder's services and answers before the configured servers register (`packages/core/src/mcp/index.ts`, `reconcile`: "Initial connections stay asynchronous so one slow server does not block Location startup"). Live on 2.4.3: the first `opencode mcp list` after the server started printed `No MCP servers configured`, the second and third printed `✓ conveno  connected`; `curl /api/mcp` did the same (`"data":[]`, then `{"name":"conveno","status":{"status":"connected"}}`). A compat check should ask twice or wait before it judges.

## Plugin (`// conveno-plugin: 2`)

The plugin is loaded from the global plugin folder, `<config dir>/plugins/`. A file at that path that does not start with `// conveno-plugin:` makes `plan` fail rather than being overwritten. It runs `conveno hook opencode <event>` and sends what that prints; it does no Conveno work itself.

What it does:

- Delivery. Each prompt it sends has a stable id, `msg_conveno_` and 32 hex characters of a SHA-256 of the OpenCode session id and the Conveno message ids, and `metadata: { conveno: { ids } }`. A failed send is retried with the same id (after 0.25, 1 and 3 s). Only a definite rejection (`Session.NotFoundError`, `Session.PromptConflictError`, `SchemaError` or another 4xx) runs `Requeue`. After the last retry of a failure that may not be final, the messages stay delivered; the daemon's own recovery covers them, and a later send of the same messages has the same id.
- Delivery states (PROTOCOL.md 5.11): once OpenCode takes a prompt steered into a running turn it runs `Report` with `held` (a wake of an idle session, or one queued as the turn ends, starts at once and is not held), and `session.inbox.delivered` of our id runs `Report` with `delivered`. The reports of one prompt run in order, and `held` is skipped when delivery came first. When the retries run out on a failure that may not be final, `Report` says `unknown` and the messages are not sent again on their own. `session.inbox.cancelled` (the user removed the queued prompt, the session was stopped or moved) runs `Requeue`.
- Needs you (PROTOCOL.md 5.10): `permission.asked` and `form.created` run `Ask` for the top-level session the request belongs to (a subagent's request counts for its parent). `Ask` calls `needs.set`; when Conveno's screen can answer it, it waits with `needs.wait` (4 s rounds, under the client's 5 s request timeout) and prints the reply, which the plugin sends with `ctx.permission.reply` or `ctx.session.form.reply`. Only the person answers; nothing is decided for them. A permission offers Allow once, Always allow (when OpenCode can save a rule for it) and Deny. A form is answerable on Conveno's screen when it has one visible field of text, a choice (with a typed answer when the form allows one) or yes/no, and only on 2.4.5 or newer; other forms, and fields that look like a secret, are shown as `in-window`. `permission.replied`, `form.replied` and `form.cancelled` for a request not answered from Conveno run `Settled` (`needs.clear` with `answered_elsewhere` or `cancelled`). Requests already waiting when the plugin loads are shown again. After a lost connection the hook sets the need again only if the daemon no longer knows it, since setting it again drops an answer already given.
- Turn end: `session.execution.succeeded` runs `Idle` (continuation in auto mode with messages waiting); `failed`, or `interrupted` by the user or for inactivity, runs `Stopped` (records the end, never continues); `interrupted` as superseded or shutdown does nothing. If nothing was printed it starts `Listen` for idle wake. `experimental.idle` runs `Idle` too, so messages that arrived during the turn are admitted into the same execution.
- Turn start: the `prompt` hook sees every prompt the server admits. One without our metadata came from the user (or another client): its execution start runs `Start`, which calls `turn.start` (the session is busy and its hop count starts again). A prompt steered into a running execution runs `Start` at once.
- Re-arm: at setup (the server loads the plugin when a folder is first used after a restart, and again when the file changes) the plugin lists the newest top-level session of its folder and, unless it is busy, runs `Rearm`: `Listen` that may bind the window to that session and waits for its folder's session to register (up to a day: see the next item).
- `session.deleted` and `session.archived` run `Deleted`; `session.moved` out of the folder does too, and a session moved into the folder is re-armed.
- The session title follows the Conveno name (`ctx.session.update`).
- Every hook gets `hostPid` (the server process, which hosts every MCP server it starts) and `directory` on stdin, so it binds without a process walk. Without `hostPid`, a listener that started before its MCP server registered never bound: the CLI remembers the failed host lookup for the life of the hook process.

Facts, from https://opencode.ai/docs/build/plugins/server/ and the v2.4.5 source, checked live on 2.4.5 (Linux, throwaway HOME and XDG dirs, `opencode serve` on 127.0.0.1, the free built-in model, no sign-in):

- Idempotent prompts: `POST /api/session/:id/prompt` and `ctx.session.prompt` take `id` (must start with `msg_`, else 400 / `SchemaError`) and `metadata`. A repeated id in the same session returns the stored item, even with other text or delivery, and the `prompt` hook and `session.inbox.enqueued` fire once (`packages/core/src/session/inbox.ts`, `reconcile`). After delivery the same id returns the stored message and admits nothing. After a cancel the id can be admitted again. The same id in another session is a 409 (`Session.PromptConflictError` inside a plugin). History is ordered by `seq`, not id, so our ids do not reorder the conversation.
- `session.inbox.delivered` follows `session.execution.started`; `session.inbox.cancelled` comes from `DELETE /api/session/:id/inbox/:inboxID`.
- Permissions and questions: `permission.asked` / `permission.replied` and `form.created` / `form.replied` / `form.cancelled` are ephemeral but in the server event manifest, and they do reach plugins on 2.4.5. The `question` tool asks with a form (`metadata.kind: "question"`). A plugin can answer from outside the TUI: `ctx.permission.reply({ sessionID, requestID, decision })` (`once`, `always`, `reject`) from 2.2.1, and `ctx.session.form.reply({ sessionID, formID, answer })` only from 2.4.5 (earlier plugin contexts have no `session.form`). Answering an answered permission is a 404 (`PermissionNotFoundError`), a settled form a 409 (`FormAlreadySettledError`).
- Errors inside the plugin are tagged objects (`_tag`), not HTTP statuses.
- Loading: global `plugins/` holds direct `.ts` and `.js` files and plugin directories (docs, "Discover"); a standalone file is admitted as a server source (`packages/core/src/plugin/module.ts`, `load`: "Legacy auto-discovery still admits standalone server sources"). Changes reload without a restart. The plugin shows in `GET /api/plugin` with `source.path` set to our file.
- Shape: the default export is `{ id, setup(ctx) }`, the object `Plugin.define` returns (`module.ts`, `Module` schema), so our file imports nothing from `@opencode/plugin`. `setup` may return a cleanup function. V1 plugins (named function exports) are not loaded: "V1 plugin implementations do not run in V2".
- Process: the plugin runs inside the OpenCode server process (checked: `process.pid` in `setup` is the pid of `opencode serve`), which is also the parent of the MCP server it starts, so hooks it spawns find the session by host process.
- Events: `ctx.event.subscribe({ types, signal })`. The ephemeral `session.status` and the deprecated `session.idle` (`packages/schema/src/session-status-event.ts`) are **not** delivered to plugins on 2.4.3: a plugin that subscribed to everything saw `session.execution.started`, `session.text.*`, `session.step.*`, `session.execution.succeeded` and no `session.status` or `session.idle`. The plugin uses the durable `session.execution.started`, `succeeded`, `failed` and `interrupted` (`packages/schema/src/session-event.ts`; `interrupted` has `reason` of `user`, `shutdown`, `superseded` or `inactivity`).
- Sending a prompt: `ctx.session.prompt(...)` is the same call as `POST /api/session/{sessionID}/prompt`. It returns once the prompt is queued and starts the agent when the session is idle (`delivery` defaults to `steer`). The plugin sends `"steer"` to a busy session (it reaches the agent before its next model call) and `"queue"` to an idle one and from the idle hook. `id`, `metadata`, `delivery` and the execution and inbox events are in 2.2.0 already; `experimental.idle` first appears in 2.2.1, which is why 2.2.1 is the minimum.
- Events of every location reach every plugin instance, so the plugin checks `ctx.session.get({ sessionID })` for `parentID` (top-level only) and `location.directory === ctx.location.directory`.

Verified live on OpenCode 2.4.3 (Linux, free built-in model, no sign-in): with the session idle and auto on, a message from another session woke it (the prompt began "[conveno] Auto mode: 1 message arrived ..."); a message sent while a turn ran became the next prompt right after it ended.

Windows and the background service: the service starts a Conveno MCP server for every folder it ever loaded and keeps running after the last window closes. Its MCP server therefore registers only while an OpenCode window (an `opencode` process that is not `serve`, `service`, `mcp`, `acp` or `api`) is open in its folder, checked every 5 s (`openCodeWindowOpen` in core: `/proc/<pid>/cwd` on Linux, `lsof` on macOS). After 3 misses in a row (15 s) it unregisters its own pid, so the session goes offline, and it heartbeats back when a window opens. A tool call always registers. Where the OS does not give a process's folder (Windows), any open window counts for every folder, so old folders stay online while one window is open there; they go offline when the last window closes. `Listen` and `Rearm` wait for their session to come back instead of ending. Unit-tested; not yet run live against a real service.

Several folders on 2.x (issue #25): all terminals share one background server (`opencode` connects to it; `packages/cli/src/services/server-connection.ts`), and it is the host process of every Conveno MCP server it starts, so every Conveno session of 2.x has the same `hostPid`. The plugin therefore sends `ctx.location.directory` as `directory` in the hook's stdin JSON, the adapter's `hook` puts it on `HookContext.cwd`, and `ownSession` passes it to `session.byHost` as `cwd`. The daemon keeps the sessions that share the pid and whose registered `cwd` is the same folder (same comparison as peek) and answers when exactly one is left. The plugin also sends `hostPid`, so the hook skips the process walk.

Still ambiguous: two OpenCode sessions in the same folder. The stdio MCP server is started once per folder, not per session, so they are one Conveno session, and `byHost` gives `null` only if two Conveno sessions exist for that folder and pid. Use separate folders (or worktrees) when you want separate Conveno sessions.

Verified live on OpenCode 2.4.3 (Linux, throwaway HOME and XDG dirs, one `opencode serve`, the free built-in model, no sign-in): sessions in two folders, auto on in both. A message sent to each woke only that folder's session; the other session's context did not contain it. Closing one folder's MCP server (`POST /api/experimental/mcp/conveno/disconnect` for that folder) closed its stdio, the MCP server unregistered, and `conveno status` showed that session offline while the other stayed online; the server process itself stayed alive, so the offline mark came from the stdio close and not from `isAlive(hostPid)`.

| Tier | OpenCode 2.2.1+ |
| --- | --- |
| Next turn | no |
| End of turn | plugin (auto mode) |
| Idle wake | plugin (auto mode) |

Next-turn delivery would need the plugin to add text to the user's message (`ctx.session.hook("prompt", ...)`); it is not done.

Verified live on 2.4.5 (Linux, as above): a pending permission and a question form showed as needs on the daemon, answering them from a `cli` connection (`needs.answer` with `via: "tui"`, as Conveno's screen does) replied in OpenCode and cleared the needs, a reload showed pending requests again, a reply made through OpenCode's API cleared the need, and a message went `held` then `delivered`. Also verified: after a server restart and after a plugin reload, `Rearm` bound the window to the newest session and delivered a waiting message as `msg_conveno_<hash>` with `metadata.conveno.ids`; `session.inbox.delivered` then ran `Delivered`; a prompt sent without our metadata ran `Start` (the session went busy). Not verified: Windows and macOS; `Stopped` after a real failure or user interrupt (unit-tested only).

## ACP worker

`conveno spawn opencode` runs `opencode acp` (https://opencode.ai/docs/cli/acp/, `packages/cli/src/acp/` at v2.4.5) and drives it over stdio, protocol version 1, without a sign-in. See `packages/protocol/PROTOCOL.md`, section 5.8.

Questions: the agent's `question` tool (and an MCP server's elicitation) asks with a form. `opencode acp` sends it to the client as `elicitation/create` with `mode: "form"` and a JSON Schema (`requestedSchema`; choices as `oneOf` of `{ const, title }`, plus a `<key>_custom` text field when a free answer is allowed), but only when the client's `initialize` has `clientCapabilities.elicitation.form` (`packages/cli/src/acp/capabilities.ts`, `elicitation.ts`). The reply is `{ action: "accept", content: { <key>: <value> } }`, or `decline` / `cancel`. Without the capability it cancels the form and tells the agent the question could not be shown, so the agent goes on without an answer. Forms that look like they collect a secret are never sent. Checked live on 2.4.5 with a small client: with the capability the question arrived as `elicitation/create` and the answer reached the agent; without it the agent said it got no answer.
