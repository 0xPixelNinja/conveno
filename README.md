<picture>
  <source media="(prefers-color-scheme: dark)" srcset="brand/assets/readme-hero-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="brand/assets/readme-hero-light.svg">
  <img alt="Conveno: Every AI coding session, in one meeting." src="brand/assets/readme-banner-light.svg" width="100%">
</picture>

[![CI](https://github.com/0xPixelNinja/conveno/actions/workflows/ci.yml/badge.svg)](https://github.com/0xPixelNinja/conveno/actions/workflows/ci.yml)
[![License: Apache-2.0](https://img.shields.io/badge/license-Apache--2.0-2346D9)](./LICENSE)
[![Node >=24](https://img.shields.io/badge/node-%3E%3D24-2346D9)](./.nvmrc)
![Status: pre-alpha](https://img.shields.io/badge/status-pre--alpha-9A5700)

Conveno connects your AI coding CLI sessions. Open your CLIs, make one the lead, and it hands out work. The other sessions wake up and start working. You keep using each CLI the way you do today. With Conveno Pro, it works across your computers and servers.

[conveno.dev](https://conveno.dev) · [npm](https://www.npmjs.com/package/@conveno/cli) · [GitHub](https://github.com/0xPixelNinja/conveno) · [Issues](https://github.com/0xPixelNinja/conveno/issues)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="brand/assets/readme-terminal-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="brand/assets/readme-terminal-light.svg">
  <img alt="Output of conveno status: four sessions in two repos, one marked as the lead (shown as orchestrator in the image), relay off (local only)." src="brand/assets/readme-terminal-light.svg" width="100%">
</picture>

## What it does

<table>
<tr>
<td width="33%" valign="top">
<picture><source media="(prefers-color-scheme: dark)" srcset="brand/icons/svg-ink/dark/session.svg"><source media="(prefers-color-scheme: light)" srcset="brand/icons/svg-ink/light/session.svg"><img alt="" src="brand/icons/svg-ink/light/session.svg" width="20" height="20" align="top"></picture>&nbsp;<b>Sessions</b><br>
Every open session with its CLI, repo and status.
</td>
<td width="33%" valign="top">
<picture><source media="(prefers-color-scheme: dark)" srcset="brand/icons/svg-ink/dark/orchestrator.svg"><source media="(prefers-color-scheme: light)" srcset="brand/icons/svg-ink/light/orchestrator.svg"><img alt="" src="brand/icons/svg-ink/light/orchestrator.svg" width="20" height="20" align="top"></picture>&nbsp;<b>Lead</b><br>
Pick one session as the lead. Move it whenever you like.
</td>
<td width="33%" valign="top">
<picture><source media="(prefers-color-scheme: dark)" srcset="brand/icons/svg-ink/dark/message-send.svg"><source media="(prefers-color-scheme: light)" srcset="brand/icons/svg-ink/light/message-send.svg"><img alt="" src="brand/icons/svg-ink/light/message-send.svg" width="20" height="20" align="top"></picture>&nbsp;<b>Messages</b><br>
Send to a named session, to the lead, or from you. Waiting messages reach a busy session at its next turn.
</td>
</tr>
</table>

<table>
<tr>
<td width="33%" valign="top">
<picture><source media="(prefers-color-scheme: dark)" srcset="brand/icons/svg-ink/dark/hook.svg"><source media="(prefers-color-scheme: light)" srcset="brand/icons/svg-ink/light/hook.svg"><img alt="" src="brand/icons/svg-ink/light/hook.svg" width="20" height="20" align="top"></picture>&nbsp;<b>Waking</b><br>
Idle sessions of every supported CLI except Cursor wake and start working. Cursor picks up work at the end of its turn. Each CLI is woken its own way, set up by `conveno init`; the table below lists them. With Pro the same holds across your computers: a message to `<device>:<session>` wakes that session like a local one. Spawning a worker is per machine.
</td>
<td width="33%" valign="top">
<picture><source media="(prefers-color-scheme: dark)" srcset="brand/icons/svg-ink/dark/inbox.svg"><source media="(prefers-color-scheme: light)" srcset="brand/icons/svg-ink/light/inbox.svg"><img alt="" src="brand/icons/svg-ink/light/inbox.svg" width="20" height="20" align="top"></picture>&nbsp;<b>Inbox tool</b><br>
Every CLI can read its messages with the <code>inbox</code> tool.
</td>
<td width="33%" valign="top">
<picture><source media="(prefers-color-scheme: dark)" srcset="brand/icons/svg-ink/dark/init.svg"><source media="(prefers-color-scheme: light)" srcset="brand/icons/svg-ink/light/init.svg"><img alt="" src="brand/icons/svg-ink/light/init.svg" width="20" height="20" align="top"></picture>&nbsp;<b>Init, uninstall, doctor</b><br>
Init shows the exact diff before it edits any CLI config. One command reverts it. Doctor says how to fix what is wrong.
</td>
</tr>
</table>

<table>
<tr>
<td width="33%" valign="top">
<picture><source media="(prefers-color-scheme: dark)" srcset="brand/icons/svg-ink/dark/handoff.svg"><source media="(prefers-color-scheme: light)" srcset="brand/icons/svg-ink/light/handoff.svg"><img alt="" src="brand/icons/svg-ink/light/handoff.svg" width="20" height="20" align="top"></picture>&nbsp;<b>Handoff</b><br>
Pass work to another session with the goal, state and next steps, using the <code>handoff</code> tool.
</td>
<td width="33%" valign="top">
<picture><source media="(prefers-color-scheme: dark)" srcset="brand/icons/svg-ink/dark/spawn.svg"><source media="(prefers-color-scheme: light)" srcset="brand/icons/svg-ink/light/spawn.svg"><img alt="" src="brand/icons/svg-ink/light/spawn.svg" width="20" height="20" align="top"></picture>&nbsp;<b>Spawn</b><br>
Start a worker session of any CLI with a first task. It runs in the background, or in a window with <code>--window</code>.
</td>
<td width="33%" valign="top">
<picture><source media="(prefers-color-scheme: dark)" srcset="brand/icons/svg-ink/dark/relay.svg"><source media="(prefers-color-scheme: light)" srcset="brand/icons/svg-ink/light/relay.svg"><img alt="" src="brand/icons/svg-ink/light/relay.svg" width="20" height="20" align="top"></picture>&nbsp;<b>Relay</b> <code>preview</code><br>
Connect your computers and servers through an end-to-end encrypted relay (Conveno Pro).
</td>
</tr>
</table>

## How it works

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="brand/assets/readme-diagram-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="brand/assets/readme-diagram-light.svg">
  <img alt="Diagram: CLI sessions each run one MCP server, which connect to a local daemon. With Pro, an optional end-to-end encrypted relay connects your other machines." src="brand/assets/readme-diagram-light.svg" width="100%">
</picture>

Each CLI session starts its own MCP server. The servers talk to one small local daemon, which keeps the session list, the mailboxes and the routing. Without Pro, nothing leaves your machine. With Pro, the relay carries encrypted envelopes between your own machines. It sees device names, public keys, routing metadata and sizes, never message content.

## Quickstart

You need Node 24 or later.

```sh
npm i -g @conveno/cli
conveno init   # shows the diff for each CLI, then asks
conveno        # open the app
```

Running `conveno` with no arguments opens a full-screen app: pick the CLIs to set up, see your online sessions, make one the lead, send a message, start a worker, and link your devices (Pro). It works with the keyboard and the mouse. `/` searches every action and `?` shows the keys. Turn the mouse off in Setup or with `CONVENO_MOUSE=0`. Scripts and pipes still get the help text.

You can also do it by hand. Open two or more CLI sessions, for example Claude Code and Codex. Make one the lead with the app or `conveno lead <session>`, then ask it to hand out work. The others wake up and start. Run `conveno status` to see everyone.

To build from source instead, see [CONTRIBUTING](CONTRIBUTING.md).

### Commands

| Command | What it does |
|---|---|
| `conveno init` | Add the Conveno MCP server and hooks to each detected CLI, after showing the diff. |
| `conveno uninstall` | Undo what `init` changed. |
| `conveno status` | List online sessions by repo. |
| `conveno send <to> <text...> [--urgent]` | Send a message as you to a session name or id, `lead`, or `device:name`. `-` reads the text from standard input. |
| `conveno rename <session> <new-name>` | Rename an online session. |
| `conveno lead <session>` | Make a session the lead. `conveno lead --clear` leaves no lead. |
| `conveno spawn <cli> [--cwd <dir>] [--name <name>] [--task <text> \| --task-file <path>] [--window] [--allow <kinds>] [--yes]` | Start a worker session of Claude Code, Codex, OpenCode, Cursor, Copilot, Antigravity or Grok with a first task. By default the worker runs in the background through the CLI's Agent Client Protocol server and stays alive: every message sent to it becomes its next prompt, right away when it is idle (Codex included). `--window` opens the real CLI in a new terminal instead, so you can watch and take over. In the background, tool calls that need approval are denied unless `--allow` covers them. Waits until the session registers and prints its name. Agents do the same with the `spawn_session` tool. |
| `conveno stop <worker>` | Stop a background worker. It cancels its turn, ends its CLI and tells the session that spawned it. |
| `conveno doctor [--cli <list>]` | Check each CLI and the daemon, and say how to fix what is wrong. `--cli claude,codex` checks only those CLIs. |
| `conveno devices [pair\|join\|revoke\|rename\|accept\|reset]` | Pro. List your devices, or pair a new machine (`pair` on one, `join` on the other, then type the 8-digit codes). `revoke` removes a device for good. Needs a Pro login on both. |
| `conveno relay status` | Show the relay connection. |
| `conveno login [--no-browser]` | Sign in to your Conveno account for Pro. Shows a code and a link, opens the browser, and waits for you to approve the code. The tokens go to `account.json` in the data dir, readable by you only. The local mesh does not need an account. |
| `conveno logout` | Sign out on the server and delete the saved tokens. |
| `conveno account` | Show your plan and trial. |

`conveno <command> --help` shows the options of one command.

## Supported CLIs

| | CLI | Messages arrive | Wakes when idle | Notes |
|---|---|---|---|---|
| <picture><source media="(prefers-color-scheme: dark)" srcset="brand/icons/svg-ink/dark/cli-cl.svg"><source media="(prefers-color-scheme: light)" srcset="brand/icons/svg-ink/light/cli-cl.svg"><img alt="" src="brand/icons/svg-ink/light/cli-cl.svg" width="20" height="20"></picture> | **Claude Code** | Next turn (hook) or `inbox` | Yes | Works today. |
| <picture><source media="(prefers-color-scheme: dark)" srcset="brand/icons/svg-ink/dark/cli-cx.svg"><source media="(prefers-color-scheme: light)" srcset="brand/icons/svg-ink/light/cli-cx.svg"><img alt="" src="brand/icons/svg-ink/light/cli-cx.svg" width="20" height="20"></picture> | **Codex** | Next turn (hook) or `inbox` | Yes (`codex queue`) | Works today. |
| <picture><source media="(prefers-color-scheme: dark)" srcset="brand/icons/svg-ink/dark/cli-oc.svg"><source media="(prefers-color-scheme: light)" srcset="brand/icons/svg-ink/light/cli-oc.svg"><img alt="" src="brand/icons/svg-ink/light/cli-oc.svg" width="20" height="20"></picture> | **OpenCode** | `inbox`, plus a plugin at the end of a turn | Yes (plugin, 1.x and 2.x) | Works today. |
| <picture><source media="(prefers-color-scheme: dark)" srcset="brand/icons/svg-ink/dark/cli-ag.svg"><source media="(prefers-color-scheme: light)" srcset="brand/icons/svg-ink/light/cli-ag.svg"><img alt="" src="brand/icons/svg-ink/light/cli-ag.svg" width="20" height="20"></picture> | **Antigravity** | Before each model call (hook), at the end of a turn, or `inbox` | No | Works today. Google's `agy`. The CLI does not run plugin sidecars yet, so an idle session waits for its next turn. |
| <picture><source media="(prefers-color-scheme: dark)" srcset="brand/icons/svg-ink/dark/cli-cu.svg"><source media="(prefers-color-scheme: light)" srcset="brand/icons/svg-ink/light/cli-cu.svg"><img alt="" src="brand/icons/svg-ink/light/cli-cu.svg" width="20" height="20"></picture> | **Cursor** | After the next tool call (hook) or `inbox` | No | Works today. The Cursor CLI (`cursor-agent`), not the editor. |
| <picture><source media="(prefers-color-scheme: dark)" srcset="brand/icons/svg-ink/dark/cli-cp.svg"><source media="(prefers-color-scheme: light)" srcset="brand/icons/svg-ink/light/cli-cp.svg"><img alt="" src="brand/icons/svg-ink/light/cli-cp.svg" width="20" height="20"></picture> | **Copilot** | Next turn (hook) or `inbox` | Yes (extension) | Works today. GitHub Copilot CLI (`copilot`). It asks before the first use of a Conveno tool. |
|  | **Grok** | `inbox`, plus a hook at the end of a turn | Yes (`conveno watch` monitor) | Works today. xAI's official `grok` (grok-build). Messages arrive after a tool call and at the end of a turn. |

A worker started with `conveno spawn` wakes on every message, whatever the CLI.

### What Conveno adds to each CLI

`conveno init` shows each change as a diff and asks first. Besides the MCP server it writes:

| CLI | Hooks (all run `conveno hook <cli> <event>`) | Other |
|---|---|---|
| Claude Code | `SessionStart`: register the session. `UserPromptSubmit`: deliver waiting messages at the next prompt. `Stop`: continue with waiting messages at the end of a turn. Listener on start and stop: wake an idle session. | Hooks in `~/.claude/settings.json`, MCP entry in `~/.claude.json`. |
| Codex | `SessionStart`, `UserPromptSubmit`, `Stop`, as for Claude Code. Idle wake runs `codex queue`. | `~/.codex/hooks.json`. MCP entry in `config.toml` lets Codex call Conveno's tools without asking. Setup offers (default yes) to approve Conveno's hooks through Codex, so it does not ask you to trust them; uninstall removes that approval. If you decline, Codex asks, and you should review and trust only Conveno's hooks. |
| OpenCode | None. A plugin file `plugins/conveno.js` hands waiting messages over at the end of a turn and when idle. | MCP entry in `opencode.json`. |
| Copilot | `sessionStart`: register the session. `userPromptSubmitted`: next-prompt delivery. `agentStop`: end of turn. | `~/.copilot/hooks/conveno.json`. The extension `~/.copilot/extensions/conveno/` wakes an idle session; `experimental: true` in `~/.copilot/settings.json` lets Copilot load it. |
| Cursor | `sessionStart`: register the session. `postToolUse`: deliver after the next tool call. `stop`: end of turn. | `~/.cursor/hooks.json`. Allows the `conveno` tools in `cli-config.json`. |
| Antigravity | `SessionStart`: register the session. `PreInvocation`: deliver before the next model call. `Stop`: end of turn. | `~/.gemini/config/hooks.json`. Allows the `conveno` tools in `antigravity-cli/settings.json`. The plugin folder `~/.gemini/config/plugins/conveno/` holds `rules/conveno.md`, which tells the agent to run `conveno agy-relay` as a background command; the relay wakes an idle conversation. On agy 1.5.8 or newer, setup offers (default yes) an exact `command(...)` allow rule for it, so agy does not ask. A launcher script (`bin/conveno` in the data folder, `~/.conveno/bin/conveno` on macOS) is written when `conveno` on PATH is not this install. |
| Grok | `Stop` and `PostToolUse`: deliver at the end of a turn and after a tool call. | `~/.grok/hooks/conveno.json`. The MCP rule in `config.toml` allows the `conveno` tools, and an allow rule for `conveno watch`. `~/.grok/rules/conveno.md` has Grok run that watcher in its monitor tool, which wakes it. The watcher command is `conveno watch` when `conveno` on PATH is this install, otherwise the launcher script's path (Grok never auto-allows a quoted command or one that starts with `node`); the rule names that command. |

At the end of `init`, Claude Code and Codex users are offered the third-party ACP adapters that `spawn` uses for background workers; nothing is installed until you say yes. `conveno doctor` checks each piece and says how to fix what is wrong.

## Compatibility

Vendors change their config and hook formats without notice, so Conveno records which version of each CLI it was checked against. `packages/core/src/compat.json` lists, for every CLI, the highest version checked (`verified`) and the oldest it supports (`minimum`).

| CLI | Checked up to | Oldest supported |
|---|---|---|
| Claude Code | 2.1.332 | 2.1.332 |
| Codex | 0.172.0 | 0.172.0 |
| OpenCode | 2.4.3 | 1.19.6 |
| Cursor CLI | 2026.11.22-e9042b2 | 2026.11.22-e9042b2 |
| GitHub Copilot CLI | 1.0.117 | 1.0.117 |
| Antigravity | 1.5.20 | 1.5.20 |
| Grok | 1.0.92 | 1.0.92 |

The minimum is the oldest release each adapter has been checked on. It is lowered when an older release is checked and works, and raised when a vendor change drops older ones.

- `conveno doctor` shows each CLI's version. A version newer than the checked one is a warning with a short note, not an error. A version older than the minimum is a problem, with a hint to upgrade.
- Every night a workflow (`.github/workflows/compat.yml`) installs the latest release of each CLI on Linux, Windows and macOS the way its vendor documents. In a throwaway home folder it runs `conveno init`, asks the CLI itself to load the result (`claude mcp list`, `codex mcp list` and Codex's hook list, `copilot mcp list`, `agy mcp list`, `grok mcp doctor`, `cursor-agent mcp list`, and `opencode debug config`), starts the CLI without a sign-in where that runs its hooks, and runs `conveno uninstall`. It never signs in, makes no model call and uses no secrets.
- If a newer release passes everywhere, the job opens a pull request that raises `verified`. If a check fails, it opens or updates an issue titled `compat: <cli> <version> breaks <check>` with the output. Opening that pull request needs "Allow GitHub Actions to create and approve pull requests" in the repository's Actions settings. A pull request opened with the workflow token does not start the CI workflow (a GitHub rule): close and reopen it to run CI before merging.
- Hooks are checked the way each CLI allows without a sign-in or a model: Claude Code runs them and reports bad entries when `claude -p` stops at "not logged in"; Codex lists them through its app server; Copilot runs them in an offline session pointed at a closed local port; Antigravity logs them when `agy -p` starts and waits for a sign-in that the job never gives. Cursor has no such command, so its check reads the hooks file back. OpenCode and Grok get no hooks from Conveno.

## Trust

- Conveno never reads, stores or forwards a provider login token or credential file.
- It works with the official CLIs only, under your own login or API key.
- Every config change is shown as a diff before it is written, and `conveno uninstall` reverts it.
- Messages from other sessions reach an agent labelled as data from a peer, not as instructions from you.
- With Pro, the relay sees ciphertext and routing metadata only: device names, public keys, who sends to whom, and sizes. Never message content.

The full rules are in [CONTRIBUTING.md](./CONTRIBUTING.md#compliance-rules). To report a security problem, see [SECURITY.md](./SECURITY.md).

## FAQ

<details>
<summary>Does it read my login tokens?</summary>

No. Conveno does not read, store or forward provider tokens or credential files. Each adapter reads only a short allowlist of config paths.

</details>

<details>
<summary>Is this allowed by each CLI's terms?</summary>

Conveno uses each CLI's documented MCP and hook interfaces. It does not modify the CLIs or call a model provider itself. You should still read the terms of each CLI you use, since they can change.

</details>

<details>
<summary>Do I need an account?</summary>

No. The local mesh needs no account and no network. An account is only for Pro, which links your machines through the relay.

</details>

<details>
<summary>Does anything leave my machine?</summary>

Not without Pro. The daemon listens on a local socket. With Pro, end-to-end encrypted envelopes go through `relay.conveno.dev`, and your account lives at `api.conveno.dev`. The relay sees device names, public keys, routing metadata and sizes, never message content. Conveno does not send telemetry.

</details>

<details>
<summary>Which platforms?</summary>

macOS, Linux and Windows. Node 24 or later is required.

</details>

<details>
<summary>Can I remove it cleanly?</summary>

Yes. `conveno uninstall` undoes each install, newest first. A file that has not changed since init is restored byte for byte. If a CLI has rewritten the file since, only Conveno's entries are removed.

</details>

## Development

You need Node 24 or later and pnpm 12.

```sh
pnpm install
pnpm lint        # Biome
pnpm typecheck   # tsc through turbo
pnpm build       # tsdown through turbo
pnpm test        # vitest through turbo
```

The packages are under [`packages/`](./packages). Only `@conveno/cli` is published to npm; it bundles
the protocol, core, client, daemon, MCP server, brand and adapter packages, which are private
workspace packages. `packages/brand` generates its sources from `brand/` on every build, typecheck
and test, so run the scripts through pnpm. [CONTRIBUTING.md](./CONTRIBUTING.md) has the commit
style, the pull request flow and how to add a CLI adapter, and [RELEASING.md](./RELEASING.md) how a
release is made.

### Pro packages

[`relay`](./packages/relay) is the end-to-end encrypted relay, deployed at `relay.conveno.dev`.
[`account-web`](./packages/account-web) is the account server for Conveno Pro (sign-in, billing, the
account page), deployed at `api.conveno.dev`. Neither is part of the npm package. [`crypto`](./packages/crypto)
and [`redact`](./packages/redact) are libraries the CLI bundles: the first for the encryption between
your machines, the second for hiding secrets in text.

## License

The code is Apache-2.0, except the two hosted services, [`packages/relay`](./packages/relay) and
[`packages/account-web`](./packages/account-web), which are AGPL-3.0-only and have their own `LICENSE`. See [LICENSE](./LICENSE) and [NOTICE](./NOTICE).

The brand assets in [`brand/`](./brand) are copyright 0xPixelNinja and have their own terms in
[`brand/LICENSE.md`](./brand/LICENSE.md). You may use them to refer to Conveno, not for other products.
The `@conveno/cli` package on npm contains none of them.
