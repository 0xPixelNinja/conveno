# @conveno/cli

Conveno is a connector. It lets the AI coding CLI sessions you already use find each other, send messages and route work to the one session you pick as the lead (the code and older docs call it the orchestrator). You keep using each CLI the way you do today. This package is the `conveno` command and everything it needs, including the local daemon.

- Website: https://conveno.dev
- Source and issues: https://github.com/0xPixelNinja/conveno
- Status: pre-alpha. The local mesh works, with spawn, peek, questions and handoff. Pro, the end-to-end encrypted relay between your machines, is in preview.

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

Then run `conveno` with no arguments. It opens a full-screen app (Sessions, You, New, Devices, Setup) for the keyboard and mouse: `/` searches, `?` shows the keys. Sessions can message you or ask you questions there. It raises a desktop notification when something needs you; turn that off in Setup or with `CONVENO_NOTIFY=0`, and the mouse with `CONVENO_MOUSE=0`.

`conveno uninstall` reverts what `init` did. A file that has not changed since `init` is restored byte for byte. If a CLI has rewritten it since, only Conveno's entries are removed.

## Commands

| Command | What it does |
|---|---|
| `conveno init [--with-permission-relay]` | Add the Conveno MCP server and hooks to each detected CLI. `--with-permission-relay` also adds the hook for the experimental permission relay. |
| `conveno uninstall` | Undo every install that has not been undone. |
| `conveno status` | Online sessions grouped by repo, with the lead marked. `--all` includes offline ones. |
| `conveno questions [--open]` | Questions workers asked the lead (`conveno tickets` still works): id, state, who asked whom, when, and the first line. `--open` shows only those still waiting. `conveno status` ends with the open count when it is not zero. |
| `conveno send <to> <text...> [--urgent]` | Send a message as you to a session name or id, `lead`, or `device:name`. `-` reads the text from standard input. |
| `conveno rename <session> <new-name>` | Rename an online session. |
| `conveno lead <session>` | Make a session the lead. |
| `conveno answer <ticket> <text>` | Answer a ticket as yourself, no agent needed. The ticket is a full id or the start or end of one (6 characters or more). The worker gets the text as an `Answer (ticket ...)` message. For a permission request answer `allow` or `deny`. |
| `conveno permissions [relay on\|off [session]]` | **Experimental, off by default.** `relay on <session>` lets the lead allow or deny that worker's tool permission prompts (Claude Code and Codex); `relay off [session]` ends it (without a name, for every session); no arguments lists the sessions with it on. It only works for a session started with `conveno spawn` or `spawn_session`, so a session you drive yourself is refused. The command prints a warning when it turns the relay on. The first `relay on` shows a diff and adds the CLI's `PermissionRequest` hook (Claude Code, Codex) with init's backup and manifest, so `conveno uninstall` removes it; `conveno init --with-permission-relay` adds it up front. The hook does nothing until the relay is on for a session. A call outside the worker's repo, network use, credential files, elevated rights and anything Conveno cannot read with certainty always stays with the CLI's own prompt, and so does any call the lead does not answer within about 80 seconds. SECURITY.md has the threat model. |
| `conveno forget [<name\|pattern>...] [--offline] [--older-than <duration>] [--dry-run] [--yes]` | Remove offline sessions from the list, for example the leftovers of deleted test repos. A name is exact or a pattern where `*` matches any run of characters (quote it: `'conveno-real-*'`). `--offline` with no name means every offline session, and `--older-than 30m`, `24h` or `7d` keeps only those last seen that long ago. It lists what it will remove and asks; `--yes` skips the question, and without a terminal it exits 2 unless `--yes` is given. `--dry-run` lists and changes nothing. A running session that matches is listed as skipped and never removed. Forgetting deletes the queued messages of the session; messages it sent stay with the receivers. The daemon also forgets offline sessions whose folder has been missing for 5 minutes and that have no unread messages. |
| `conveno spawn <cli> [--cwd <dir>] [--name <name>] [--task <text> \| --task-file <path>] [--headless] [--yes]` | Start a worker session of `claude`, `codex`, `opencode`, `cursor`, `copilot`, `antigravity` or `grok`, and print its name once it registers. The CLI must be installed. `--mode window\|background\|once` picks how it runs (window is the default; background is `--acp`; once is `--headless --one-shot`) and wins over those flags. By default the real CLI opens in a new terminal so you can watch it and take over: Windows Terminal (`wt -w 0 new-tab`, else a new console window) on Windows, Terminal.app (iTerm2 when it is your terminal) on macOS, and on Linux a new tmux window when you are inside tmux, else the first of `x-terminal-emulator`, `gnome-terminal`, `konsole`, `kitty`, `wezterm`, `alacritty` and `xterm`. With none of those it exits 1 and suggests `--headless`. `--headless` runs the CLI's documented one-shot mode (`claude -p`, `codex exec`, `opencode run`, `agy -p` and so on) detached, with its output in `<data dir>/logs/spawn/<name>.log` (readable by you only); it needs a task, runs it and exits, and the session still registers and shows in `conveno status`. The first task is the CLI's initial prompt argument; for a CLI with none (Antigravity) it is sent as a Conveno message once the session registers, which needs the command to run inside an agent session. `--name` sets the session name (a taken or reserved one is refused); otherwise the usual `<cli>@<repo>-<n>` name is used. `--cwd` defaults to the current folder, which must be inside your home folder; an explicit `--cwd` can be anywhere. It asks first and `--yes` skips the question; without a terminal it exits 2 unless `--yes` is given. At most 8 spawned sessions run at once (`CONVENO_SPAWN_MAX` changes that), and a spawned session cannot spawn more than 3 levels deep. Run from inside an agent session (its shell tool, say), the new session's `spawnedBy` is that session. A task is at most 16000 characters; `--task-file` reads one from a file. |
| `conveno spawn <cli> --acp [--allow <kinds>] [--task <text>]` | Run the worker through the CLI's Agent Client Protocol server, in the background, with `conveno acp-host` driving it. The ACP commands: `claude-agent-acp` (install `@agentclientprotocol/claude-agent-acp`), `codex-acp` (install `@agentclientprotocol/codex-acp`), `opencode acp`, `agent acp` (Cursor), `copilot --acp --stdio`, `agy acp` and `grok agent stdio`; a missing one is an error that says what to install. For Claude Code and Codex, `conveno init` can allow running the adapter with `npx -y <package>@<pinned version>`, and `CONVENO_ACP_CODEX_CMD` / `CONVENO_ACP_CLAUDE_CMD` replace the command. The task is the first prompt and is optional. The worker keeps running: each message sent to it becomes its next prompt at once when it is idle, or when its current turn ends, under the auto-mode limit. A tool call that needs approval is denied unless `--allow` covers it: comma-separated ACP tool kinds (`read`, `edit`, `delete`, `move`, `search`, `execute`, `think`, `fetch`, `switch_mode`, `other`, or `*`), each optionally with `:` and a title glob (`execute:npm test*`). Allowed calls are answered "allow once", never "always". Denials are reported to the spawning session after the turn. `--headless` picks ACP when the CLI's ACP server is installed; `--one-shot` keeps the one-shot mode. The host's log is `<data dir>/logs/spawn/<name>.log`. See `packages/protocol/PROTOCOL.md`, section 6.8. |
| `conveno attach <worker> [--lines <n>] [--no-follow]` | Print an ACP worker's recent prompts, answers, tool calls and permission answers, and follow new ones until it stops or you press Ctrl+C. Read-only. |
| `conveno stop <worker>` | Stop a background worker. An ACP worker sends `session/cancel` for a running turn, ends its CLI and the processes it started, tells the spawning session why, and goes offline. A one-shot `--headless` run is ended. A worker in a terminal is yours to close. |
| `conveno auto [on\|off\|resume] [<session>]`, `conveno auto limit <n\|default> [<session>]` | Auto mode for a session: waiting messages become its next prompt when its turn ends, and an idle Claude Code or OpenCode session is woken. Without a name it changes the session it is typed in; without arguments it lists the sessions. `resume` lifts a pause by the limit: 20 automatic turns per rolling hour, and a chain of sessions answering each other stops after 20 automatic turns with no person in between (`limit` changes both for one session). The lead may resume a session once per hour; the owner any time. See `packages/protocol/PROTOCOL.md`, section 6.7. |
| `conveno peek <session> [-n 10] [--raw-json]` | Read the last turns (prompts, replies, tool calls) of another session on this machine, with secrets redacted on a best-effort basis. `-n` is 1 to 50. Works for Claude Code, Codex, OpenCode, Copilot and Grok, and for any worker started with `--acp`; Cursor and Antigravity sessions otherwise answer that peek is not supported yet. `--raw-json` prints the daemon's answer. |
| `conveno peek on\|off [session]` | Allow or stop other sessions reading yours. With no session it covers every session online now. The daemon log records each peek (who, whom, how many turns), never the text. |
| `conveno doctor [--cli <list>] [--verbose]` | Check each CLI and the daemon, and say which delivery works for each: next turn, end of turn, idle wake, or inbox only. `--cli claude,codex` checks only those CLIs, so problems in the others do not count. `--verbose` also lists each piece Conveno added to each CLI (MCP server, each hook, plugin file) as ok, missing or old. |
| `conveno devices [pair\|join\|revoke\|rename\|accept\|reset]` | Pro. List your devices, or pair a new machine: `pair` on one device and `join` on the new one at the same time, then type the 8-digit code each screen shows. `revoke` removes a device for good. Needs a Pro login on both. |
| `conveno relay status` | Show the relay connection. |
| `conveno login [--no-browser]` | Sign in to your Conveno account for Pro. Shows a code and a link, opens the browser, and waits for you to approve the code. The tokens go to `account.json` in the data dir, readable by you only. The local mesh does not need an account. |
| `conveno logout` | Sign out on the server and delete the saved tokens. |
| `conveno account` | Show your plan and trial. |
| `conveno daemon start\|stop\|status` | Control the local daemon. It also starts when a CLI opens the Conveno MCP server, and exits when no session has been online for a while. |

`conveno --help` lists the rest, and `conveno <command> --help` shows the options of one. The `mcp`, `hook`, `spawn-run` and `acp-host` commands are what the CLIs, spawned terminals and `conveno spawn --acp` call; you do not run them yourself.

## Supported CLIs

| CLI | Delivery |
|---|---|
| Claude Code | At the start of the next turn (hook), or with the `inbox` tool |
| Codex | At the start of the next turn (hook), or with the `inbox` tool |
| OpenCode | With the `inbox` tool |
| Cursor CLI | After the next tool call (hook), or with the `inbox` tool |
| GitHub Copilot CLI | At the start of the next turn (hook), or with the `inbox` tool |
| Antigravity | Before each model call (hook); in auto mode also at the end of a turn; or with the `inbox` tool |
| Grok | With the `inbox` tool; in auto mode also at the end of a turn (hook) |

## Compatibility

Vendors change config and hook formats without notice. `conveno doctor` compares each detected CLI with the versions Conveno was checked against: a newer one is a warning, one older than the minimum is a problem with an upgrade hint. A nightly workflow installs the latest release of every supported CLI and checks that it accepts what `conveno init` writes, then raises the checked version or opens an issue. The table of versions and the details are in the [repository README](https://github.com/0xPixelNinja/conveno#compatibility).

## How it works

Each CLI session starts its own MCP server through `conveno mcp`. The servers talk to one small daemon on your machine, which keeps the session list, the mailboxes and the routing. The daemon listens on a local socket and, without Pro, nothing leaves your machine. With Pro, end-to-end encrypted envelopes go through `relay.conveno.dev` to your other machines. The relay sees device names, public keys, routing metadata and sizes, never message content. Conveno sends no telemetry. Messages from other sessions reach an agent labelled as data from a peer, not as instructions from you.

Conveno never reads, stores or forwards a provider login token or credential file. It works with the official CLIs only, under your own login or API key.

## Licence

Code: Apache-2.0, see `LICENSE`. The Conveno name, mark and brand assets are not covered by that licence, see `NOTICE`.
