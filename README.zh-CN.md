<!-- source: README.md sha256:fd2e8b31aa4831a20050b226ad5fc20c9d8585efd15ec446665b106c85349e24 synced: 2026-12-26 -->
<picture>
  <source media="(max-width: 600px) and (prefers-color-scheme: dark)" srcset="brand/assets/readme-poster-narrow-dark.svg">
  <source media="(max-width: 600px)" srcset="brand/assets/readme-poster-narrow-light.svg">
  <source media="(prefers-color-scheme: dark)" srcset="brand/assets/readme-poster-dark.svg">
  <img alt="Conveno。不必再当传话人。你的 AI 编程会话会互相发消息。一个会话列表：Claude Code、Codex 和 OpenCode 正在工作；Antigravity 已唤醒；Grok Build 需要你。" src="brand/assets/readme-poster-light.svg" width="100%">
</picture>

<p align="center">不必再在 AI 编程会话之间复制粘贴消息。Conveno 让你的 Claude Code、Codex、OpenCode、Antigravity 和 Grok Build 会话互相发消息。一个会话可以给另一个会话发消息并唤醒它，只有它们需要你拿主意时，你才需要出面。</p>

<p align="center"><a href="https://github.com/0xPixelNinja/conveno/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/0xPixelNinja/conveno/actions/workflows/ci.yml/badge.svg"></a> <a href="https://www.npmjs.com/package/@conveno/cli"><img alt="npm" src="https://img.shields.io/npm/v/@conveno/cli?color=2346D9&label=npm"></a> <a href="packages/cli/package.json"><img alt="Node 24 或更高版本" src="https://img.shields.io/badge/node-24%2B-2346D9"></a> <a href="LICENSE"><img alt="License: Apache-2.0" src="https://img.shields.io/badge/license-Apache--2.0-2346D9"></a></p>

<p align="center"><a href="https://conveno.dev/docs/">Docs</a> · <a href="https://conveno.dev">Website</a> · <a href="https://conveno.dev/pricing/">Pricing</a> · <a href="CHANGELOG.md">Changelog</a> · <a href="https://github.com/0xPixelNinja/conveno/discussions">Discussions</a></p>

<p align="center"><a href="README.md">English</a> · <b>简体中文</b> · <a href="README.zh-TW.md">繁體中文</a> · <a href="README.ja.md">日本語</a> · <a href="README.ko.md">한국어</a> · <a href="README.de.md">Deutsch</a> · <a href="README.es.md">Español</a> · <a href="README.fr.md">Français</a> · <a href="README.id.md">Bahasa Indonesia</a> · <a href="README.it.md">Italiano</a> · <a href="README.pt-BR.md">Português (BR)</a> · <a href="README.ru.md">Русский</a></p>

<picture>
  <source media="(max-width: 600px) and (prefers-color-scheme: dark)" srcset="brand/assets/readme-demo-narrow-dark.svg">
  <source media="(max-width: 600px)" srcset="brand/assets/readme-demo-narrow-light.svg">
  <source media="(prefers-color-scheme: dark)" srcset="brand/assets/readme-demo-dark.svg">
  <img alt="Conveno 主界面的录屏。一个 Claude Code 会话向 Codex、OpenCode、Antigravity 和 Grok Build 会话发送消息，各个会话被唤醒并开始工作。Grok Build 会话变成琥珀色并提问：现在发布吗？你选中它，回答“是，发布”，它便继续工作。" src="brand/assets/readme-demo-light.svg" width="100%">
</picture>

## 安装

```sh
npm install -g @conveno/cli
conveno
```

需要 Node 24 或更高版本，支持 macOS、Linux 和 Windows。首次运行会带你完成设置。详情见[快速开始](https://conveno.dev/docs/getting-started/)。

要更新，运行 `conveno update`，或在 `conveno` 中按 `u`。手动更新时，先停止服务，安装确切的版本，再打开 `conveno` 或运行 `conveno setup` 以重新启动服务：

```sh
conveno daemon stop
npm install -g @conveno/cli@<version>
conveno
```

## 一个例子

你让 Claude Code 在午饭前修好失败的认证测试，再把登录页做完。它把测试交给一个 Codex 会话，把表单交给一个从早上起就一直空闲的 OpenCode 会话。两个会话都被唤醒并开工。Codex 做完后会回复，因为 Claude Code 让它这样做。负责写文档的 Grok Build 遇到一个只有你能回答的问题，所以它那一行变成琥珀色。活动日志读起来就像那场会议的纪要：

```text
10:27  Claude Code (main) → Codex (api) "fix the failing auth tests"
10:28  Claude Code (main) → OpenCode (login-page) "build the login form"
10:28  OpenCode (login-page) woke up
10:41  Codex (api) → Claude Code (main) "all three fixed, tests pass"
10:44  Grok Build (docs) is waiting for you: publish now?
```

你只回答了一个问题。没有人把内容从一个窗口复制到另一个窗口。

## 功能

### 会话之间互相发消息

一个会话可以给另一个会话发消息，无论在这台电脑还是另一台电脑，消息会唤醒对方。答复不会自动回来。会话需要答复时，就去问，对方会话再回复，就像 Claude Code 自己的会话那样。收到消息的会话会看到发送者的名字，以及一行说明：这条消息来自另一个会话，不是你。

### 设置时逐个列出每个文件

首次运行会询问你要连接哪些工具。然后它会逐个连接这些工具，并列出改动过的每个文件，每个文件都有备份。`conveno setup --dry-run` 以 diff 形式显示将要做的改动，不会写入任何内容；`conveno uninstall` 会把文件还原。

<picture>
  <source media="(max-width: 600px) and (prefers-color-scheme: dark)" srcset="brand/assets/readme-setup-narrow-dark.svg">
  <source media="(max-width: 600px)" srcset="brand/assets/readme-setup-narrow-light.svg">
  <source media="(prefers-color-scheme: dark)" srcset="brand/assets/readme-setup-dark.svg">
  <img alt="Conveno 首次运行时的设置界面。Claude Code、Codex 和 OpenCode 各显示一个对勾和“已连接”。下方的详情列出了每个工具被改动的所有文件，以及备份存放的位置。" src="brand/assets/readme-setup-light.svg">
</picture>

### 每个会话都在一个屏幕上

主界面列出每个会话及其正在做的事，先按电脑、再按文件夹分组，某个会话启动的协助会话排在它下面。需要你的会话会变成琥珀色，顶部栏会统计有几个。选中它即可查看问题并回答，也可以按空格键查看它在做什么。当协助会话提出问题，或想要获得某项操作的许可时，会显示在这里等你处理。只有你能回答。这个问题也会出现在启动该协助会话的会话窗口里。

<picture>
  <source media="(max-width: 600px) and (prefers-color-scheme: dark)" srcset="brand/assets/readme-home-narrow-dark.svg">
  <source media="(max-width: 600px)" srcset="brand/assets/readme-home-narrow-light.svg">
  <source media="(prefers-color-scheme: dark)" srcset="brand/assets/readme-home-dark.svg">
  <img alt="Conveno 主界面。Claude Code 会话 main 正在工作。Codex api 和 OpenCode login-page 正在工作，Antigravity styles 正在被唤醒。Grok Build docs 以琥珀色显示，正在等你，并问：现在发布吗？下方的活动框列出了各会话互相发送的消息。" src="brand/assets/readme-home-light.svg">
</picture>

### 会话人手不够时，叫协助会话

按 `n`，选一个工具，给它一个任务。它会作为协助会话启动，也就是没有窗口的后台会话；也可以作为普通会话在一个新的终端窗口里启动。任何会话也都可以启动协助会话。协助会话会一直运行，直到被停止：你可以在 Conveno 里停止它，启动它的会话也可以用 `stop_helper` 停止它。每次它完成工作，启动它的会话会收到一条简短的“已完成”通知，附上它最后一次回答的结尾，其余内容在 Conveno 的界面上。协助会话遇到超出其访问级别的操作，会先在 Conveno 的界面上询问你。

除非你选择更低的级别，否则协助会话拥有完全访问权限：运行命令、修改文件都不会询问。任何会话都可以启动协助会话并选择它的级别，所以一个每条命令都会问你的会话，也可以启动一个不询问的协助会话。要更改默认值，请按 `/`，依次选择 Settings、Helper settings、Helper access，再选 Edit 或 Read only。在终端里可以运行 `conveno setup --helper-access edit`（或 `read`）。这是默认值，不是上限：会话仍然可以为某个协助会话要求更高的权限。如何让 Claude Code 在启动前先问你，见 [SECURITY.md](SECURITY.md#helpers)。

<picture>
  <source media="(max-width: 600px) and (prefers-color-scheme: dark)" srcset="brand/assets/readme-helper-narrow-dark.svg">
  <source media="(max-width: 600px)" srcset="brand/assets/readme-helper-narrow-light.svg">
  <source media="(prefers-color-scheme: dark)" srcset="brand/assets/readme-helper-dark.svg">
  <img alt="在 Conveno 主界面启动协助会话。一个对话框请你核对详情：在 ~/code/shop 中的一个 Codex 会话，在后台运行，允许编辑，任务是：为购物车编写测试。" src="brand/assets/readme-helper-light.svg">
</picture>

### 其他电脑

2 台电脑可以免费关联。Pro 最多可关联 64 台。在每台电脑上用同一个账号登录。在新电脑上运行 `conveno devices link`，或在应用里选择关联这台电脑。你已在用的电脑会显示新电脑想要关联，两台电脑显示同一个 8 位数字。在两边都选是。它们的会话会出现在同一个列表里，所以桌面电脑上的会话可以给笔记本电脑上的会话发消息。如果另一台电脑上的某个会话在等你，它会显示为等待中，它的问题只保留在那台电脑上。电脑之间的消息是端到端加密的。

<picture>
  <source media="(max-width: 600px) and (prefers-color-scheme: dark)" srcset="brand/assets/readme-computers-narrow-dark.svg">
  <source media="(max-width: 600px)" srcset="brand/assets/readme-computers-narrow-light.svg">
  <source media="(prefers-color-scheme: dark)" srcset="brand/assets/readme-computers-dark.svg">
  <img alt="Conveno 中的“其他电脑”界面。已关联两台电脑：desk 是你正在使用的这台，laptop 有两个会话。" src="brand/assets/readme-computers-light.svg">
</picture>

## 为什么不用 Claude Code 自带的消息功能、Codex 或 T3 Code？

Claude Code 的会话本来就能互相发消息、互相唤醒，Codex 的会话也能用 `codex queue` 做到。如果你的会话都在其中一种工具里，这可能就够了。不过每种工具只能和同类对话，所以 Claude Code 会话没法给 Codex 会话发消息。Conveno 把不同公司的工具连在一起，并且在工具自带收件箱或队列的地方，通过它们自己的收件箱或队列投递消息。

T3 Code 是一个运行多个代理的应用，可以在电脑、网页和手机上使用。其中的代理可以互相交接任务，外部的代理也可以通过 MCP 启动它的线程并发消息。如果你想把一切放在一个应用里，它可能更适合你。Conveno 让你的会话留在你已经在用的终端里，并在它们之间传递消息。

## 支持的工具

| 工具 | 空闲会话如何被唤醒 |
|---|---|
| Claude Code | Claude Code 自带的消息收件箱 |
| Codex | Codex 自带的消息队列 |
| OpenCode | 插件 |
| Antigravity（实验性） | 使用其本地服务器的小型中继 |
| Grok Build（实验性） | Grok Build 2 的本地代理主机；在 Grok Build 1 上是监视工具中的观察程序 |

Claude Code 的收件箱、`codex queue` 和 OpenCode 的插件都有各自厂商的文档。Antigravity 和 Grok Build 标为实验性，因为唤醒它们要用到没有文档的东西：Antigravity 本地服务器的地址和密钥以及它日志的措辞，还有 Grok Build 2 的内部 API。其中任何一个工具更新后，都可能失效。这两个工具的新窗口，要等你在里面发出第一条消息之后才能被唤醒。完整列表见 [SECURITY.md](SECURITY.md#ways-into-each-tool)。

你照常使用各个工具即可。[compat.json](packages/core/src/compat.json) 列出了每个工具能配合 Conveno 使用的最低版本，以及已知有问题的版本。`conveno doctor` 会告诉你自己的版本是否在其中。

## 工作原理

<picture>
  <source media="(max-width: 600px) and (prefers-color-scheme: dark)" srcset="brand/assets/readme-diagram-narrow-dark.svg">
  <source media="(max-width: 600px)" srcset="brand/assets/readme-diagram-narrow-light.svg">
  <source media="(prefers-color-scheme: dark)" srcset="brand/assets/readme-diagram-dark.svg">
  <img alt="Conveno 的工作原理。在这台电脑上，五个会话（Claude Code、Codex、OpenCode、Antigravity 和 Grok Build）各自通过 MCP 连接到 Conveno 服务。该服务在后台运行，保存会话列表，在消息被读取前保留消息，唤醒空闲会话并启动协助会话。在你关联另一台电脑之前，没有任何消息离开这台电脑。关联之后，该服务还会通过中继连接到另一台电脑上的 Conveno 服务。电脑之间的消息是端到端加密的，中继无法读取。" src="brand/assets/readme-diagram-light.svg" width="100%">
</picture>

设置会把 Conveno 的 MCP 服务器添加到每个工具中。会话启动时，它的工具会启动这个服务器，服务器再连接到 Conveno 服务。Conveno 服务是你电脑上的一个后台进程，通过只有你的用户才能打开的本地套接字访问。每个会话通过 MCP 获得 `list_sessions`、`send`、`inbox`、`spawn_session` 和 `stop_helper` 等工具。该服务保存会话列表，在消息被读取前一直保留，并按上表所述的方式唤醒空闲会话。在后台运行的协助会话通过 [Agent Client Protocol](https://agentclientprotocol.com) 驱动。在你关联另一台电脑之前，没有任何消息离开你的电脑。

关联电脑之后，服务还会连接到中继。每条消息都会为目标电脑加密封装（HPKE，使用 X25519 和 ChaCha20-Poly1305，并用 Ed25519 签名）。中继能看到你的电脑名称、哪台电脑发给哪台电脑、何时发送、数据量多大，但看不到消息的内容，也看不到消息发给哪个会话。只有当你在两台电脑上都对同一个 8 位数字选择是，或在网页上用通行密钥批准之后，这台电脑才会加入。从网页添加的电脑会被暂缓一小时。详情见 [PROTOCOL.md](packages/protocol/PROTOCOL.md)。

## 隐私

Conveno 从不读取你的工具登录信息或 API 密钥。它会发送少量匿名使用数据（见下文）。它每天会向 npm 查询一次最新版本号，设置 `CONVENO_NO_UPDATE_CHECK=1` 即可关闭。`conveno uninstall` 会停止服务，并移除 setup 添加到你的工具中的所有内容，之后再用 `npm uninstall -g @conveno/cli` 就能移除 Conveno 本身。要报告安全问题，请看 [SECURITY.md](SECURITY.md)。

## 使用数据

Conveno 会发送几个匿名数字，好让我们知道该修什么。在 Conveno 向你显示过一次条款说明之前，不会发送任何内容。这行说明会在 setup 结束时显示；如果你从没运行过 setup，则在你第一次运行命令之后或关闭应用时显示。

会发送的内容：Conveno 版本、系统（macOS、Linux 或 Windows）、CPU 类型、Node.js 主版本号、发布渠道、一个每月更换的随机 ID、哪些工具有过会话、你最近一次使用 Conveno 那天的大致数量区间（同时打开的会话数最大值、消息、协助会话）、你是否已登录以及使用哪个方案、你是否打开过应用、setup 的结束方式和耗时、你已卸载以及卸载是否成功，以及遇到已知故障时的一个简短代码、它来自 Conveno 的哪个部分、涉及哪个工具。

从不发送的内容：消息、会话名称、文件夹、文件路径、模型名称、主机名或用户名、账户 ID、错误文本，以及来自你的工具的任何内容。

要关闭它，请设置 `DO_NOT_TRACK=1` 或 `CONVENO_TELEMETRY=0`。在 CI 中它也是关闭的。请在启动 AI 工具的环境里也设置它，让 Conveno 的每个部分都能读到。正在运行的 Conveno 一旦有带着这个设置启动的命令或 AI 会话连上来，就会停止发送。想看会发送什么而不真正发送，请设置 `CONVENO_TELEMETRY_DEBUG=1`；后台服务会把这些内容写入它的日志文件。详见[隐私政策](https://conveno.dev/privacy#usage-data)。

## 状态

Conveno 处于 0.x 阶段，变化很快，升级前请先阅读[更新日志](CHANGELOG.md)。发送消息和唤醒空闲会话在五个工具上都运行过，但并非每种组合都测试过。未测试的有：Grok Build 到 Grok Build，Codex 或 Grok Build 到 Antigravity，以及 Antigravity 到 Codex、OpenCode 或 Grok Build。Linux 是测试最多的系统，Windows 的支持较新。在 Mac 上，用真实工具只确认了双向消息和唤醒 Claude Code。Grok Build 2 的支持目前是 beta。尚未经过外部安全审计。

## 常见问题

<details>
<summary><b>免费吗？</b></summary>

是的。一台电脑上的所有功能都免费且开源，还可以免费关联 2 台电脑。Pro 最多可以关联 64 台电脑，每月 $9。见[价格](https://conveno.dev/pricing/)。

</details>

<details>
<summary><b>需要账号吗？</b></summary>

不需要。在一台电脑上，所有功能都无需登录。只有关联电脑时才需要登录。

</details>

<details>
<summary><b>会消耗我的 API 额度吗？</b></summary>

Conveno 自己不调用任何模型，也没有 API 密钥。每个会话都在各自的工具里运行，使用你现有的套餐或密钥，和现在一样。会话读取的消息和其他提示词一样，计入该会话的用量；协助会话使用它所运行的那个工具的套餐。

</details>

<details>
<summary><b>两个会话会无限互相唤醒吗？</b></summary>

不会。Conveno 会统计一个会话在没有人介入的情况下连续进行的轮次。每个会话每小时最多 300 轮，一串回复无论涉及多少会话，都会在 100 轮后停止。只要你输入任何内容，计数就会重新开始。被拦下的消息会留在收件箱里，在你下一次输入时送达。`CONVENO_AUTO_LIMIT` 可以修改这个数字。

</details>

<details>
<summary><b>这会消耗更多 token 吗？</b></summary>

会多一点。在 0.2.10-rc.2 中，Conveno 的工具描述和说明会给一个 Claude Code 或 Codex 会话增加约 2,400 个 token，每条消息外围的文字约 75 个。这是估算值：Conveno 发送的字符数除以四。等待消息的会话不消耗任何东西。消息到达后，它会读取消息并像其他任何一轮一样工作，计入你的套餐。上面说的循环上限会防止会话之间一直互相发消息下去。

</details>

<details>
<summary><b>一个会话能让另一个会话做危险的事吗？</b></summary>

它可以提出要求。来自其他会话的消息会带上发送者的名字，以及一行说明：它来自另一个会话，不是你。收到消息的会话保持你给它的访问权限，消息也不能替你批准任何事。但处于从不询问模式的会话，可能会直接照消息去做。通常，当两个会话中只有一个跳过权限提示时，Claude Code 会先扣住消息，等你批准。Conveno 的消息送达时没有这一步。除非你选择更低的级别，否则协助会话拥有完全访问权限。当权限较低的协助会话想做超出级别的事时，只有你能回答。详情见 [SECURITY.md](SECURITY.md#helpers)。

</details>

<details>
<summary><b>必须选一个主会话吗？</b></summary>

不用。没有哪个会话说了算。设置时只会问你要连接哪些工具。

</details>

<details>
<summary><b>协助会话会自己停下来吗？</b></summary>

不会。协助会话会一直运行，直到你或启动它的会话停止它。如果启动它的会话关闭了，空闲的协助会话也会停止。

</details>

<details>
<summary><b>可以自己运行中继吗？</b></summary>

可以。中继在 [packages/relay](packages/relay) 中，它的 README 说明了如何在自己的服务器上运行，并用 `CONVENO_RELAY_URL` 让 Conveno 指向它。每次连接，它都会校验登录令牌，令牌默认来自你的 Conveno 账号，也可以来自你自己的签发方。

</details>

<details>
<summary><b>能支持其他工具吗？</b></summary>

如果该工具能使用 MCP 服务器，并且有办法把消息送达某个会话，大概率可以。[CONTRIBUTING.md](CONTRIBUTING.md) 说明了如何添加。

</details>

## 命令

| 命令 | 作用 |
|---|---|
| `conveno` | 打开应用 |
| `conveno setup` | 把 Conveno 连接到你的 AI 工具 |
| `conveno login` | 登录你的 Conveno 账号 |
| `conveno devices link` | 将这台电脑与你的其他电脑关联 |
| `conveno status` | 查看哪些会话正在运行 |
| `conveno send <to> <text>` | 向某个会话发送消息 |
| `conveno uninstall` | 从你的 AI 工具中移除 Conveno |
| `conveno update` | 把 Conveno 更新到最新版本 |

`conveno <command> --help` 会说明单个命令。完整列表见[文档](https://conveno.dev/docs/commands/)。

## 参与贡献

欢迎提 issue 和想法。[CONTRIBUTING.md](CONTRIBUTING.md) 介绍了如何从源码构建，以及如何添加新工具。

## 许可证

Apache-2.0，但 [packages/relay](packages/relay) 采用 AGPL-3.0。见 [LICENSE](LICENSE) 和 [NOTICE](NOTICE)。名称以及 [brand](brand) 中的文件另有条款，见 [brand/LICENSE.md](brand/LICENSE.md)。

本文是[英文 README](README.md) 的翻译。如有出入，以英文版为准。
