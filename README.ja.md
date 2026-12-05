<!-- source: README.md sha256:cff614c0cd27a2318ff8a7cbc22553658e524cb95e211d21fcb1b38e8797c3dc synced: 2026-12-05 -->
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="brand/assets/lockup-horizontal-dark.svg">
  <img alt="Conveno" src="brand/assets/lockup-horizontal-light.svg" height="56">
</picture>

Conveno は、AI コーディングのセッション同士がメッセージを送り合えるようにします。1 つのセッションが指揮を執って作業を割り振り、ほかのセッションは待機中でも作業を受け取り、判断が必要なときはあなたに尋ねます。

[![CI](https://github.com/0xPixelNinja/conveno/actions/workflows/ci.yml/badge.svg)](https://github.com/0xPixelNinja/conveno/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/@conveno/cli?color=2346D9&label=npm)](https://www.npmjs.com/package/@conveno/cli)
[![License: Apache-2.0](https://img.shields.io/badge/license-Apache--2.0-2346D9)](LICENSE)

[Docs](https://conveno.dev/docs/) · [Website](https://conveno.dev) · [Discussions](https://github.com/0xPixelNinja/conveno/discussions)

[English](README.md) · [简体中文](README.zh-CN.md) · **日本語** · [한국어](README.ko.md) · [Español](README.es.md) · [Português (BR)](README.pt-BR.md)

<picture>
  <source media="(max-width: 600px) and (prefers-color-scheme: dark)" srcset="brand/assets/readme-demo-narrow-dark.svg">
  <source media="(max-width: 600px)" srcset="brand/assets/readme-demo-narrow-light.svg">
  <source media="(prefers-color-scheme: dark)" srcset="brand/assets/readme-demo-dark.svg">
  <img alt="Conveno のホーム画面の録画。リーダーの Claude Code セッションが Codex、OpenCode、Antigravity、Grok Build のセッションにタスクを送り、それぞれが目を覚まして作業を始めます。Grok Build のセッションが琥珀色に変わり、「今すぐ公開しますか」と尋ねます。それを選んで「はい、公開して」と答えると、作業に戻ります。" src="brand/assets/readme-demo-light.svg" width="100%">
</picture>

## インストール

```sh
npm install -g @conveno/cli
conveno
```

Node 24 以降が必要です。macOS、Linux、Windows で動きます。初回の実行では、使っているツールと、どのセッションをリーダーにするかを尋ねられます。ツールの設定を変更する前には、対象のファイルを 1 つずつ表示して確認します。詳しくは[はじめに](https://conveno.dev/docs/getting-started/)をご覧ください。

## 対応ツール

| ツール | 待機中のセッションを起こす方法 |
|---|---|
| Claude Code | フック |
| Codex | `codex queue` |
| OpenCode | プラグイン |
| Antigravity | `conveno agy-relay`（会話の中で実行している間） |
| Grok Build | `conveno watch`（Grok のモニターで実行している間） |

各ツールは、これまでどおり自分のログインで使えます。リーダーは、これらのどのツールでも補助のセッションを起動できます。バックグラウンドでも、様子を見られるウィンドウでも構いません。動作確認したバージョンは [compat.json](packages/core/src/compat.json) にあります。

## 仕組み

各セッションは、あなたのコンピューター上で動く小さなサービスにつながり、サービスがメッセージを中継します。[Conveno Pro](https://conveno.dev/pricing/) を使うと、ほかのコンピューターのセッションも同じチームに加わります。コンピューター間のメッセージはエンドツーエンドで暗号化されるため、運んでいるリレーは内容を読めません。それ以外の機能はアカウントなしで使えます。

## プライバシー

Conveno にテレメトリはなく、ツールのログイン情報や API キーを読むこともありません。1 日に 1 回、npm に最新のバージョン番号を問い合わせます。`CONVENO_NO_UPDATE_CHECK=1` を設定すると止められます。`conveno uninstall` はサービスを停止し、セットアップがツールに追加したものをすべて削除します。セキュリティ上の問題を報告するには、[SECURITY.md](SECURITY.md) をご覧ください。

## コマンド

| コマンド | 内容 |
|---|---|
| `conveno` | アプリを開く |
| `conveno setup` | Conveno を AI ツールにつなぐ |
| `conveno status` | 動いているセッションを確認する |
| `conveno send <to> <text>` | セッションにメッセージを送る |
| `conveno uninstall` | AI ツールから Conveno を取り除く |

`conveno <command> --help` で各コマンドの説明を表示します。すべてのコマンドは[ドキュメント](https://conveno.dev/docs/commands/)にあります。

## コントリビュート

Issue やアイデアを歓迎します。ソースからのビルド方法と新しいツールの追加方法は、[CONTRIBUTING.md](CONTRIBUTING.md) にあります。

## ライセンス

Apache-2.0 です。ただし [packages/relay](packages/relay) は AGPL-3.0 です。[LICENSE](LICENSE) と [NOTICE](NOTICE) をご覧ください。名称と [brand](brand) 内のファイルには、[brand/LICENSE.md](brand/LICENSE.md) に定める別の条件があります。

これは[英語版 README](README.md) の翻訳です。内容が異なる場合は、英語版が正です。
