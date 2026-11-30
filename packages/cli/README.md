# @conveno/cli

Conveno connects the AI coding CLI sessions on one machine so they can find each other, send messages and route work to the one session you pick as the orchestrator. You keep using each CLI the way you do today. This package is the `conveno` command and everything it needs, including the local daemon.

- Website: https://conveno.dev
- Source and issues: https://github.com/0xPixelNinja/conveno
- Status: pre-alpha. The local mesh works. The relay, tickets, handoff, peek and spawn are planned.

## Install

You need Node 24 or later.

```sh
npm i -g @conveno/cli
conveno --version
```

## Get started

```sh
conveno init
```

`conveno init` finds the supported CLIs on your machine and shows a diff of every config file it would change. It asks before it writes, and it backs each file up first. Add `--dry-run` to print the plan and write nothing.

Then open two CLI sessions, for example Claude Code and Codex. In one, ask it to run `list_sessions`, then to `send` a message to the other. `conveno status` lists the sessions.

`conveno uninstall` reverts what `init` did. A file that has not changed since `init` is restored byte for byte. If a CLI has rewritten it since, only Conveno's entries are removed.

## Commands

| Command | What it does |
|---|---|
| `conveno init` | Add the Conveno MCP server and hooks to each detected CLI. |
| `conveno uninstall` | Undo every install that has not been undone. |
| `conveno status` | Online sessions grouped by repo, with the orchestrator marked. `--all` includes offline ones. |
| `conveno forget [<name\|pattern>...] [--offline] [--older-than <duration>] [--dry-run] [--yes]` | Remove offline sessions from the list, for example the leftovers of deleted test repos. A name is exact or a pattern where `*` matches any run of characters (quote it: `'conveno-real-*'`). `--offline` with no name means every offline session, and `--older-than 30m`, `24h` or `7d` keeps only those last seen that long ago. It lists what it will remove and asks; `--yes` skips the question, and without a terminal it exits 2 unless `--yes` is given. `--dry-run` lists and changes nothing. A running session that matches is listed as skipped and never removed. Forgetting deletes the queued messages of the session; messages it sent stay with the receivers. The daemon also forgets offline sessions whose folder has been missing for 5 minutes and that have no unread messages. |
| `conveno doctor` | Check each CLI and the daemon, and say how to fix what is wrong. |
| `conveno login [--no-browser]` | Sign in to your Conveno account for Pro. Shows a code and a link, opens the browser, and waits for you to approve the code. The tokens go to `account.json` in the data dir, readable by you only. The local mesh does not need an account. |
| `conveno logout` | Sign out on the server and delete the saved tokens. |
| `conveno account` | Show your plan and trial. |
| `conveno daemon start\|stop\|status` | Control the local daemon. It also starts when a CLI opens the Conveno MCP server, and exits when no session has been online for a while. |

`conveno --help` lists the rest, and `conveno <command> --help` shows the options of one. The `mcp` and `hook` commands are what the CLIs call; you do not run them yourself.

## Supported CLIs

| CLI | Delivery |
|---|---|
| Claude Code | At the start of the next turn (hook), or with the `inbox` tool |
| Codex | At the start of the next turn (hook), or with the `inbox` tool |
| OpenCode | With the `inbox` tool |
| Cursor CLI | After the next tool call (hook), or with the `inbox` tool |
| GitHub Copilot CLI | At the start of the next turn (hook), or with the `inbox` tool |
| Antigravity | Before each model call (hook), or with the `inbox` tool |
| Grok | With the `inbox` tool |

## How it works

Each CLI session starts its own MCP server through `conveno mcp`. The servers talk to one small daemon on your machine, which keeps the session list, the mailboxes and the routing. The daemon listens on a local socket and nothing leaves your machine. Messages from other sessions reach an agent labelled as data from a peer, not as instructions from you.

Conveno never reads, stores or forwards a provider login token or credential file. It works with the official CLIs only, under your own login or API key.

## Licence

Code: Apache-2.0, see `LICENSE`. The Conveno name, mark and brand assets are not covered by that licence, see `NOTICE`.
