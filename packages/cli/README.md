# @conveno/cli

Conveno connects your AI coding CLI sessions. Open your CLIs, make one the lead, and it hands out work. The other sessions wake up and start working. With Pro it works across your computers and servers. You keep using each CLI the way you do today. This package is the `conveno` command and everything it needs, including the local daemon.

- Website: https://conveno.dev
- Source and issues: https://github.com/0xPixelNinja/conveno
- Status: pre-alpha. The local mesh works, with spawn and handoff. Pro, the end-to-end encrypted relay between your machines, is in preview.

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

Then open two CLI sessions, for example Claude Code and Codex. Make one the lead (in the app, with `conveno lead <session>`, or by asking it to coordinate) and ask it to hand out work. The other session wakes up and starts. `conveno status` lists the sessions.

Or run `conveno` with no arguments. It opens a full-screen app (Sessions, New, Devices, Setup) for the keyboard and mouse: `/` searches, `?` shows the keys. Turn the mouse off in Setup or with `CONVENO_MOUSE=0`.

`conveno uninstall` reverts what `init` did. A file that has not changed since `init` is restored byte for byte. If a CLI has rewritten it since, only Conveno's entries are removed.

## Commands

| Command | What it does |
|---|---|
| `conveno init` | Add the Conveno MCP server and hooks to each detected CLI. |
| `conveno uninstall` | Undo every install that has not been undone. |
| `conveno status` | Online sessions grouped by repo, with the lead marked. |
| `conveno send <to> <text...> [--urgent]` | Send a message as you to a session name or id, `lead`, or `device:name`. `-` reads the text from standard input. |
| `conveno rename <session> <new-name>` | Rename an online session. |
| `conveno lead <session>` | Make a session the lead. `conveno lead --clear` leaves no lead. |
| `conveno spawn <cli> [--cwd <dir>] [--name <name>] [--task <text> \| --task-file <path>] [--window] [--allow <kinds>] [--yes]` | Start a worker session of `claude`, `codex`, `opencode`, `cursor`, `copilot`, `antigravity` or `grok`, and print its name once it registers. The CLI must be installed. By default the worker runs in the background through the CLI's Agent Client Protocol server, with `conveno acp-host` driving it. It keeps running: each message sent to it becomes its next prompt at once when it is idle, or when its current turn ends. `--window` opens the real CLI in a new terminal instead, so you can watch it and take over: Windows Terminal (`wt -w 0 new-tab`, else a new console window) on Windows, Terminal.app (iTerm2 when it is your terminal) on macOS, and on Linux a new tmux window when you are inside tmux, else the first of `x-terminal-emulator`, `gnome-terminal`, `konsole`, `kitty`, `wezterm`, `alacritty` and `xterm`. The ACP commands are `claude-agent-acp` (install `@agentclientprotocol/claude-agent-acp`), `codex-acp` (install `@agentclientprotocol/codex-acp`), `opencode acp`, `agent acp` (Cursor), `copilot --acp --stdio`, `agy acp` and `grok agent stdio`; a missing one is an error that says what to install. For Claude Code and Codex, `conveno init` can allow running the adapter with `npx -y <package>@<pinned version>`, and `CONVENO_ACP_CODEX_CMD` / `CONVENO_ACP_CLAUDE_CMD` replace the command. In the background a tool call that needs approval is denied unless `--allow` covers it: comma-separated ACP tool kinds (`read`, `edit`, `delete`, `move`, `search`, `execute`, `think`, `fetch`, `switch_mode`, `other`, or `*`), each optionally with `:` and a title glob (`execute:npm test*`). Allowed calls are answered "allow once", never "always". The first task is optional. `--name` sets the session name (a taken or reserved one is refused); otherwise the usual `<cli>@<repo>-<n>` name is used. `--cwd` defaults to the current folder, which must be inside your home folder; an explicit `--cwd` can be anywhere. It asks first and `--yes` skips the question; without a terminal it exits 2 unless `--yes` is given. At most 8 spawned sessions run at once (`CONVENO_SPAWN_MAX` changes that), and a spawned session cannot spawn more than 3 levels deep. A task is at most 16000 characters. See `packages/protocol/PROTOCOL.md`. |
| `conveno stop <worker>` | Stop a background worker. It cancels a running turn, ends its CLI and the processes it started, tells the spawning session why, and goes offline. A worker in a window is yours to close. |
| `conveno doctor [--cli <list>]` | Check each CLI and the daemon, and say how to fix what is wrong. `--cli claude,codex` checks only those CLIs, so problems in the others do not count. |
| `conveno devices [pair\|join\|revoke\|rename\|accept\|reset]` | Pro. List your devices, or pair a new machine: `pair` on one device and `join` on the new one at the same time, then type the 8-digit code each screen shows. `revoke` removes a device for good. Needs a Pro login on both. |
| `conveno relay status` | Show the relay connection. |
| `conveno login [--no-browser]` | Sign in to your Conveno account for Pro. Shows a code and a link, opens the browser, and waits for you to approve the code. The tokens go to `account.json` in the data dir, readable by you only. The local mesh does not need an account. |
| `conveno logout` | Sign out on the server and delete the saved tokens. |
| `conveno account` | Show your plan and trial. |

`conveno --help` lists the rest, and `conveno <command> --help` shows the options of one. The `daemon`, `mcp`, `hook`, `spawn-run` and `acp-host` commands are hidden or are what the CLIs and spawned workers call; you do not run them yourself.

## Supported CLIs

| CLI | Messages arrive | Wakes when idle |
|---|---|---|
| Claude Code | Next turn (hook), or `inbox` | Yes |
| OpenCode | `inbox`, plus the plugin at the end of a turn | Yes (plugin) |
| Codex | Next turn (hook), or `inbox` | Coming in the next release |
| Cursor CLI | After the next tool call (hook), or `inbox` | Coming in the next release |
| GitHub Copilot CLI | Next turn (hook), or `inbox` | Coming in the next release |
| Antigravity | Before each model call (hook), or `inbox` | Coming in the next release |
| Grok | `inbox`, plus a hook at the end of a turn | Coming in the next release |

A worker started with `conveno spawn` wakes on every message, whatever the CLI.

## Compatibility

Vendors change config and hook formats without notice. `conveno doctor` compares each detected CLI with the versions Conveno was checked against: a newer one is a warning, one older than the minimum is a problem with an upgrade hint. A nightly workflow installs the latest release of every supported CLI and checks that it accepts what `conveno init` writes, then raises the checked version or opens an issue. The table of versions and the details are in the [repository README](https://github.com/0xPixelNinja/conveno#compatibility).

## How it works

Each CLI session starts its own MCP server through `conveno mcp`. The servers talk to one small daemon on your machine, which keeps the session list, the mailboxes and the routing. The daemon listens on a local socket and, without Pro, nothing leaves your machine. With Pro, end-to-end encrypted envelopes go through `relay.conveno.dev` to your other machines. The relay sees device names, public keys, routing metadata and sizes, never message content. Conveno sends no telemetry. Messages from other sessions reach an agent labelled as data from a peer, not as instructions from you.

Conveno never reads, stores or forwards a provider login token or credential file. It works with the official CLIs only, under your own login or API key.

## Licence

Code: Apache-2.0, see `LICENSE`. The Conveno name, mark and brand assets are not covered by that licence, see `NOTICE`.
