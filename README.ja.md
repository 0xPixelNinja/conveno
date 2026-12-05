<!-- source: README.md sha256:7db9e57ba42c5865bb1a6467a7c583eb9835ffb2feb13a0e96981bc1a5d0f5d9 synced: 2026-12-05 -->
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="brand/assets/readme-hero-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="brand/assets/readme-hero-light.svg">
  <img alt="Conveno: Every AI coding session, in one meeting." src="brand/assets/readme-hero-light.svg" width="100%">
</picture>

**あなたの AI コーディングセッションを、ひとつのチームに。**

[![CI](https://github.com/0xPixelNinja/conveno/actions/workflows/ci.yml/badge.svg)](https://github.com/0xPixelNinja/conveno/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/@conveno/cli?color=2346D9&label=npm)](https://www.npmjs.com/package/@conveno/cli)
[![License: Apache-2.0](https://img.shields.io/badge/license-Apache--2.0-2346D9)](LICENSE)

[ドキュメント](https://conveno.dev/docs/) · [Web サイト](https://conveno.dev) · [Pro](https://conveno.dev/pricing/) · [Issues](https://github.com/0xPixelNinja/conveno/issues) · [Discussions](https://github.com/0xPixelNinja/conveno/discussions)

<p align="center"><a href="README.md">English</a> | <a href="README.zh-CN.md">简体中文</a> | <b>日本語</b> | <a href="README.ko.md">한국어</a> | <a href="README.es.md">Español</a> | <a href="README.pt-BR.md">Português (BR)</a></p>

<p align="center"><sub>この翻訳は<a href="README.md">英語版</a>より古い場合があります。内容は英語版が正です。</sub></p>

## インストール

```sh
npm i -g @conveno/cli
conveno
```

Node 24 以降が必要です。macOS、Linux、Windows で動きます。初回は、使っているツールと、どのセッションをリーダー（lead）にするかを聞かれます。その後は、すべてのセッションが並ぶホーム画面が開きます。

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="brand/assets/readme-home-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="brand/assets/readme-home-light.svg">
  <img alt="ターミナルに表示された Conveno のホーム画面。Claude Code のセッション boss がリーダーで、作業の段取りをしています。その下で Codex の api と OpenCode の login-page が作業中、Antigravity の styles が起きようとしています。Grok Build の docs はアンバー色で表示され、「今すぐ公開しますか？」とあなたの返事を待っています。下のアクティビティ欄には、セッション同士が送り合ったメッセージが並んでいます。" src="brand/assets/readme-home-light.svg" width="100%">
</picture>

## できること

- ひとつのセッションがリーダーになり、作業を分けてほかのセッションに渡します。
- 待機中のセッションは、メッセージが届くと自動で起きて動き出します。
- リーダーは、下の表にあるどのツールでも、補助のセッションをバックグラウンドで起動できます。
- あなたへの質問があるセッションはアンバー色で表示されるので、すぐに気づけます。
- 各ツールはいつもどおりに、あなた自身のログインのまま使えます。

## 対応ツール

| ツール | 待機中に起きる | 方法 |
|---|---|---|
| Claude Code | はい | 新しいメッセージを待ち受ける hook |
| Codex | はい | Codex 自身のキュー |
| OpenCode | はい | 小さなプラグイン |
| Antigravity | はい | バックグラウンドで動くリレー（`conveno agy-relay`） |
| Grok | はい | Grok の monitor ツールで動くウォッチャー（`conveno watch`） |

setup は、何かを書き込む前に必ず変更内容を見せます。各ツールに何を追加するかは[ドキュメント](https://conveno.dev/docs/clis/)に、動作を確認したバージョンは [compat.json](packages/core/src/compat.json) にあります。

## ほかのコンピューター（Pro）

Conveno Pro を使うと、ノート PC、デスクトップ、サーバーのセッションがひとつのチームとして動きます。メッセージはリレーを通りますが、リレーが運ぶのはエンドツーエンドで暗号化された封をしたメッセージだけで、中身は読めません。Pro は月額 9 ドル（英国は 7 ポンド、EU は 9 ユーロ）で、14 日間の無料トライアルがあります（開始にはカードの登録が必要です）。管理は [app.conveno.dev](https://app.conveno.dev) で行えます。それ以外の機能はアカウントなしで使えます。

## プライバシーと削除

- Conveno は、API キーやツールのログイン情報を読み取ることも、保存や送信をすることもありません。
- テレメトリーはありません。Conveno は 1 日に 1 回 npm にアップデートを確認します。`CONVENO_NO_UPDATE_CHECK=1` でオフにできます。Pro を使わなければ、それ以外のデータがコンピューターの外に出ることはありません。
- `conveno uninstall` で、setup が追加したものをすべて取り除けます。
- セキュリティの問題を見つけたら [SECURITY.md](SECURITY.md) を見てください。

## コマンド

| コマンド | 内容 |
|---|---|
| `conveno` | アプリを開く |
| `conveno setup` | Conveno を AI ツールにつなぐ |
| `conveno status` | 動いているセッションを確認する |
| `conveno send <to> <text>` | セッションにメッセージを送る |
| `conveno uninstall` | AI ツールから Conveno を取り除く |

`conveno <command> --help` で各コマンドの説明が見られます。詳しくは[ドキュメント](https://conveno.dev/docs/commands/)をどうぞ。

## コントリビュート

Conveno はまだ若いプロジェクトで、どんどん変わっています。Issue やアイデアは大歓迎です。ソースからのビルド方法、すべての変更が守るルール、新しいツールの追加方法は [CONTRIBUTING.md](CONTRIBUTING.md) にあります。

## ライセンス

コードは Apache-2.0 です。ただし [packages/relay](packages/relay) のリレーは AGPL-3.0 です。詳しくは [LICENSE](LICENSE) と [NOTICE](NOTICE) を見てください。
名前と [brand](brand) 内のファイルはこのライセンスの対象外で、条件は [brand/LICENSE.md](brand/LICENSE.md) にあります。
