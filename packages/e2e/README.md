# @conveno/e2e

Cross-platform end-to-end tests for Conveno. Private, never published.

Each test file starts the real `convenod` (`packages/cli/dist/daemon.js`, the daemon entry with the real wakers) in a temporary home, data dir and socket (via `HOME`, `XDG_DATA_HOME`, `XDG_RUNTIME_DIR`, `LOCALAPPDATA` and `USERNAME`). Fake CLIs are child processes that spawn the MCP server (`src/fixtures/mcp-entry.mjs`, which calls `runStdio`), so the `hostPids` ancestor chains are real. The MCP SDK `Client` drives each server over stdio. `src/fixtures/fake-cli.mjs` is a fake coding CLI (it answers `--version`, records its arguments and starts the MCP server like a real CLI would) that `spawn.test.ts` puts first on PATH. `spawn.test.ts` checks `conveno spawn --window` in a tmux window and the refusals; the background (ACP) helper is covered by the `@conveno/acp` host tests.

| File | Covers |
|---|---|
| `scenarios.test.ts` | Three sessions: names, list, send by name, framing, urgent order, ack, rename and conflict, set_status, a message to an unknown name |
| `hooks.test.ts` | `claudeAdapter.hook` and `codexAdapter.hook` with real host pids: JSON shape, delivered once, messages stay readable with `inbox` |
| `liveness.test.ts` | Crashes a host and its MCP server; the 15 s sweep removes it from the list, and messages to it are kept for when it comes back |
| `waking.test.ts` | Waking: a peer's message ends a Claude and a Codex turn with `decision: "block"`; the real `conveno hook claude Listen` under `sh -c` wakes an idle helper with exit 2, is replaced by a newer listener, and exits when its host dies (POSIX only) |
| `persistence.test.ts` | Sessions and queued messages survive a daemon restart |
| `hook-shell.test.ts` | The installed hook command under `/bin/sh -c`, where the hook's parent is the shell and not the CLI: it still finds the session further up the process tree (POSIX only) |
| `shutdown.test.ts` | The real ancestor chain a session registers, and `daemon.shutdown`: the daemon replies, exits 0 and leaves no lock or socket behind |
| `marker.test.ts` | The real-CLI script's run marker and stale-run cleanup |
| `antigravity-hooks.test.ts` | Antigravity's hooks, run through `sh -c` with the CLI process above them |
| `helpers.test.ts` | Helpers a window started: sessions an ACP host would register, driven through the daemon's own calls |
| `spawn.test.ts` | `conveno spawn` against the real daemon, with a fake CLI first on PATH |
| `starter-form.test.ts` | A helper's permission request shown as a question box in the starter's window |
| `wake-everywhere.test.ts` | Every supported CLI: an idle session gets a peer's message through the daemon's wake path, and a busy one keeps it for the end of its turn |
| `real-cli-clis.test.ts`, `real-cli-perm.test.ts`, `real-cli-probe.test.ts`, `real-cli-wake.test.ts` | The helpers of the real-CLI script (one-shot runs, permission asks, the probe server, wake commands and hook timing log) |
| `release-tag.test.ts` | Tag parsing and dist-tag choice in `scripts/release-tag.ts`, and `check-release.mjs` |

Run `pnpm build` at the repo root first (the tests use `dist/`), then `pnpm --filter @conveno/e2e test`. The liveness test takes about 16 s.

`real-cli/` has a script for a developer computer that uses the real CLIs: see `real-cli/README.md`.
