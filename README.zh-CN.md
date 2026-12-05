<!-- source: README.md sha256:cff614c0cd27a2318ff8a7cbc22553658e524cb95e211d21fcb1b38e8797c3dc synced: 2026-12-05 -->
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="brand/assets/lockup-horizontal-dark.svg">
  <img alt="Conveno" src="brand/assets/lockup-horizontal-light.svg" height="56">
</picture>

Conveno 让你的 AI 编程会话互相发消息。一个会话负责牵头并分派任务，其他会话接手去做，即使它们正处于空闲状态；需要你拍板时，它们会来问你。

[![CI](https://github.com/0xPixelNinja/conveno/actions/workflows/ci.yml/badge.svg)](https://github.com/0xPixelNinja/conveno/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/@conveno/cli?color=2346D9&label=npm)](https://www.npmjs.com/package/@conveno/cli)
[![License: Apache-2.0](https://img.shields.io/badge/license-Apache--2.0-2346D9)](LICENSE)

[Docs](https://conveno.dev/docs/) · [Website](https://conveno.dev) · [Discussions](https://github.com/0xPixelNinja/conveno/discussions)

[English](README.md) · **简体中文** · [日本語](README.ja.md) · [한국어](README.ko.md) · [Español](README.es.md) · [Português (BR)](README.pt-BR.md)

<picture>
  <source media="(max-width: 600px) and (prefers-color-scheme: dark)" srcset="brand/assets/readme-demo-narrow-dark.svg">
  <source media="(max-width: 600px)" srcset="brand/assets/readme-demo-narrow-light.svg">
  <source media="(prefers-color-scheme: dark)" srcset="brand/assets/readme-demo-dark.svg">
  <img alt="Conveno 主界面的录屏。牵头的 Claude Code 会话向 Codex、OpenCode、Antigravity 和 Grok Build 会话分派任务，各个会话被唤醒并开始工作。Grok Build 会话变成琥珀色并提问：现在发布吗？你选中它，回答可以，发布，它便继续工作。" src="brand/assets/readme-demo-light.svg" width="100%">
</picture>

## 安装

```sh
npm install -g @conveno/cli
conveno
```

需要 Node 24 或更高版本，支持 macOS、Linux 和 Windows。首次运行时会询问你用哪些工具，以及由哪个会话牵头。修改任何工具的设置之前，它会列出每个文件并征求你的同意。详情见[快速开始](https://conveno.dev/docs/getting-started/)。

## 支持的工具

| 工具 | 空闲会话如何被唤醒 |
|---|---|
| Claude Code | 钩子（hook） |
| Codex | `codex queue` |
| OpenCode | 插件 |
| Antigravity | `conveno agy-relay`，在对话中运行时 |
| Grok Build | `conveno watch`，在 Grok 的监视器中运行时 |

你照常使用各个工具，用你自己的账号登录。牵头的会话还可以在上述任何工具中启动协助会话，可以在后台运行，也可以放在一个你能看到的窗口里。[compat.json](packages/core/src/compat.json) 列出了 Conveno 测试过的版本。

## 工作原理

每个会话都连接到你电脑上的一个小型服务，由它转发消息。使用 [Conveno Pro](https://conveno.dev/pricing/) 后，你其他电脑上的会话也能加入同一个团队。电脑之间的消息是端到端加密的，传递消息的中继无法读取内容。其余功能都不需要账号。

## 隐私

Conveno 没有遥测，也从不读取你的工具登录信息或 API 密钥。它每天会向 npm 查询一次最新版本号，设置 `CONVENO_NO_UPDATE_CHECK=1` 即可关闭。`conveno uninstall` 会停止服务，并移除 setup 添加到你的工具中的所有内容。要报告安全问题，请看 [SECURITY.md](SECURITY.md)。

## 命令

| 命令 | 作用 |
|---|---|
| `conveno` | 打开应用 |
| `conveno setup` | 将 Conveno 连接到你的 AI 工具 |
| `conveno status` | 查看哪些会话正在运行 |
| `conveno send <to> <text>` | 向某个会话发送消息 |
| `conveno uninstall` | 从你的 AI 工具中移除 Conveno |

`conveno <command> --help` 会说明单个命令。完整列表见[文档](https://conveno.dev/docs/commands/)。

## 参与贡献

欢迎提交 issue 和想法。[CONTRIBUTING.md](CONTRIBUTING.md) 介绍了如何从源码构建，以及如何添加新的工具。

## 许可证

Apache-2.0，但 [packages/relay](packages/relay) 采用 AGPL-3.0。详见 [LICENSE](LICENSE) 和 [NOTICE](NOTICE)。名称以及 [brand](brand) 中的文件另有条款，见 [brand/LICENSE.md](brand/LICENSE.md)。

本文是[英文 README](README.md) 的翻译。如有出入，以英文版为准。
