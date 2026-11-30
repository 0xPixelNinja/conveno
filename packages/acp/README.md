# @conveno/acp

Private. Bundled into `@conveno/cli`, not published on its own.

Drives a coding CLI's Agent Client Protocol (ACP) server as a Conveno worker session. `conveno spawn <cli> --acp` starts `conveno acp-host <launch file>`, which runs `runAcpHostFromFile` from this package: one host process per worker. The protocol is specified in `packages/protocol/PROTOCOL.md`, section 6.8.

- `host.ts`: the host. It starts the ACP server, sends `initialize` and `session/new` (with Conveno's MCP server in `mcpServers`), registers the session with the daemon (`acp: true`), sends the first task, and then prompts the agent with whatever `turn.end` and `turn.wake` hand over. It answers `session/request_permission`, sends `session/cancel` when stopped, and reports exits to the spawning session.
- `permission.ts`: the permission policy. `AllowListPolicy` denies by default and allows what the spawn's `--allow` patterns cover, always with `allow_once`. `PermissionPolicy` is the place for a policy that asks a person.
- `turns.ts`: the recent turns, built from `session/update`, kept as a ring buffer and in `<data dir>/acp/<name>.turns.jsonl` for `conveno attach` and peek. Every entry is redacted with `@conveno/redact` first.
- `process.ts`: starting the ACP server with piped stdio, and ending its process tree (POSIX process group, Windows `taskkill /T`).

## The adapters for Codex and Claude Code

Codex and Claude Code have no ACP server of their own. `conveno spawn <cli> --acp` runs the third-party adapters `@agentclientprotocol/codex-acp` and `@agentclientprotocol/claude-agent-acp` instead, in this order: the command in `CONVENO_ACP_<CLI>_CMD`, the adapter on PATH, then `npx -y <package>@<pinned version>` if the user allowed that in `conveno init` (`acpAdapterNpx` in `<data dir>/settings.json`). The pins are in `packages/core/src/compat.json` and the nightly compat job opens a pull request when a release at least a week old is newer. They are fetched from npm at that pinned version, never bundled, and are licensed Apache-2.0. The Claude adapter depends on Anthropic's Claude Agent SDK, which is used under Anthropic's terms. Both use the CLI's own sign-in; Conveno never reads or handles it.

## Why a process per worker

The daemon routes messages and keeps the session list; it has no third-party protocol stack and no child processes. A host per worker keeps it that way: an agent that hangs, floods its output or crashes takes only its own host down, and stopping a worker ends that host's tree and nothing else.

## The ACP library

`@agentclientprotocol/sdk` 2.12.0, the official TypeScript library of the ACP project (Apache-2.0, https://github.com/agentclientprotocol/typescript-sdk), stable ACP v1 entry point. It depends only on `zod` (a peer, already a Conveno dependency); `@modelcontextprotocol/server` is an optional peer that Conveno does not install. The npm tarball is about 720 KB, 5.3 MB unpacked, most of it the v2 preview and source maps. The CLI loads it only for `acp-host`, `attach` and `stop`, so hooks and the MCP server start as before. The host code adds about 22 KB to the CLI bundle.

## Tests

`src/host.test.ts` drives the host end to end against the real daemon and a fake ACP agent built on the same SDK (`src/fixtures/fake-agent.mjs`, no model calls): the first task, an idle wake, a message queued mid-turn, the auto-mode limit, a denied and an allowed permission request, a crash, and `conveno stop` with `session/cancel`.
