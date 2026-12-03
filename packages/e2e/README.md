# @conveno/e2e

Cross-platform end-to-end tests for Conveno. Private, never published.

Each test file starts the real `convenod` (`packages/cli/dist/daemon.js`, the daemon entry with the real wakers) in a temporary home, data dir and socket (via `HOME`, `XDG_DATA_HOME`, `XDG_RUNTIME_DIR`, `LOCALAPPDATA` and `USERNAME`). Fake CLIs are child processes that spawn the MCP server (`src/fixtures/mcp-entry.mjs`, which calls `runStdio`), so the `hostPids` ancestor chains are real. The MCP SDK `Client` drives each server over stdio. `src/fixtures/fake-cli.mjs` is a fake coding CLI (it answers `--version`, records its arguments and starts the MCP server like a real CLI would) that `spawn.test.ts` puts first on PATH. `spawn.test.ts` checks `conveno spawn --window` in a tmux window and the refusals; the background (ACP) worker is covered by the `@conveno/acp` host tests.

| File | Covers |
|---|---|
| `scenarios.test.ts` | Three sessions: names, list, send by name and `orchestrator` (the lead), framing, urgent order, ack, rename and conflict, set_status, orchestrate handover, no-holder error |
| `hooks.test.ts` | `claudeAdapter.hook` and `codexAdapter.hook` with real host pids: JSON shape, delivered once, messages stay readable with `inbox` |
| `liveness.test.ts` | Crashes a host and its MCP server; the 15 s sweep removes it from the list, vacates the lead, and sends fail |
| `waking.test.ts` | Waking: the lead's task and a peer's message end a Claude and a Codex turn with `decision: "block"`; the real `conveno hook claude Listen` under `sh -c` wakes an idle worker with exit 2, is replaced by a newer listener, and exits when its host dies (POSIX only) |
| `persistence.test.ts` | Sessions, the lead and queued messages survive a daemon restart |
| `hook-shell.test.ts` | The installed hook command under `/bin/sh -c`, where the hook's parent is the shell and not the CLI: it still finds the session further up the process tree (POSIX only) |
| `shutdown.test.ts` | The real ancestor chain a session registers, and `daemon.shutdown`: the daemon replies, exits 0 and leaves no lock or socket behind |
| `marker.test.ts` | The real-CLI script's run marker and stale-run cleanup |
| `release-tag.test.ts` | Tag parsing and dist-tag choice in `scripts/release-tag.ts`, and `check-release.mjs` |

Run `pnpm build` at the repo root first (the tests use `dist/`), then `pnpm --filter @conveno/e2e test`. The liveness test takes about 16 s.

`real-cli/` has a script for a developer machine that uses the real CLIs: see `real-cli/README.md`.
