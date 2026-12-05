<picture>
  <source media="(prefers-color-scheme: dark)" srcset="brand/assets/lockup-horizontal-dark.svg">
  <img alt="Conveno" src="brand/assets/lockup-horizontal-light.svg" height="56">
</picture>

Conveno lets your AI coding sessions message each other. One session leads and hands out the work. The others pick it up, even when they are sitting idle, and ask you when they need a decision.

[![CI](https://github.com/0xPixelNinja/conveno/actions/workflows/ci.yml/badge.svg)](https://github.com/0xPixelNinja/conveno/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/@conveno/cli?color=2346D9&label=npm)](https://www.npmjs.com/package/@conveno/cli)
[![License: Apache-2.0](https://img.shields.io/badge/license-Apache--2.0-2346D9)](LICENSE)

[Docs](https://conveno.dev/docs/) · [Website](https://conveno.dev) · [Discussions](https://github.com/0xPixelNinja/conveno/discussions)

**English** · [简体中文](README.zh-CN.md) · [日本語](README.ja.md) · [한국어](README.ko.md) · [Español](README.es.md) · [Português (BR)](README.pt-BR.md)

<picture>
  <source media="(max-width: 600px) and (prefers-color-scheme: dark)" srcset="brand/assets/readme-demo-narrow-dark.svg">
  <source media="(max-width: 600px)" srcset="brand/assets/readme-demo-narrow-light.svg">
  <source media="(prefers-color-scheme: dark)" srcset="brand/assets/readme-demo-dark.svg">
  <img alt="A recording of the Conveno home screen. The lead, a Claude Code session, sends tasks to Codex, OpenCode, Antigravity and Grok Build sessions, and each one wakes up and starts working. The Grok Build session turns amber and asks: publish now? You select it, answer yes, publish it, and it gets back to work." src="brand/assets/readme-demo-light.svg" width="100%">
</picture>

## Install

```sh
npm install -g @conveno/cli
conveno
```

You need Node 24 or later, on macOS, Linux or Windows. The first run asks which tools you use and which session should lead. Before it changes a tool's settings, it shows you each file and asks. [Getting started](https://conveno.dev/docs/getting-started/) has the details.

## Works with

| Tool | How an idle session wakes up |
|---|---|
| Claude Code | A hook |
| Codex | `codex queue` |
| OpenCode | A plugin |
| Antigravity | `conveno agy-relay`, while it runs in the conversation |
| Grok Build | `conveno watch`, while it runs in Grok's monitor |

You keep using each tool as you do now, with your own login. The lead can also start helper sessions in any of these tools, in the background or in a window you can watch. [compat.json](packages/core/src/compat.json) lists the versions Conveno was tested with.

## How it works

Each session connects to a small service on your computer, and the service passes the messages along. With [Conveno Pro](https://conveno.dev/pricing/), sessions on your other computers join the same team. Messages between computers are encrypted end to end, so the relay that carries them can't read them. Everything else works without an account.

## Privacy

Conveno has no telemetry and never reads your tool logins or API keys. Once a day it asks npm for the latest version number; `CONVENO_NO_UPDATE_CHECK=1` turns that off. `conveno uninstall` stops the service and removes everything setup added to your tools. To report a security problem, see [SECURITY.md](SECURITY.md).

## Commands

| Command | What it does |
|---|---|
| `conveno` | Open the app |
| `conveno setup` | Connect Conveno to your AI tools |
| `conveno status` | See which sessions are running |
| `conveno send <to> <text>` | Send a message to a session |
| `conveno uninstall` | Remove Conveno from your AI tools |

`conveno <command> --help` explains one command. The [docs](https://conveno.dev/docs/commands/) list them all.

## Contributing

Issues and ideas are welcome. [CONTRIBUTING.md](CONTRIBUTING.md) covers building from source and adding a new tool.

## License

Apache-2.0, except [packages/relay](packages/relay), which is AGPL-3.0. See [LICENSE](LICENSE) and [NOTICE](NOTICE). The name and the files in [brand](brand) have their own terms in [brand/LICENSE.md](brand/LICENSE.md).
