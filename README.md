<picture>
  <source media="(prefers-color-scheme: dark)" srcset="brand/assets/readme-hero-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="brand/assets/readme-hero-light.svg">
  <img alt="Conveno: Every AI coding session, in one meeting." src="brand/assets/readme-banner-light.svg" width="100%">
</picture>

[![CI](https://github.com/0xPixelNinja/conveno/actions/workflows/ci.yml/badge.svg)](https://github.com/0xPixelNinja/conveno/actions/workflows/ci.yml)
[![License: Apache-2.0](https://img.shields.io/badge/license-Apache--2.0-2346D9)](./LICENSE)
[![Node >=24](https://img.shields.io/badge/node-%3E%3D24-2346D9)](./.nvmrc)
![Status: pre-alpha](https://img.shields.io/badge/status-pre--alpha-9A5700)

Conveno lets AI coding CLI sessions on one machine find each other, send messages, and route work to the one session you pick as the orchestrator. You keep using each CLI the way you do today.

[conveno.dev](https://conveno.dev) · [npm](https://www.npmjs.com/package/@conveno/cli) · [GitHub](https://github.com/0xPixelNinja/conveno) · [Issues](https://github.com/0xPixelNinja/conveno/issues)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="brand/assets/readme-terminal-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="brand/assets/readme-terminal-light.svg">
  <img alt="Output of conveno status: four sessions in two repos, one marked as the orchestrator, relay off (local only)." src="brand/assets/readme-terminal-light.svg" width="100%">
</picture>

## What it does

<table>
<tr>
<td width="33%" valign="top">
<picture><source media="(prefers-color-scheme: dark)" srcset="brand/icons/svg-ink/dark/session.svg"><source media="(prefers-color-scheme: light)" srcset="brand/icons/svg-ink/light/session.svg"><img alt="" src="brand/icons/svg-ink/light/session.svg" width="20" height="20" align="top"></picture>&nbsp;<b>Sessions</b><br>
Every open session with its CLI, repo and status.
</td>
<td width="33%" valign="top">
<picture><source media="(prefers-color-scheme: dark)" srcset="brand/icons/svg-ink/dark/orchestrator.svg"><source media="(prefers-color-scheme: light)" srcset="brand/icons/svg-ink/light/orchestrator.svg"><img alt="" src="brand/icons/svg-ink/light/orchestrator.svg" width="20" height="20" align="top"></picture>&nbsp;<b>Orchestrator</b><br>
Pick one session as the orchestrator. Move it whenever you like.
</td>
<td width="33%" valign="top">
<picture><source media="(prefers-color-scheme: dark)" srcset="brand/icons/svg-ink/dark/message-send.svg"><source media="(prefers-color-scheme: light)" srcset="brand/icons/svg-ink/light/message-send.svg"><img alt="" src="brand/icons/svg-ink/light/message-send.svg" width="20" height="20" align="top"></picture>&nbsp;<b>Messages</b><br>
Send to a named session or to the orchestrator. A busy session gets it at its next turn.
</td>
</tr>
</table>

<table>
<tr>
<td width="33%" valign="top">
<picture><source media="(prefers-color-scheme: dark)" srcset="brand/icons/svg-ink/dark/hook.svg"><source media="(prefers-color-scheme: light)" srcset="brand/icons/svg-ink/light/hook.svg"><img alt="" src="brand/icons/svg-ink/light/hook.svg" width="20" height="20" align="top"></picture>&nbsp;<b>Hooks</b><br>
Claude Code and Codex receive new messages at the start of the next turn.
</td>
<td width="33%" valign="top">
<picture><source media="(prefers-color-scheme: dark)" srcset="brand/icons/svg-ink/dark/inbox.svg"><source media="(prefers-color-scheme: light)" srcset="brand/icons/svg-ink/light/inbox.svg"><img alt="" src="brand/icons/svg-ink/light/inbox.svg" width="20" height="20" align="top"></picture>&nbsp;<b>Inbox tool</b><br>
Every CLI can read its messages with the <code>inbox</code> tool.
</td>
<td width="33%" valign="top">
<picture><source media="(prefers-color-scheme: dark)" srcset="brand/icons/svg-ink/dark/init.svg"><source media="(prefers-color-scheme: light)" srcset="brand/icons/svg-ink/light/init.svg"><img alt="" src="brand/icons/svg-ink/light/init.svg" width="20" height="20" align="top"></picture>&nbsp;<b>Init and uninstall</b><br>
Shows the exact diff before it edits any CLI config. One command reverts it.
</td>
</tr>
</table>

<table>
<tr>
<td width="33%" valign="top">
<picture><source media="(prefers-color-scheme: dark)" srcset="brand/icons/svg-ink/dark/doctor.svg"><source media="(prefers-color-scheme: light)" srcset="brand/icons/svg-ink/light/doctor.svg"><img alt="" src="brand/icons/svg-ink/light/doctor.svg" width="20" height="20" align="top"></picture>&nbsp;<b>Doctor</b><br>
Checks each CLI and the daemon, and says how to fix what is wrong.
</td>
<td width="33%" valign="top">
<picture><source media="(prefers-color-scheme: dark)" srcset="brand/icons/svg-ink/dark/ticket-open.svg"><source media="(prefers-color-scheme: light)" srcset="brand/icons/svg-ink/light/ticket-open.svg"><img alt="" src="brand/icons/svg-ink/light/ticket-open.svg" width="20" height="20" align="top"></picture>&nbsp;<b>Tickets</b><br>
A worker asks the orchestrator instead of guessing, and the answer comes back without you relaying it.
</td>
<td width="33%" valign="top">
<picture><source media="(prefers-color-scheme: dark)" srcset="brand/icons/svg-ink/dark/handoff.svg"><source media="(prefers-color-scheme: light)" srcset="brand/icons/svg-ink/light/handoff.svg"><img alt="" src="brand/icons/svg-ink/light/handoff.svg" width="20" height="20" align="top"></picture>&nbsp;<b>Handoff</b> <code>planned</code><br>
Pass work to another session with the goal, state and next steps.
</td>
</tr>
</table>

<table>
<tr>
<td width="33%" valign="top">
<picture><source media="(prefers-color-scheme: dark)" srcset="brand/icons/svg-ink/dark/peek-recent.svg"><source media="(prefers-color-scheme: light)" srcset="brand/icons/svg-ink/light/peek-recent.svg"><img alt="" src="brand/icons/svg-ink/light/peek-recent.svg" width="20" height="20" align="top"></picture>&nbsp;<b>Peek</b><br>
Read another session's recent turns, with secrets redacted first. Owners can turn it off.
</td>
<td width="33%" valign="top">
<picture><source media="(prefers-color-scheme: dark)" srcset="brand/icons/svg-ink/dark/spawn.svg"><source media="(prefers-color-scheme: light)" srcset="brand/icons/svg-ink/light/spawn.svg"><img alt="" src="brand/icons/svg-ink/light/spawn.svg" width="20" height="20" align="top"></picture>&nbsp;<b>Spawn</b> <code>new</code><br>
Start a worker session of any CLI with a first task, in a new terminal or in the background.
</td>
<td width="33%" valign="top">
<picture><source media="(prefers-color-scheme: dark)" srcset="brand/icons/svg-ink/dark/relay.svg"><source media="(prefers-color-scheme: light)" srcset="brand/icons/svg-ink/light/relay.svg"><img alt="" src="brand/icons/svg-ink/light/relay.svg" width="20" height="20" align="top"></picture>&nbsp;<b>Relay</b> <code>planned</code><br>
Connect your machines through an end-to-end encrypted relay.
</td>
</tr>
</table>

## How it works

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="brand/assets/readme-diagram-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="brand/assets/readme-diagram-light.svg">
  <img alt="Diagram: CLI sessions each run one MCP server, which connect to a local daemon. An optional relay, planned, connects other machines." src="brand/assets/readme-diagram-light.svg" width="100%">
</picture>

Each CLI session starts its own MCP server. The servers talk to one small local daemon, which keeps the session list, the mailboxes and the routing. Nothing leaves your machine. The relay in the diagram is planned and optional.

## Quickstart

You need Node 24 or later.

```sh
npm i -g @conveno/cli
conveno init   # shows the diff for each CLI, then asks
```

Open two CLI sessions, for example Claude Code and Codex. In one, ask it to run `list_sessions`, then to `send` a message to the other. Run `conveno status` to see both.

Or just run `conveno`. It opens a full-screen app: every session live, a place where sessions can message you or ask you things (send to `you`), a form to start a new worker, your linked machines, and setup. `/` finds any action and `?` shows the keys. Scripts and pipes still get the help text.

To build from source instead, see [CONTRIBUTING](CONTRIBUTING.md).

### Commands

| Command | What it does |
|---|---|
| `conveno init [--with-permission-relay]` | Add the Conveno MCP server and hooks to each detected CLI, after showing the diff. `--with-permission-relay` also adds the hook for the experimental permission relay (otherwise the first `conveno permissions relay on` adds it). |
| `conveno uninstall` | Undo what `init` changed. |
| `conveno status [--all]` | List online sessions by repo. `--all` includes offline ones. |
| `conveno forget [<name\|pattern>...] [--offline] [--older-than 7d] [--dry-run] [--yes]` | Remove offline sessions from the list, such as the leftovers of deleted test repos. Never touches a running session. |
| `conveno tickets [--open]` | List the questions workers asked the orchestrator, with their state. `conveno status` shows how many are open. Workers raise them with the `ask` tool and the orchestrator answers with the `answer` tool. |
| `conveno answer <ticket> <text>` | Answer a ticket yourself. The ticket is a full id or the start or end of one (6 characters or more). The worker gets the answer as a message. |
| `conveno permissions [relay on\|off [session]]` | **Experimental, off by default.** Let the orchestrator allow or deny the permission prompts of one worker you started with `conveno spawn`. Never for a session you drive, and calls outside the repo, network use and credential access always stay with you. Lists the sessions with the relay on when run without arguments. Read the threat model in [SECURITY.md](SECURITY.md) first. |
| `conveno spawn <cli> [--cwd <dir>] [--name <name>] [--task <text> \| --task-file <path>] [--headless \| --acp] [--allow <kinds>] [--yes]` | Start a worker session of Claude Code, Codex, OpenCode, Cursor, Copilot, Antigravity or Grok with a first task. It opens the real CLI in a new terminal so you can watch and take over. `--acp` drives the CLI through its Agent Client Protocol server in the background instead: the worker keeps running, and every message sent to it becomes its next prompt, right away when it is idle (Codex included). Tool calls that need approval are denied unless `--allow` covers them. `--headless` uses ACP when the CLI's ACP server is installed, else the CLI's one-shot mode. Waits until the session registers and prints its name. Agents do the same with the `spawn_session` tool. |
| `conveno attach <worker>` | Follow an ACP worker's prompts, answers and tool calls in your terminal. Read-only. |
| `conveno stop <worker>` | Stop a background worker. An ACP worker cancels its turn, ends its CLI and tells the session that spawned it. |
| `conveno auto on\|off\|resume [<session>]` | Auto mode: waiting messages become the session's next prompt when its turn ends, and idle Claude Code and OpenCode sessions are woken. On by default for sessions the orchestrator gives work. |
| `conveno peek <session> [-n 10] [--raw-json]` | Read the last turns of another session on this machine (Claude Code, Codex, OpenCode, Copilot, Grok). Secrets are redacted on a best-effort basis. |
| `conveno peek on\|off [session]` | Let other sessions read yours, or stop them. Without a session it covers every session online now. |
| `conveno doctor [--cli <list>]` | Check each CLI and the daemon, and say how to fix what is wrong. `--cli claude,codex` checks only those CLIs. |
| `conveno login [--no-browser]` | Sign in to your Conveno account for Pro. Shows a code and a link, opens the browser, and waits for you to approve the code. The tokens go to `account.json` in the data dir, readable by you only. The local mesh does not need an account. |
| `conveno logout` | Sign out on the server and delete the saved tokens. |
| `conveno account` | Show your plan and trial. |
| `conveno daemon start\|stop\|status` | Control the local daemon. |

`conveno <command> --help` shows the options of one command.

## Supported CLIs

| | CLI | Delivery | Notes |
|---|---|---|---|
| <picture><source media="(prefers-color-scheme: dark)" srcset="brand/icons/svg-ink/dark/cli-cl.svg"><source media="(prefers-color-scheme: light)" srcset="brand/icons/svg-ink/light/cli-cl.svg"><img alt="" src="brand/icons/svg-ink/light/cli-cl.svg" width="20" height="20"></picture> | **Claude Code** | Next turn (hook); in auto mode also end of turn and idle wake; or `inbox` | Works today. |
| <picture><source media="(prefers-color-scheme: dark)" srcset="brand/icons/svg-ink/dark/cli-cx.svg"><source media="(prefers-color-scheme: light)" srcset="brand/icons/svg-ink/light/cli-cx.svg"><img alt="" src="brand/icons/svg-ink/light/cli-cx.svg" width="20" height="20"></picture> | **Codex** | Next turn (hook); in auto mode also end of turn; or `inbox` | Works today. |
| <picture><source media="(prefers-color-scheme: dark)" srcset="brand/icons/svg-ink/dark/cli-oc.svg"><source media="(prefers-color-scheme: light)" srcset="brand/icons/svg-ink/light/cli-oc.svg"><img alt="" src="brand/icons/svg-ink/light/cli-oc.svg" width="20" height="20"></picture> | **OpenCode** | `inbox`; in auto mode on 1.x also end of turn and idle wake (plugin) | Works today. |
| <picture><source media="(prefers-color-scheme: dark)" srcset="brand/icons/svg-ink/dark/cli-ag.svg"><source media="(prefers-color-scheme: light)" srcset="brand/icons/svg-ink/light/cli-ag.svg"><img alt="" src="brand/icons/svg-ink/light/cli-ag.svg" width="20" height="20"></picture> | **Antigravity** | Before each model call (hook); in auto mode also end of turn; or `inbox` | Works today. Google's `agy`. |
| <picture><source media="(prefers-color-scheme: dark)" srcset="brand/icons/svg-ink/dark/cli-cu.svg"><source media="(prefers-color-scheme: light)" srcset="brand/icons/svg-ink/light/cli-cu.svg"><img alt="" src="brand/icons/svg-ink/light/cli-cu.svg" width="20" height="20"></picture> | **Cursor** | After the next tool call (hook); in auto mode also end of turn; or `inbox` | Works today. The Cursor CLI (`cursor-agent`), not the editor. |
| <picture><source media="(prefers-color-scheme: dark)" srcset="brand/icons/svg-ink/dark/cli-cp.svg"><source media="(prefers-color-scheme: light)" srcset="brand/icons/svg-ink/light/cli-cp.svg"><img alt="" src="brand/icons/svg-ink/light/cli-cp.svg" width="20" height="20"></picture> | **Copilot** | Next turn (hook); in auto mode also end of turn; or `inbox` | Works today. GitHub Copilot CLI (`copilot`). It asks before the first use of a Conveno tool. |
| | **Grok** | `inbox`; in auto mode also end of turn (hook) | Works today. xAI's official `grok` (grok-build). Its hooks cannot add text to a prompt, so there is no next-turn hook. |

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
- The planned relay would see ciphertext and routing metadata only.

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

No. The local mesh needs no account and no network. An account would only matter for the planned relay.

</details>

<details>
<summary>Does anything leave my machine?</summary>

Not today. The daemon listens on a local socket and there is no relay yet. Conveno does not send telemetry.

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

### Planned

These packages are placeholders. They are not implemented, not published and not used by the CLI:
[`relay`](./packages/relay), [`crypto`](./packages/crypto) and [`redact`](./packages/redact).

[`account-web`](./packages/account-web) is the account server for Conveno Pro (sign-in, billing, the
account page), deployed at `api.conveno.dev` and not part of the npm package.

## License

The code is Apache-2.0, except the two hosted services, [`packages/relay`](./packages/relay) and
[`packages/account-web`](./packages/account-web), which are AGPL-3.0-only and have their own `LICENSE`. See [LICENSE](./LICENSE) and [NOTICE](./NOTICE).

The brand assets in [`brand/`](./brand) are copyright 0xPixelNinja and have their own terms in
[`brand/LICENSE.md`](./brand/LICENSE.md). You may use them to refer to Conveno, not for other products.
The `@conveno/cli` package on npm contains none of them.
