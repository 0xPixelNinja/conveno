<picture>
  <source media="(max-width: 600px) and (prefers-color-scheme: dark)" srcset="brand/assets/readme-poster-narrow-dark.svg">
  <source media="(max-width: 600px)" srcset="brand/assets/readme-poster-narrow-light.svg">
  <source media="(prefers-color-scheme: dark)" srcset="brand/assets/readme-poster-dark.svg">
  <img alt="Conveno. Stop being the messenger. Your AI coding sessions message each other. A session list: Claude Code, Codex and OpenCode are working; Antigravity woke up; Grok Build needs you." src="brand/assets/readme-poster-light.svg" width="100%">
</picture>

<p align="center">Stop copying messages between your AI coding sessions. Conveno lets your Claude Code, Codex, OpenCode, Antigravity and Grok Build sessions message each other. A session can send a message to another one and wake it, and you step in only when one of them asks you something.</p>

<p align="center"><a href="https://github.com/0xPixelNinja/conveno/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/0xPixelNinja/conveno/actions/workflows/ci.yml/badge.svg"></a> <a href="https://www.npmjs.com/package/@conveno/cli"><img alt="npm" src="https://img.shields.io/npm/v/@conveno/cli?color=2346D9&label=npm"></a> <a href="packages/cli/package.json"><img alt="Node 24 or later" src="https://img.shields.io/badge/node-24%2B-2346D9"></a> <a href="LICENSE"><img alt="License: Apache-2.0" src="https://img.shields.io/badge/license-Apache--2.0-2346D9"></a></p>

<p align="center"><a href="https://conveno.dev/docs/">Docs</a> · <a href="https://conveno.dev">Website</a> · <a href="https://conveno.dev/pricing/">Pricing</a> · <a href="CHANGELOG.md">Changelog</a> · <a href="https://github.com/0xPixelNinja/conveno/discussions">Discussions</a></p>

<p align="center"><b>English</b> · <a href="README.zh-CN.md">简体中文</a> · <a href="README.zh-TW.md">繁體中文</a> · <a href="README.ja.md">日本語</a> · <a href="README.ko.md">한국어</a> · <a href="README.de.md">Deutsch</a> · <a href="README.es.md">Español</a> · <a href="README.fr.md">Français</a> · <a href="README.id.md">Bahasa Indonesia</a> · <a href="README.it.md">Italiano</a> · <a href="README.pt-BR.md">Português (BR)</a> · <a href="README.ru.md">Русский</a></p>

<picture>
  <source media="(max-width: 600px) and (prefers-color-scheme: dark)" srcset="brand/assets/readme-demo-narrow-dark.svg">
  <source media="(max-width: 600px)" srcset="brand/assets/readme-demo-narrow-light.svg">
  <source media="(prefers-color-scheme: dark)" srcset="brand/assets/readme-demo-dark.svg">
  <img alt="A recording of the Conveno home screen. A Claude Code session sends messages to Codex, OpenCode, Antigravity and Grok Build sessions, and each one wakes up and starts working. The Grok Build session turns amber and asks: publish now? You select it, answer yes, publish it, and it gets back to work." src="brand/assets/readme-demo-light.svg" width="100%">
</picture>

## Install

```sh
npm install -g @conveno/cli
conveno
```

You need Node 24 or later, on macOS, Linux or Windows. The first run walks you through setup. [Getting started](https://conveno.dev/docs/getting-started/) has the details.

To update, run `conveno update`, or press `u` in `conveno`. To update by hand, stop the service, install the exact version, then open `conveno` or run `conveno setup` to start the service again:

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

### Sessions that message each other

A session can send a message to another session, on this computer or on another one, and the message wakes it. Nothing comes back by itself. When a session needs an answer, it asks, and the other session replies, the way Claude Code's own sessions do. The receiving session sees the sender's name and a line saying the message is from another session, not from you.

### Setup that names every file

The first run asks which tools you want to connect. Then it connects each one and lists every file it changed, keeping a backup of each. `conveno setup --dry-run` shows the changes as a diff and writes nothing, and `conveno uninstall` puts the files back.

<picture>
  <source media="(max-width: 600px) and (prefers-color-scheme: dark)" srcset="brand/assets/readme-setup-narrow-dark.svg">
  <source media="(max-width: 600px)" srcset="brand/assets/readme-setup-narrow-light.svg">
  <source media="(prefers-color-scheme: dark)" srcset="brand/assets/readme-setup-dark.svg">
  <img alt="Conveno's first run, setting things up. Claude Code, Codex and OpenCode each show a check mark and connected. The details below list every file it changed for each tool and where the backups went." src="brand/assets/readme-setup-light.svg">
</picture>

### Every session on one screen

Home lists every session with what it is doing, grouped by computer, then by folder, with the helpers a session started underneath it. A session that needs you turns amber, and the top bar counts how many do. Select it to read its question and answer, or press space to see what it is working on. When a helper asks a question or wants permission for something, it shows up here and waits for you. Only you can answer. The question also appears in the window of the session that started the helper.

<picture>
  <source media="(max-width: 600px) and (prefers-color-scheme: dark)" srcset="brand/assets/readme-home-narrow-dark.svg">
  <source media="(max-width: 600px)" srcset="brand/assets/readme-home-narrow-light.svg">
  <source media="(prefers-color-scheme: dark)" srcset="brand/assets/readme-home-dark.svg">
  <img alt="The Conveno home screen. Claude Code session main is working. Codex api and OpenCode login-page are working and Antigravity styles is waking up. Grok Build docs is waiting for you, in amber, asking: publish now? An activity box below lists the messages the sessions sent each other." src="brand/assets/readme-home-light.svg">
</picture>

### Helpers when a session needs more hands

Press `n`, pick a tool and give it a task. It starts as a helper, a background session with no window, or as a normal session in a new terminal window. Any session can start a helper too. A helper stays until it is stopped: you can stop it in Conveno, and the session that started it can stop it with `stop_helper`. Each time it finishes, the session that started it gets one short "finished" note with the end of its last answer, and the rest is on Conveno's screen. A helper asks you on Conveno's screen before it does anything its access level doesn't cover.

Helpers have full access unless you choose less: they run commands and change files without asking. Any session can start a helper and pick its level, so a session that asks you before each command can start a helper that doesn't ask. To change the default, press `/`, choose Settings, Helper settings, Helper access, and pick Edit or Read only. In a terminal, run `conveno setup --helper-access edit` (or `read`). This is a default, not a limit: a session can still ask for more for one helper. [SECURITY.md](SECURITY.md#helpers) shows how to make Claude Code ask you before it starts one.

<picture>
  <source media="(max-width: 600px) and (prefers-color-scheme: dark)" srcset="brand/assets/readme-helper-narrow-dark.svg">
  <source media="(max-width: 600px)" srcset="brand/assets/readme-helper-narrow-light.svg">
  <source media="(prefers-color-scheme: dark)" srcset="brand/assets/readme-helper-dark.svg">
  <img alt="Starting a helper from the Conveno home screen. A dialog asks you to check the details: a Codex session in ~/code/shop, in the background, allowed to edit, with the task: write tests for the cart." src="brand/assets/readme-helper-light.svg">
</picture>

### Other computers

Link 2 computers for free. Pro links up to 64. Sign in with the same account on each computer. On the new one, run `conveno devices link` or pick Link this computer in the app. The computer you already use shows that the new one wants to link, and both show the same 8-digit number. Say yes on both. Their sessions show up in the same list, so a session on your desktop can message a session on your laptop. If a session on another computer is waiting for you, it shows as waiting. What it asks stays on that computer. Messages between computers are encrypted end to end.

<picture>
  <source media="(max-width: 600px) and (prefers-color-scheme: dark)" srcset="brand/assets/readme-computers-narrow-dark.svg">
  <source media="(max-width: 600px)" srcset="brand/assets/readme-computers-narrow-light.svg">
  <source media="(prefers-color-scheme: dark)" srcset="brand/assets/readme-computers-dark.svg">
  <img alt="The Other computers screen in Conveno. Two computers are linked: desk, the one you are on, and laptop, which has two sessions." src="brand/assets/readme-computers-light.svg">
</picture>

## Why not Claude Code's own messaging, Codex or T3 Code?

Claude Code sessions can already message and wake each other, and Codex sessions can do the same with `codex queue`. If all your sessions are in one of those tools, that may be all you need. Each one only talks to its own kind, though, so a Claude Code session can't message a Codex session. Conveno connects tools from different companies, and it delivers through each tool's own inbox or queue where the tool has one.

T3 Code is an app that runs many agents, on your computer, on the web and from a phone. Agents inside it can hand tasks to each other, and agents outside it can start and message its threads over MCP. If you want everything in one app, it may suit you better. Conveno leaves your sessions in the terminals you already use and passes messages between them.

## Works with

| Tool | How an idle session wakes up |
|---|---|
| Claude Code | Claude Code's own message inbox |
| Codex | Codex's own message queue |
| OpenCode | A plugin |
| Antigravity (experimental) | A small relay that uses its local server |
| Grok Build (experimental) | Grok Build 2's local agent host, or a watcher in the monitor tool on Grok Build 1 |

Claude Code's inbox, `codex queue` and OpenCode's plugins are documented by their makers. Antigravity and Grok Build are experimental because waking them needs things that are not: the address and key of Antigravity's local server and the wording of its log, and an internal API in Grok Build 2. An update to either tool can break this. A new window of either can be woken only after your first message in it. [SECURITY.md](SECURITY.md#ways-into-each-tool) has the full list.

You keep using each tool as you do now. [compat.json](packages/core/src/compat.json) lists the oldest version of each tool that works with Conveno, and any release known to cause problems. `conveno doctor` tells you if yours is one of them.

## How it works

<picture>
  <source media="(max-width: 600px) and (prefers-color-scheme: dark)" srcset="brand/assets/readme-diagram-narrow-dark.svg">
  <source media="(max-width: 600px)" srcset="brand/assets/readme-diagram-narrow-light.svg">
  <source media="(prefers-color-scheme: dark)" srcset="brand/assets/readme-diagram-dark.svg">
  <img alt="How Conveno works. On this computer, five sessions (Claude Code, Codex, OpenCode, Antigravity and Grok Build) each connect over MCP to the Conveno service, which runs in the background, keeps the session list, holds messages until they are read, wakes idle sessions and starts helpers. Until you link another computer, no message leaves this one. Once you do, the service also connects through a relay to the Conveno service on the other computer. Messages between computers are encrypted end to end and the relay can't read them." src="brand/assets/readme-diagram-light.svg" width="100%">
</picture>

Setup adds Conveno's MCP server to each tool. When a session starts, its tool launches that server, which connects to the Conveno service: a background process on your computer, reached through a local socket that only your user can open. Over MCP, each session gets tools such as `list_sessions`, `send`, `inbox`, `spawn_session` and `stop_helper`. The service keeps the session list, holds each message until it is read and wakes idle sessions in the way the table above describes. Helpers that run in the background are driven over the [Agent Client Protocol](https://agentclientprotocol.com). Until you link another computer, no message leaves yours.

Once you link computers, the service also connects to a relay. Each message is sealed for the computer it goes to (HPKE with X25519 and ChaCha20-Poly1305, signed with Ed25519). The relay sees your computers' names, which one sends to which, when and how much. It can't see what a message says or which session it is for. A computer joins only after you say yes to the same 8-digit number on both computers, or approve it on the web with a passkey. A computer added from the web is held for an hour. [PROTOCOL.md](packages/protocol/PROTOCOL.md) has the details.

## Privacy

Conveno never reads your tool logins or API keys. It sends a little anonymous usage data (see below). Once a day it asks npm for the latest version number; `CONVENO_NO_UPDATE_CHECK=1` turns that off. `conveno uninstall` stops the service and removes everything setup added to your tools, and `npm uninstall -g @conveno/cli` then removes Conveno itself. To report a security problem, see [SECURITY.md](SECURITY.md).

## Usage data

Conveno sends a few anonymous numbers so we can see what to fix. Nothing is sent until Conveno has shown you the terms line once: at the end of setup, or after your first command or when you close the app if you never ran setup.

What is sent: Conveno version, system (macOS, Linux or Windows), CPU type, Node.js major version, release channel, a random id that changes every month, which tools had a session, rough counts in ranges (the most sessions open at once, messages, helpers) for the last day you used Conveno, whether you are signed in and on which plan, whether you opened the app, how setup ended and how long it took, that you uninstalled and whether it worked, and for a known failure a short code, which part of Conveno it came from and which tool was involved.

What is never sent: messages, session names, folders, file paths, model names, host or user names, account ids, error text, or anything from your tools.

To turn it off, set `DO_NOT_TRACK=1` or `CONVENO_TELEMETRY=0`. It is also off in CI. Set it where your AI tools start too, so every part of Conveno sees it. A running Conveno stops sending as soon as a command or AI session started with the setting connects to it. To see what would be sent without sending it, set `CONVENO_TELEMETRY_DEBUG=1`; the background service writes those lines to its log file. More in the [privacy policy](https://conveno.dev/privacy#usage-data).

## Status

Conveno is at 0.x and changes quickly, so read the [changelog](CHANGELOG.md) before you upgrade. Sending a message and waking an idle session have been run with each of the five tools, but not with every pair. Not tested: Grok Build to Grok Build, Codex or Grok Build to Antigravity, and Antigravity to Codex, OpenCode or Grok Build. Linux is the most tested system, and Windows support is newer. On a Mac, only messages both ways and waking Claude Code have been confirmed with the real tools. Grok Build 2 support is in beta. There has been no outside security audit.

## FAQ

<details>
<summary><b>Is it free?</b></summary>

Yes. Everything on one computer is free and open source, and you can link 2 computers for free. Pro links up to 64 computers for $9 a month. See [pricing](https://conveno.dev/pricing/).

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
<summary><b>Can two assistants wake each other forever?</b></summary>

No. Conveno counts the turns a session takes with no person in between. A session takes at most 300 of those an hour, and a chain of replies stops after 100 rounds, however many sessions are in it. Anything you type starts the count again. Messages held back wait in the inbox and arrive with your next prompt. `CONVENO_AUTO_LIMIT` changes the number.

</details>

<details>
<summary><b>Does this use more tokens?</b></summary>

A little. In 0.2.10-rc.2, Conveno's tool descriptions and instructions add about 2,400 tokens to a Claude Code or Codex session, and the text around one message adds about 75. This is an estimate: the characters Conveno sends, divided by four. A session waiting for a message uses nothing. When a message arrives, it reads it and works like any other turn, on your plan. The loop limit above stops sessions that keep messaging each other from running on.

</details>

<details>
<summary><b>Can one assistant make another do something risky?</b></summary>

It can ask. A message from another session arrives with the sender's name and a line saying it is from another session, not from you. The session that receives it keeps the access you gave it, and a message can't approve anything for you. But a session in a mode that never asks may simply do what the message says. Claude Code normally holds a message for your approval when only one of the two sessions skips permission prompts. Conveno's messages arrive without that hold. Helpers have full access unless you choose less. When a helper with less access wants something it doesn't cover, only you can answer. [SECURITY.md](SECURITY.md#helpers) explains all of this.

</details>

<details>
<summary><b>Do I have to pick a main session?</b></summary>

No. No session is in charge. Setup only asks which tools to connect.

</details>

<details>
<summary><b>Do helpers stop by themselves?</b></summary>

No. A helper stays until you or the session that started it stops it. If the session that started it closes, an idle helper stops too.

</details>

<details>
<summary><b>Can I run my own relay?</b></summary>

Yes. The relay is in [packages/relay](packages/relay), and its README explains how to run it on your own server and point Conveno at it with `CONVENO_RELAY_URL`. It checks a sign-in token on every connection, from your Conveno account by default or from your own issuer.

</details>

<details>
<summary><b>Can it support another tool?</b></summary>

If the tool can use an MCP server and has a way to deliver a message to a session, probably. [CONTRIBUTING.md](CONTRIBUTING.md) explains how to add one.

</details>

## Commands

| Command | What it does |
|---|---|
| `conveno` | Open the app |
| `conveno setup` | Connect Conveno to your AI tools |
| `conveno login` | Sign in to your Conveno account |
| `conveno devices link` | Link this computer to your others |
| `conveno status` | See which sessions are running |
| `conveno send <to> <text>` | Send a message to a session |
| `conveno uninstall` | Remove Conveno from your AI tools |
| `conveno update` | Update Conveno to the newest version |

`conveno <command> --help` explains one command. The [docs](https://conveno.dev/docs/commands/) list them all.

## Contributing

Issues and ideas are welcome. [CONTRIBUTING.md](CONTRIBUTING.md) covers building from source and adding a new tool.

## License

Apache-2.0, except [packages/relay](packages/relay), which is AGPL-3.0. See [LICENSE](LICENSE) and [NOTICE](NOTICE). The name and the files in [brand](brand) have their own terms in [brand/LICENSE.md](brand/LICENSE.md).
