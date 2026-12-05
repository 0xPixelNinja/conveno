<picture>
  <source media="(prefers-color-scheme: dark)" srcset="brand/assets/readme-hero-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="brand/assets/readme-hero-light.svg">
  <img alt="Conveno: Every AI coding session, in one meeting." src="brand/assets/readme-hero-light.svg" width="100%">
</picture>

**Your AI coding sessions, working as one team.**

[![CI](https://github.com/0xPixelNinja/conveno/actions/workflows/ci.yml/badge.svg)](https://github.com/0xPixelNinja/conveno/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/@conveno/cli?color=2346D9&label=npm)](https://www.npmjs.com/package/@conveno/cli)
[![License: Apache-2.0](https://img.shields.io/badge/license-Apache--2.0-2346D9)](LICENSE)

[Docs](https://conveno.dev/docs/) · [Website](https://conveno.dev) · [Pro](https://conveno.dev/pricing/) · [Issues](https://github.com/0xPixelNinja/conveno/issues) · [Discussions](https://github.com/0xPixelNinja/conveno/discussions)

<p align="center"><b>English</b> | <a href="README.zh-CN.md">简体中文</a> | <a href="README.ja.md">日本語</a> | <a href="README.ko.md">한국어</a> | <a href="README.es.md">Español</a> | <a href="README.pt-BR.md">Português (BR)</a></p>

## Install

```sh
npm i -g @conveno/cli
conveno
```

Needs Node 24 or later, on macOS, Linux or Windows. The first time, Conveno asks which tools you use and which session should lead. After that it opens on a home screen with all your sessions.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="brand/assets/readme-home-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="brand/assets/readme-home-light.svg">
  <img alt="The Conveno home screen in a terminal. Claude Code session boss is the lead and is planning the work. Under it, Codex api and OpenCode login-page are working and Antigravity styles is waking up. Grok Build docs is waiting for you, in amber, asking: publish now? An activity box below lists the messages the sessions sent each other." src="brand/assets/readme-home-light.svg" width="100%">
</picture>

## What it does

- One session is the lead. It splits up the work and hands it to the others.
- Idle sessions wake up on their own when a message arrives.
- The lead can start helper sessions in the background, in any of the tools below.
- When a session has a question for you, it shows in amber so you spot it.
- You keep using each tool the way you do today, with your own login.

## Works with

| Tool | Wakes when idle | How |
|---|---|---|
| Claude Code | Yes | A hook that listens for new messages |
| Codex | Yes | Codex's own queue |
| OpenCode | Yes | A small plugin |
| Antigravity | Yes | A relay running in the background (`conveno agy-relay`) |
| Grok | Yes | A watcher in its monitor tool (`conveno watch`) |

Setup shows every change before it writes anything. The [docs](https://conveno.dev/docs/clis/) list what it adds to each tool, and [compat.json](packages/core/src/compat.json) lists the versions it was checked against.

## Your other computers (Pro)

With Conveno Pro, sessions on your laptop, desktop and servers work as one team. Messages travel through a relay that only carries sealed, end-to-end encrypted messages it can't read. Pro is $9 a month (£7 in the UK, €9 in the EU) with a 14-day free trial (a card is needed to start). You manage it at [app.conveno.dev](https://app.conveno.dev). Everything else works without an account.

## Privacy and removal

- Conveno never reads, stores or sends your API keys or tool logins.
- No telemetry. Conveno checks npm for updates once a day, and you can turn that off with `CONVENO_NO_UPDATE_CHECK=1`. Without Pro, nothing else leaves your computer.
- `conveno uninstall` removes everything setup added.
- Found a security problem? See [SECURITY.md](SECURITY.md).

## Commands

| Command | What it does |
|---|---|
| `conveno` | Open the app |
| `conveno setup` | Connect Conveno to your AI tools |
| `conveno status` | See which sessions are running |
| `conveno send <to> <text>` | Send a message to a session |
| `conveno uninstall` | Remove Conveno from your AI tools |

`conveno <command> --help` explains one command. More in the [docs](https://conveno.dev/docs/commands/).

## Contributing

Conveno is young and changes quickly, so issues and ideas are very welcome. [CONTRIBUTING.md](CONTRIBUTING.md) covers building from source, the rules every change follows and how to add a new tool.

## License

The code is Apache-2.0, except the relay in [packages/relay](packages/relay), which is AGPL-3.0. See [LICENSE](LICENSE) and [NOTICE](NOTICE).
The name and the files in [brand](brand) are not covered by that license; their terms are in [brand/LICENSE.md](brand/LICENSE.md).
