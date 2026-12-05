<picture>
  <source media="(prefers-color-scheme: dark)" srcset="brand/assets/readme-hero-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="brand/assets/readme-hero-light.svg">
  <img alt="Conveno: Every AI coding session, in one meeting." src="brand/assets/readme-hero-light.svg" width="100%">
</picture>

Conveno lets your AI coding sessions message each other, so one of them can hand out work to the rest.

[![CI](https://github.com/0xPixelNinja/conveno/actions/workflows/ci.yml/badge.svg)](https://github.com/0xPixelNinja/conveno/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/@conveno/cli?color=2346D9&label=npm)](https://www.npmjs.com/package/@conveno/cli)
[![License: Apache-2.0](https://img.shields.io/badge/license-Apache--2.0-2346D9)](LICENSE)

[Docs](https://conveno.dev/docs/) · [Website](https://conveno.dev) · [Discussions](https://github.com/0xPixelNinja/conveno/discussions)

<p align="center"><b>English</b> | <a href="README.zh-CN.md">简体中文</a> | <a href="README.ja.md">日本語</a> | <a href="README.ko.md">한국어</a> | <a href="README.es.md">Español</a> | <a href="README.pt-BR.md">Português (BR)</a></p>

## Install

```sh
npm i -g @conveno/cli
conveno
```

Needs Node 24 or later. Works on macOS, Linux and Windows.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="brand/assets/readme-home-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="brand/assets/readme-home-light.svg">
  <img alt="The Conveno home screen in a terminal, listing five sessions. The lead is planning, three are working, and one is waiting for an answer, shown in amber." src="brand/assets/readme-home-light.svg" width="100%">
</picture>

## How it works

One session leads. It splits up the work and sends it to the others. A session that is idle wakes up when a message arrives, and sends its answer back the same way. If a session needs you, it turns amber.

Works with Claude Code, Codex, OpenCode, Antigravity and Grok. You keep using each one as you do now.

## Across computers

[Conveno Pro](https://conveno.dev/pricing/) links sessions on your other computers. Messages are end-to-end encrypted.

## Privacy

No telemetry. Conveno never reads your API keys or logins, and the only thing it checks online is npm, for updates. `conveno uninstall` takes back every change setup made to your tools. To report a security issue, see [SECURITY.md](SECURITY.md).

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md).

## License

Apache-2.0, except [packages/relay](packages/relay), which is AGPL-3.0. The name and logo are not covered; see [brand/LICENSE.md](brand/LICENSE.md).
