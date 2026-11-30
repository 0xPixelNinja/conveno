# Changelog

## Unreleased

- New `conveno login`, `conveno logout` and `conveno account`. `login` runs the OAuth device flow (RFC 8628): it prints a code and a link, opens your browser, waits for you to approve, and saves the tokens in `account.json` in the data dir, readable by you only. `account` shows your plan and trial. An account is only for Conveno Pro; the local mesh works without one, and nothing in 0.1.x sends anything unless you run `conveno login`.
- `@conveno/core` gains `account.ts`: the token file (`readAccountTokens`, `writeAccountTokens`), the access-token refresh (`currentAccessToken`) and the device-flow calls. The relay's client reads its token through `currentAccessToken`. The token contract is in `packages/protocol/PROTOCOL.md` section 9.
- `packages/account-web` is now the account server for Conveno Pro, a Cloudflare Worker for api.conveno.dev: Better Auth with GitHub sign-in, passkeys, the device grant and short-lived JWTs; Stripe billing with a 14-day trial that needs no card; the Stripe webhook; and a small account page. It is private, is not part of the npm package and is not deployed by this change. `packages/account-web/README.md` says what the owner sets up. `SECURITY.md` lists what the account server stores.

## 0.1.1 (2026-11-30)

Fixes from the first run of 0.1.0 against the real Claude Code, OpenCode and Codex on Windows, and a command to remove stale sessions. It went out first as release candidates `0.1.1-rc.1` to `0.1.1-rc.3` on the npm dist-tag `next`.

- New `conveno forget` removes offline sessions from the list. Give it names or `*` patterns (`conveno forget 'conveno-real-*'`), or `--offline` for every offline session, optionally with `--older-than 30m`, `24h` or `7d`. It shows what it will remove and asks, `--yes` skips the question, and without a terminal it exits 2 unless `--yes` is given. `--dry-run` changes nothing. A running session is never removed and is listed as skipped. Removing a session deletes the messages queued for it; messages it sent stay with the receivers. Before, the only way to clear stale sessions was to edit `conveno.db` by hand. It is the daemon method `session.forget` (see `packages/protocol/PROTOCOL.md`); there is no MCP tool for it, because one agent should not remove other sessions.
- The daemon now also forgets an offline session whose working directory or repository root has been missing for 5 minutes, such as one in a deleted temporary repo. A session with unread messages, or whose host process still runs, is kept. The rules are in `packages/daemon/README.md`.
- `conveno doctor` no longer says a CLI is "missing the MCP server" when the entry exists but is out of date. After upgrading from 0.1.0, Codex has the server entry and lacks only the new `default_tools_approval_mode` line. Doctor now shows `needs update` for that part and says to run `conveno init`, which changes only the lines that differ. `not configured` is kept for a part that is not set up at all. Adapters now report which part (`mcp` or `hooks`) and whether it is an `add` or an `update`, so doctor no longer reads the description text.
- When a command or an MCP server starts the daemon, the daemon's stdout and stderr now go to `<data dir>/logs/daemon-start.log`. If it exits before it listens, the start fails at once and the error shows that output, instead of waiting out the timeout with nothing to inspect. The wait for a slow first start is now 10 seconds instead of 3, since a first start on Windows with antivirus scanning the new files can take longer than 3 seconds.
- The real-CLI check forgets its own `conveno-real-*` sessions before it stops the daemon, and the cleanup of an interrupted run does the same for the run it finds.
- Conveno is now one npm package, `@conveno/cli`. The protocol, core, client, daemon, MCP server, brand and adapter code is bundled into it, and the daemon is `dist/daemon.js` inside it. Install and upgrade as before with `npm i -g @conveno/cli`. The nine other `@conveno/*` packages published with 0.1.0 (`protocol`, `core`, `client`, `daemon`, `mcp`, `brand`, `adapter-claude`, `adapter-codex`, `adapter-opencode`) are no longer published and will be deprecated; they were never meant to be installed on their own.
- The release workflow publishes with npm trusted publishing and provenance, with no stored npm token.
- Unexpected errors in the daemon are now written to `<data dir>/logs/daemon.log` (readable by you only, rotated at 1 MiB), and the error message names that file. Before, it pointed at a log that did not exist.
- The security policy now names its contacts and supported versions, and says the daemon's auth token is created once and kept until deleted, not renewed at each boot.
- Releases now publish a prerelease version such as `0.1.1-rc.1` to `next` and only a plain version to `latest`. The release workflow derives the tag from the version and fails if it disagrees with the git tag.
- Fixed `conveno init` failing with "internal error" in a colour terminal, right after you confirm. The prompt arrow and the separator, arrow and rule glyphs had no colour in the brand tokens, so painting them threw. They are now quiet grey, as the terminal spec says. `conveno status` hit the same bug when it printed its separator. The `--yes` path and piped output never painted them, which is why only an interactive terminal failed.
- An unexpected error now shows its message instead of "internal error", and writes the full stack to `<data dir>/logs/<timestamp>-error.log` (readable by you only), and prints that path.
- `conveno status` crashed in a colour terminal when the daemon was running, for the same missing-colour reason as `init`. Fixed by the same change. A new test runs every command with colour on, at 16, 256 and true colour, with the terminal width missing or zero (Conveno does not read the width).
- Agents now use the Conveno tools when you ask about other sessions. The MCP server sends instructions in its initialize result, and the `whoami` and `list_sessions` descriptions say when to call them. Before, Codex answered "can you see my OpenCode session?" from general knowledge without calling `list_sessions`. Whether the instructions reach the model depends on the CLI.
- `conveno status` lists only online sessions. A footer says how many offline ones are hidden, and `conveno status --all` shows them. The `list_sessions` tool already left offline sessions out unless asked.
- The daemon deletes old offline sessions sooner: after 24 hours (was 7 days), or 5 minutes once a newer live session has the same name, CLI and repo. A session with unread messages still keeps them for 7 days, so mail sent to a closed session is not lost. The rules are in `packages/daemon/README.md`.
- Codex can now call Conveno's tools in `codex exec`. `conveno init` sets `default_tools_approval_mode = "approve"` on the `conveno` server in `~/.codex/config.toml`, for that server only. Before, Codex asked for approval it had no way to get and blocked every call. `conveno uninstall` removes it with the rest of the entry.
- `conveno doctor`, `status`, `daemon start`, `daemon status` and `mcp` now give a fix that matches the cause. When the socket path is too long, they say to set `XDG_RUNTIME_DIR` to a shorter directory instead of telling you to run `conveno daemon start`.
- Only `daemon start` and the MCP server start the daemon. A test now checks that `status`, `doctor`, `daemon status`, `daemon stop`, `hook`, `init` and `uninstall` do not.
- The real-CLI check cleans up after a run that was killed. It leaves a marker file before `init`, removes it after `uninstall`, and offers to run `daemon stop` and `uninstall --yes` if it finds one at the start.

## 0.1.0

First release.

- A local daemon, started on demand, that lets AI coding sessions on one machine find each other and exchange messages.
- An MCP server with eight tools: `whoami`, `list_sessions`, `send`, `inbox`, and more.
- Setup for Claude Code, Codex and OpenCode through `conveno init`, which shows each change first, backs up every file it edits and can be undone with `conveno uninstall`.
- `conveno status` and `conveno doctor` to see sessions and check the install.
- Claude Code and Codex get messages at the next prompt through hooks. OpenCode reads them through the `inbox` tool.
