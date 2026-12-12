<img alt="Conveno. Stop being the messenger. Your AI coding sessions message each other." src="https://raw.githubusercontent.com/0xPixelNinja/conveno/main/brand/assets/readme-poster-light.svg?sanitize=true" width="100%">

<p align="center">Stop copying messages between your AI coding sessions. Conveno lets your Claude Code, Codex, OpenCode, Antigravity and Grok Build sessions message each other. Any session can send to any other and wake it, and you step in only when one of them asks you something.</p>

<p align="center"><a href="https://github.com/0xPixelNinja/conveno/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/0xPixelNinja/conveno/actions/workflows/ci.yml/badge.svg"></a> <a href="https://www.npmjs.com/package/@conveno/cli"><img alt="npm" src="https://img.shields.io/npm/v/@conveno/cli?color=2346D9&label=npm"></a> <a href="https://github.com/0xPixelNinja/conveno/blob/main/packages/cli/package.json"><img alt="Node 24 or later" src="https://img.shields.io/badge/node-24%2B-2346D9"></a> <a href="https://github.com/0xPixelNinja/conveno/tree/main/LICENSE"><img alt="License: Apache-2.0" src="https://img.shields.io/badge/license-Apache--2.0-2346D9"></a></p>

<p align="center"><a href="https://conveno.dev/docs/">Docs</a> · <a href="https://conveno.dev">Website</a> · <a href="https://conveno.dev/pricing/">Pricing</a> · <a href="https://github.com/0xPixelNinja/conveno/blob/main/CHANGELOG.md">Changelog</a> · <a href="https://github.com/0xPixelNinja/conveno/discussions">Discussions</a></p>

<p align="center"><a href="https://github.com/0xPixelNinja/conveno#readme">English</a> · <a href="https://github.com/0xPixelNinja/conveno/blob/main/README.zh-CN.md">简体中文</a> · <a href="https://github.com/0xPixelNinja/conveno/blob/main/README.ja.md">日本語</a> · <a href="https://github.com/0xPixelNinja/conveno/blob/main/README.ko.md">한국어</a> · <a href="https://github.com/0xPixelNinja/conveno/blob/main/README.es.md">Español</a> · <a href="https://github.com/0xPixelNinja/conveno/blob/main/README.pt-BR.md">Português (BR)</a></p>

<img alt="A recording of the Conveno home screen. A Claude Code session sends messages to Codex, OpenCode, Antigravity and Grok Build sessions, and each one wakes up and starts working. The Grok Build session turns amber and asks: publish now? You select it, answer yes, publish it, and it gets back to work." src="https://raw.githubusercontent.com/0xPixelNinja/conveno/main/brand/assets/readme-demo-light.svg?sanitize=true" width="100%">

## Install

```sh
npm install -g @conveno/cli
conveno
```

You need Node 24 or later, on macOS, Linux or Windows. The first run walks you through setup. [Getting started](https://conveno.dev/docs/getting-started/) has the details.

To update, press `u` in `conveno`. To update by hand, stop the service, install the exact version, then open `conveno` or run `conveno setup` to start the service again:

```sh
conveno daemon stop
npm install -g @conveno/cli@<version>
conveno
```

## An example

You ask Claude Code to fix the failing auth tests and finish the login page before lunch. It sends the tests to a Codex session and the form to an OpenCode session that has been sitting idle since this morning. Both wake up and start. Codex replies when it is done, because Claude Code asked it to. Grok Build, which writes the docs, has a question only you can answer, so its row turns amber. The activity log reads like the minutes of that meeting:

```text
10:27  Claude Code (main) → Codex (api) "fix the failing auth tests"
10:28  Claude Code (main) → OpenCode (login-page) "build the login form"
10:28  OpenCode (login-page) woke up
10:41  Codex (api) → Claude Code (main) "all three fixed, tests pass"
10:44  Grok Build (docs) is waiting for you: publish now?
```

You answered one question. Nobody copied anything from one window into another.

## Features

### Setup that names every file

The first run asks which tools you want to connect. Then it connects each one and lists every file it changed, keeping a backup of each. `conveno setup --dry-run` shows the changes as a diff and writes nothing, and `conveno uninstall` puts the files back.

<img alt="Conveno's first run, setting things up. Claude Code, Codex and OpenCode each show a check mark and connected. The details below list every file it changed for each tool and where the backups went." src="https://raw.githubusercontent.com/0xPixelNinja/conveno/main/brand/assets/readme-setup-light.svg?sanitize=true">

### Every session on one screen

Home lists every session with what it is doing, grouped by computer, then by folder, with the helpers a session started underneath it. A session that needs you turns amber, and the top bar counts how many do. Select it to read its question and answer, or press space to see what it is working on. When a helper asks a question or wants permission for something, it shows up here and waits for you. Only you can answer. The question also appears in the window of the session that started the helper.

<img alt="The Conveno home screen. Claude Code session main is working. Codex api and OpenCode login-page are working and Antigravity styles is waking up. Grok Build docs is waiting for you, in amber, asking: publish now? An activity box below lists the messages the sessions sent each other." src="https://raw.githubusercontent.com/0xPixelNinja/conveno/main/brand/assets/readme-home-light.svg?sanitize=true">

### Helpers when a session needs more hands

Press `n`, pick a tool and give it a task. It starts as a helper, a background session with no window, or as a normal session in a new terminal window. Any session can start a helper too. A helper stays until it is stopped: you can stop it in Conveno, and the session that started it can stop it with `stop_helper`. Each time it finishes, the session that started it gets one short "finished" note with the end of its last answer, and the rest is on Conveno's screen. A helper asks you on Conveno's screen before it does anything its access level doesn't cover.

<img alt="Starting a helper from the Conveno home screen. A dialog asks you to check the details: a Codex session in ~/code/shop, in the background, allowed to edit, with the task: write tests for the cart." src="https://raw.githubusercontent.com/0xPixelNinja/conveno/main/brand/assets/readme-helper-light.svg?sanitize=true">

### Other computers

Sign in on each computer (the free plan links 2, Pro links up to 64), then link them by typing the short code each one shows into the other. Their sessions show up in the same list, so a session on your desktop can message a session on your laptop. If a session on another computer is waiting for you, it shows as waiting. What it asks stays on that computer. Messages between computers are encrypted end to end.

<img alt="The Other computers screen in Conveno. Two computers are linked: desk, the one you are on, and laptop, which has two sessions." src="https://raw.githubusercontent.com/0xPixelNinja/conveno/main/brand/assets/readme-computers-light.svg?sanitize=true">

## Why not Claude Code's own messaging, Codex or T3 Code?

Claude Code sessions can already message and wake each other, and Codex sessions can do the same with `codex queue`. If all your sessions are in one of those tools, that may be all you need. Each one only talks to its own kind, though, so a Claude Code session can't message a Codex session. Conveno connects tools from different companies, and it delivers through each tool's own inbox or queue where the tool has one.

T3 Code is an app that runs many agents in one place, and you drive each of them yourself. Conveno leaves your sessions in the terminals you already use and lets any of them message the others, so requests and replies move between sessions without you passing them along.

## Works with

| Tool | How an idle session wakes up |
|---|---|
| Claude Code | Claude Code's own message inbox (2.1.331 or newer), with a hook listener as the fallback |
| Codex | Codex's own message queue |
| OpenCode | A plugin |
| Antigravity | A small relay that runs next to it |
| Grok Build | A watcher in Grok's monitor tool |

You keep using each tool as you do now. [compat.json](https://github.com/0xPixelNinja/conveno/blob/main/packages/core/src/compat.json) lists the oldest version of each tool that works with Conveno, and any release known to cause problems. `conveno doctor` tells you if yours is one of them.

## How it works

<img alt="On this computer, five sessions (Claude Code, Codex, OpenCode, Antigravity and Grok Build) each connect over MCP to the Conveno service, which runs in the background, keeps the session list, holds messages until they are read, wakes idle sessions and starts helpers. With no linked computer, nothing leaves this computer. Once you link another one, the service also connects through a relay to the Conveno service on that computer, and messages between them are encrypted end to end." src="https://raw.githubusercontent.com/0xPixelNinja/conveno/main/brand/assets/readme-diagram-light.svg?sanitize=true" width="100%">

Setup adds Conveno's MCP server to each tool. When a session starts, its tool launches that server, which connects to the Conveno service: a background process on your computer, reached through a local socket that only your user can open. Over MCP, each session gets tools such as `list_sessions`, `send`, `inbox`, `spawn_session` and `stop_helper`. The service keeps the session list, holds each message until it is read and wakes idle sessions in the way the table above describes. Helpers that run in the background are driven over the [Agent Client Protocol](https://agentclientprotocol.com). With no linked computer, no message leaves your computer.

Once you link another computer, the service also connects to a relay. Each message is sealed for the computer it goes to (HPKE with X25519 and ChaCha20-Poly1305, signed with Ed25519). The relay sees which computer sends to which, when and how much. It can't see what a message says or which session it is for. A computer joins only after you type the codes the two computers show into each other. [PROTOCOL.md](https://github.com/0xPixelNinja/conveno/blob/main/packages/protocol/PROTOCOL.md) has the details.

## Privacy

Conveno never reads your tool logins or API keys. It sends a little anonymous usage data: no messages, names, folders or paths. `DO_NOT_TRACK=1` or `CONVENO_TELEMETRY=0` turns it off, and the [privacy policy](https://conveno.dev/privacy#usage-data) lists every field. Once a day it asks npm for the latest version number; `CONVENO_NO_UPDATE_CHECK=1` turns that off. `conveno uninstall` stops the service and removes everything setup added to your tools, and `npm uninstall -g @conveno/cli` then removes Conveno itself. To report a security problem, see [SECURITY.md](https://github.com/0xPixelNinja/conveno/blob/main/SECURITY.md).

## Status

Conveno is at 0.x and changes quickly, so read the [changelog](https://github.com/0xPixelNinja/conveno/blob/main/CHANGELOG.md) before you upgrade. Messaging between sessions and waking idle ones are the settled parts. Grok Build 2 support is in beta. Windows support is newer than macOS and Linux. Antigravity and Grok Build wake through a process that runs alongside them (a relay and a watcher), which is less direct than the inbox, queue and plugin the other tools use.

## FAQ

<details>
<summary><b>Is it free?</b></summary>

Yes. Everything on one computer is free and open source, and you can link 2 computers for free. Pro links up to 64 computers for $9 a month, with a 14-day trial that asks for a card. See [pricing](https://conveno.dev/pricing/).

</details>

<details>
<summary><b>Do I need an account?</b></summary>

No. Everything on one computer works without signing in. You sign in only to link computers.

</details>

<details>
<summary><b>Does it use my API credits?</b></summary>

Conveno makes no model calls of its own and has no API key. Each session runs in its own tool, on your plan or key, as it does today. A message a session reads counts toward that session's usage like any other prompt, and a helper uses the plan of the tool it runs in.

</details>

<details>
<summary><b>Do I have to pick a main session?</b></summary>

No. Any session can message any other session and wake it. Setup only asks which tools to connect.

</details>

<details>
<summary><b>Do helpers stop by themselves?</b></summary>

No. A helper stays until you or the session that started it stops it. If the session that started it closes, an idle helper stops too.

</details>

<details>
<summary><b>Can I run my own relay?</b></summary>

Yes. The relay is in [packages/relay](https://github.com/0xPixelNinja/conveno/tree/main/packages/relay), and its README explains how to run it on your own server and point Conveno at it with `CONVENO_RELAY_URL`. It checks a sign-in token on every connection, from your Conveno account by default or from your own issuer.

</details>

<details>
<summary><b>Can it support another tool?</b></summary>

If the tool can use an MCP server and has a way to deliver a message to a session, probably. [CONTRIBUTING.md](https://github.com/0xPixelNinja/conveno/blob/main/CONTRIBUTING.md) explains how to add one.

</details>

## Commands

| Command | What it does |
|---|---|
| `conveno` | Open the app |
| `conveno setup` | Connect Conveno to your AI tools |
| `conveno status [--json]` | See which sessions are running; use `--json` for machine-readable output |
| `conveno send <to> <text>` | Send a message to a session |
| `conveno uninstall` | Remove Conveno from your AI tools |

`conveno <command> --help` explains one command. The [docs](https://conveno.dev/docs/commands/) list them all.

## Contributing

Issues and ideas are welcome. [CONTRIBUTING.md](https://github.com/0xPixelNinja/conveno/blob/main/CONTRIBUTING.md) covers building from source and adding a new tool.

## License

Apache-2.0, except [packages/relay](https://github.com/0xPixelNinja/conveno/tree/main/packages/relay), which is AGPL-3.0. See [LICENSE](https://github.com/0xPixelNinja/conveno/tree/main/LICENSE) and [NOTICE](https://github.com/0xPixelNinja/conveno/tree/main/NOTICE). The name and the files in [brand](https://github.com/0xPixelNinja/conveno/tree/main/brand) have their own terms in [brand/LICENSE.md](https://github.com/0xPixelNinja/conveno/blob/main/brand/LICENSE.md).
