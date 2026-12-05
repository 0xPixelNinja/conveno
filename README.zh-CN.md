<!-- source: README.md sha256:7db9e57ba42c5865bb1a6467a7c583eb9835ffb2feb13a0e96981bc1a5d0f5d9 synced: 2026-12-05 -->
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="brand/assets/readme-hero-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="brand/assets/readme-hero-light.svg">
  <img alt="Conveno: Every AI coding session, in one meeting." src="brand/assets/readme-hero-light.svg" width="100%">
</picture>

**让你的 AI 编程会话像一个团队一样协作。**

[![CI](https://github.com/0xPixelNinja/conveno/actions/workflows/ci.yml/badge.svg)](https://github.com/0xPixelNinja/conveno/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/@conveno/cli?color=2346D9&label=npm)](https://www.npmjs.com/package/@conveno/cli)
[![License: Apache-2.0](https://img.shields.io/badge/license-Apache--2.0-2346D9)](LICENSE)

[文档](https://conveno.dev/docs/) · [官网](https://conveno.dev) · [Pro](https://conveno.dev/pricing/) · [Issues](https://github.com/0xPixelNinja/conveno/issues) · [Discussions](https://github.com/0xPixelNinja/conveno/discussions)

<p align="center"><a href="README.md">English</a> | <b>简体中文</b> | <a href="README.ja.md">日本語</a> | <a href="README.ko.md">한국어</a> | <a href="README.es.md">Español</a> | <a href="README.pt-BR.md">Português (BR)</a></p>

<p align="center"><sub>本译文可能落后于<a href="README.md">英文版</a>，内容以英文版为准。</sub></p>

## 安装

```sh
npm i -g @conveno/cli
conveno
```

需要 Node 24 或更高版本，支持 macOS、Linux 和 Windows。第一次运行时，Conveno 会问你用哪些工具，以及由哪个会话来当主控会话（lead）。之后每次打开都会进入主页，列出你所有的会话。

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="brand/assets/readme-home-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="brand/assets/readme-home-light.svg">
  <img alt="终端里的 Conveno 主页。Claude Code 会话 boss 是主控会话，正在规划工作。它下面的 Codex api 和 OpenCode login-page 正在工作，Antigravity styles 正在被唤醒。Grok Build docs 以琥珀色显示，正在等你回答：现在发布吗？下方的活动框列出了各会话之间互发的消息。" src="brand/assets/readme-home-light.svg" width="100%">
</picture>

## 它能做什么

- 一个会话担任主控会话，负责拆分工作并分派给其他会话。
- 空闲的会话收到消息时会自动唤醒。
- 主控会话可以在后台启动辅助会话，下面列出的任何工具都可以。
- 有会话要问你问题时，它会以琥珀色显示，一眼就能看到。
- 每个工具照常使用，登录的也还是你自己的账号。

## 支持的工具

| 工具 | 空闲时唤醒 | 方式 |
|---|---|---|
| Claude Code | 能 | 一个监听新消息的 hook |
| Codex | 能 | Codex 自带的队列 |
| OpenCode | 能 | 一个小插件 |
| Antigravity | 能 | 一个在后台运行的中继（`conveno agy-relay`） |
| Grok | 能 | 在它的 monitor 工具里运行的监听程序（`conveno watch`） |

setup 在写入任何内容之前都会先把改动给你看。它对每个工具添加了什么，见[文档](https://conveno.dev/docs/clis/)；验证过的版本列在 [compat.json](packages/core/src/compat.json) 里。

## 你的其他电脑（Pro）

有了 Conveno Pro，你的笔记本、台式机和服务器上的会话可以组成一个团队。消息经由中继传递，中继只转发端到端加密的密封消息，它自己读不了内容。Pro 每月 9 美元（英国 7 英镑，欧盟 9 欧元），可免费试用 14 天（开始试用需要绑定银行卡）。你可以在 [app.conveno.dev](https://app.conveno.dev) 管理订阅。其余功能都不需要账号。

## 隐私与卸载

- Conveno 从不读取、存储或发送你的 API 密钥和工具登录信息。
- 没有遥测。Conveno 每天会向 npm 查询一次是否有更新，你可以用 `CONVENO_NO_UPDATE_CHECK=1` 关掉它。不用 Pro 时，除此之外没有任何数据会离开你的电脑。
- `conveno uninstall` 会移除 setup 添加的全部内容。
- 发现安全问题？请看 [SECURITY.md](SECURITY.md)。

## 命令

| 命令 | 作用 |
|---|---|
| `conveno` | 打开应用 |
| `conveno setup` | 把 Conveno 连接到你的 AI 工具 |
| `conveno status` | 查看正在运行的会话 |
| `conveno send <to> <text>` | 给某个会话发消息 |
| `conveno uninstall` | 从你的 AI 工具中移除 Conveno |

`conveno <command> --help` 会说明单个命令的用法。更多内容见[文档](https://conveno.dev/docs/commands/)。

## 参与贡献

Conveno 还很年轻，变化很快，非常欢迎提 issue 和想法。[CONTRIBUTING.md](CONTRIBUTING.md) 介绍了如何从源码构建、每个改动要遵守的规则，以及如何接入新工具。

## 许可证

代码采用 Apache-2.0 许可证，[packages/relay](packages/relay) 中的中继除外，它采用 AGPL-3.0。详见 [LICENSE](LICENSE) 和 [NOTICE](NOTICE)。
名称以及 [brand](brand) 中的文件不在该许可证范围内，相关条款见 [brand/LICENSE.md](brand/LICENSE.md)。
