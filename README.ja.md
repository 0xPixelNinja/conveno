<!-- source: README.md sha256:3c0a6873c4c2a713f7a0d44aea839f54d4dcb9217590fe14d44e78e34ba02b7e synced: 2026-12-07 -->
<picture>
  <source media="(max-width: 600px) and (prefers-color-scheme: dark)" srcset="brand/assets/readme-poster-narrow-dark.svg">
  <source media="(max-width: 600px)" srcset="brand/assets/readme-poster-narrow-light.svg">
  <source media="(prefers-color-scheme: dark)" srcset="brand/assets/readme-poster-dark.svg">
  <img alt="Conveno。伝言役はもう不要です。AI コーディングのセッション同士がメッセージを送り合います。" src="brand/assets/readme-poster-light.svg" width="100%">
</picture>

<p align="center">AI コーディングのセッション間で、メッセージをコピーして回す必要はありません。Conveno は Claude Code、Codex、OpenCode、Antigravity、Grok Build を 1 つのチームにします。1 つのセッションが指揮を執り、ほかのセッションは作業を受け取って返信します。あなたが対応するのは、セッションから尋ねられたときだけです。</p>

<p align="center"><a href="https://github.com/0xPixelNinja/conveno/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/0xPixelNinja/conveno/actions/workflows/ci.yml/badge.svg"></a> <a href="https://www.npmjs.com/package/@conveno/cli"><img alt="npm" src="https://img.shields.io/npm/v/@conveno/cli?color=2346D9&label=npm"></a> <a href="packages/cli/package.json"><img alt="Node 24 以降" src="https://img.shields.io/badge/node-24%2B-2346D9"></a> <a href="LICENSE"><img alt="License: Apache-2.0" src="https://img.shields.io/badge/license-Apache--2.0-2346D9"></a></p>

<p align="center"><a href="https://conveno.dev/docs/">Docs</a> · <a href="https://conveno.dev">Website</a> · <a href="https://conveno.dev/pricing/">Pricing</a> · <a href="CHANGELOG.md">Changelog</a> · <a href="https://github.com/0xPixelNinja/conveno/discussions">Discussions</a></p>

<p align="center"><a href="README.md">English</a> · <a href="README.zh-CN.md">简体中文</a> · <b>日本語</b> · <a href="README.ko.md">한국어</a> · <a href="README.es.md">Español</a> · <a href="README.pt-BR.md">Português (BR)</a></p>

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

Node 24 以降が必要です。macOS、Linux、Windows で動きます。初回の実行では、セットアップを順に案内します。詳しくは[はじめに](https://conveno.dev/docs/getting-started/)をご覧ください。

## 使用例

リーダーの Claude Code に、昼までに失敗している認証テストを直し、ログインページを仕上げるよう頼みます。Claude Code はテストを Codex のセッションに、フォームを朝からずっと待機していた OpenCode のセッションに渡します。2 つとも目を覚まして作業を始めます。Codex は終わると報告を返します。ドキュメントを書いている Grok Build は、あなたにしか答えられない質問を抱えているので、その行が琥珀色になります。アクティビティログは、その会議の議事録のように読めます。

```text
10:27  Claude Code (boss) → Codex (api) "fix the failing auth tests"
10:28  Claude Code (boss) → OpenCode (login-page) "build the login form"
10:28  OpenCode (login-page) woke up
10:41  Codex (api) → Claude Code (boss) "all three fixed, tests pass"
10:44  Grok Build (docs) is waiting for you: publish now?
```

答えたのは 1 つの質問だけです。ウィンドウ間で何かをコピーした人はいません。

## 機能

### 変更するファイルをすべて示すセットアップ

初回の実行では、使っているツールと、どのツールをリーダーにするかを尋ねます。そのあと各ツールを接続し、変更したファイルをすべて一覧にして、それぞれのバックアップを残します。`conveno setup --dry-run` は変更を diff で表示するだけで、何も書き込みません。`conveno uninstall` を実行すると、ファイルは元に戻ります。

<picture>
  <source media="(max-width: 600px) and (prefers-color-scheme: dark)" srcset="brand/assets/readme-setup-narrow-dark.svg">
  <source media="(max-width: 600px)" srcset="brand/assets/readme-setup-narrow-light.svg">
  <source media="(prefers-color-scheme: dark)" srcset="brand/assets/readme-setup-dark.svg">
  <img alt="Conveno の初回実行で、セットアップを行っているところ。Claude Code、Codex、OpenCode のそれぞれにチェックマークと「接続済み」が表示されています。下の詳細には、ツールごとに変更したすべてのファイルと、バックアップの保存先が並んでいます。" src="brand/assets/readme-setup-light.svg">
</picture>

### チーム全体を 1 つの画面に

ホームには、すべてのセッションがそれぞれの作業内容とともに並びます。リーダーが先頭で、そのリーダーが起動したヘルパーがその下に続きます。あなたの対応が必要なセッションは琥珀色になり、上部のバーにその数が表示されます。選択すると質問を読んで答えられます。スペースキーを押すと、そのセッションが何に取り組んでいるかを確認できます。

<picture>
  <source media="(max-width: 600px) and (prefers-color-scheme: dark)" srcset="brand/assets/readme-home-narrow-dark.svg">
  <source media="(max-width: 600px)" srcset="brand/assets/readme-home-narrow-light.svg">
  <source media="(prefers-color-scheme: dark)" srcset="brand/assets/readme-home-dark.svg">
  <img alt="Conveno のホーム画面。Claude Code のセッション boss がリーダーです。その下で Codex の api と OpenCode の login-page が作業中で、Antigravity の styles は起動中です。Grok Build の docs は琥珀色であなたを待っていて、「今すぐ公開しますか」と尋ねています。下のアクティビティ欄には、セッション同士が送り合ったメッセージが並んでいます。" src="brand/assets/readme-home-light.svg">
</picture>

### リーダーの手が足りないときのヘルパー

`n` を押し、ツールを選んでタスクを渡します。ヘルパーはバックグラウンドで動くか、様子を見たり引き継いだりできるターミナルウィンドウで動きます。リーダーが自分でヘルパーを起動することもできます。バックグラウンドのヘルパーは、アクセスレベルで許可されていない操作をする前に、自分を起動したセッションに確認します。

<picture>
  <source media="(max-width: 600px) and (prefers-color-scheme: dark)" srcset="brand/assets/readme-helper-narrow-dark.svg">
  <source media="(max-width: 600px)" srcset="brand/assets/readme-helper-narrow-light.svg">
  <source media="(prefers-color-scheme: dark)" srcset="brand/assets/readme-helper-dark.svg">
  <img alt="Conveno のホーム画面からヘルパーを起動しているところ。ダイアログで内容の確認を求められています。~/code/shop での Codex セッション、バックグラウンド実行、読み取りと編集を許可、タスクはカートのテストを書くことです。" src="brand/assets/readme-helper-light.svg">
</picture>

### ほかのコンピューターをつなぐ（Pro）

それぞれのコンピューターでサインインし、各コンピューターに表示される短いコードを相手側に入力してリンクします。セッションは同じチームに加わるので、デスクトップのリーダーからノート PC のセッションに作業を渡せます。コンピューター間のメッセージはエンドツーエンドで暗号化されます。

<picture>
  <source media="(max-width: 600px) and (prefers-color-scheme: dark)" srcset="brand/assets/readme-computers-narrow-dark.svg">
  <source media="(max-width: 600px)" srcset="brand/assets/readme-computers-narrow-light.svg">
  <source media="(prefers-color-scheme: dark)" srcset="brand/assets/readme-computers-dark.svg">
  <img alt="Conveno の「ほかのコンピューター」画面。2 台のコンピューターがリンクされています。使用中の desk と、チームに 2 つのセッションを持つ laptop です。" src="brand/assets/readme-computers-light.svg">
</picture>

## サブエージェントや tmux ではだめなのか

サブエージェントは 1 つのツールの中で動き、そのツールのモデルを使います。1 つのツールで仕事全体をこなせるなら、そのほうが簡単です。Conveno が向いているのは、Codex にテストを直させながら、Claude Code に次の手順を考えさせたいときです。

各セッションは、すでに使っているツールそのものです。ログインはあなたのもので、コンテキストもセッションごとに持っています。tmux ならペイン間でテキストを渡せますが、返信に気づく人が必要です。Conveno は、メッセージが届くと待機中のセッションを起こします。リーダーが作業を割り振って答えを集めるので、その役目をあなたが担う必要はありません。

## 対応ツール

| ツール | 待機中のセッションの起こし方 |
|---|---|
| Claude Code | フック |
| Codex | Codex 自身のメッセージキュー |
| OpenCode | プラグイン |
| Antigravity | 隣で動く小さな中継プログラム |
| Grok Build | Grok のモニターツール内の監視プログラム |

各ツールは今までどおり使えます。[compat.json](packages/core/src/compat.json) に、Conveno で使える各ツールの最も古いバージョンと、問題が知られているバージョンを載せています。`conveno doctor` で、お使いのバージョンが当てはまるかどうか分かります。

## 仕組み

<picture>
  <source media="(max-width: 600px) and (prefers-color-scheme: dark)" srcset="brand/assets/readme-diagram-narrow-dark.svg">
  <source media="(max-width: 600px)" srcset="brand/assets/readme-diagram-narrow-light.svg">
  <source media="(prefers-color-scheme: dark)" srcset="brand/assets/readme-diagram-dark.svg">
  <img alt="このコンピューターでは、5 つのセッション（リーダーの Claude Code と、Codex、OpenCode、Antigravity、Grok Build）がそれぞれ MCP で Conveno サービスに接続します。サービスはバックグラウンドで動き、チームの一覧を保持し、メッセージが読まれるまで預かり、待機中のセッションを起こし、ヘルパーを起動します。Pro を使わない場合、データはこのコンピューターの外に出ません。Pro を使う場合、サービスは中継サーバーを経由して別のコンピューターの Conveno サービスにも接続し、その間のメッセージはエンドツーエンドで暗号化されます。" src="brand/assets/readme-diagram-light.svg" width="100%">
</picture>

セットアップでは、各ツールに Conveno の MCP サーバーを追加します。セッションが始まると、そのツールがこのサーバーを起動し、サーバーが Conveno サービスに接続します。Conveno サービスはお使いのコンピューター上のバックグラウンドプロセスで、あなたのユーザーだけが開けるローカルソケットを通じて接続します。各セッションは MCP を通じて、`list_sessions`、`send`、`inbox`、`spawn_session` などのツールを使えます。サービスはチームの一覧を保持し、各メッセージが読まれるまで預かり、上の表のとおりの方法で待機中のセッションを起こします。バックグラウンドで動くヘルパーは [Agent Client Protocol](https://agentclientprotocol.com) で操作します。Pro を使わない場合、データがコンピューターの外に出ることはありません。

Pro を使う場合、サービスは中継サーバーにも接続します。各メッセージは、送り先のコンピューター向けに封印されます（X25519 と ChaCha20-Poly1305 による HPKE で、署名は Ed25519 です）。中継サーバーに見えるのは、どのコンピューターからどのコンピューターへ、いつ、どれくらいの量が送られたかです。メッセージの内容や、宛先のセッションは見えません。コンピューターが参加できるのは、2 台が表示するコードを互いに入力したあとだけです。詳しくは [PROTOCOL.md](packages/protocol/PROTOCOL.md) をご覧ください。

## プライバシー

Conveno にテレメトリはなく、ツールのログイン情報や API キーを読むこともありません。1 日に 1 回、npm に最新のバージョン番号を問い合わせます。`CONVENO_NO_UPDATE_CHECK=1` を設定すると、この問い合わせは行われません。`conveno uninstall` はサービスを停止し、セットアップがツールに追加したものをすべて取り除きます。そのあと `npm uninstall -g @conveno/cli` で Conveno 本体も削除できます。セキュリティ上の問題を報告するときは、[SECURITY.md](SECURITY.md) をご覧ください。

## ステータス

Conveno は 0.x で、変更が速いため、アップグレードの前に[変更履歴](CHANGELOG.md)をお読みください。セッション間のメッセージ送信と、待機中のセッションを起こす仕組みは、安定している部分です。Windows への対応は、macOS や Linux より新しいものです。Antigravity と Grok Build は、並行して動くプロセス（中継プログラムと監視プログラム）を通じて起こします。これは、ほかのツールが使うフックやプラグインより間接的な方法です。

## よくある質問

<details>
<summary><b>無料ですか。</b></summary>

1 台のコンピューターなら無料で、コードはオープンソースです。Pro は複数のコンピューターを 1 つのチームにつなぐ有料プランで、無料トライアルがあります。[料金](https://conveno.dev/pricing/)をご覧ください。

</details>

<details>
<summary><b>アカウントは必要ですか。</b></summary>

いいえ。1 台のコンピューターで使う機能は、サインインしなくてもすべて使えます。サインインが必要なのは Pro を使うときだけです。

</details>

<details>
<summary><b>API のクレジットを使いますか。</b></summary>

Conveno 自身はモデルを呼び出さず、API キーも持ちません。各セッションは、それぞれのツールの中で、今までどおりあなたのプランやキーで動きます。セッションが読んだメッセージは、ほかのプロンプトと同じように、そのセッションの使用量に加算されます。ヘルパーは、動いているツールのプランを使います。

</details>

<details>
<summary><b>どのツールをリーダーにすればよいですか。</b></summary>

計画を立てるときに使いたいツールで構いません。5 つのどれでもリーダーになれます。セットアップで選び、あとからアプリ内か `conveno lead <name>` で変更できます。

</details>

<details>
<summary><b>自分で中継サーバーを動かせますか。</b></summary>

はい。中継サーバーは [packages/relay](packages/relay) にあり、その README に、自分のサーバーで動かして `CONVENO_RELAY_URL` で Conveno の接続先にする方法が書かれています。接続のたびにサインイン用トークンを確認します。トークンは、既定では Conveno アカウントのもので、自前の発行元のものも使えます。

</details>

<details>
<summary><b>ほかのツールにも対応できますか。</b></summary>

そのツールが MCP サーバーを使え、セッションにメッセージを届ける手段があれば、おそらく可能です。追加の方法は [CONTRIBUTING.md](CONTRIBUTING.md) に書かれています。

</details>

## コマンド

| コマンド | 内容 |
|---|---|
| `conveno` | アプリを開く |
| `conveno setup` | Conveno を AI ツールに接続する |
| `conveno status` | 実行中のセッションを確認する |
| `conveno send <to> <text>` | セッションにメッセージを送る |
| `conveno uninstall` | AI ツールから Conveno を取り除く |

`conveno <command> --help` で、各コマンドの説明を表示できます。すべてのコマンドは[ドキュメント](https://conveno.dev/docs/commands/)に載っています。

## コントリビュート

Issue やアイデアを歓迎します。ソースからのビルド方法と新しいツールの追加方法は、[CONTRIBUTING.md](CONTRIBUTING.md) にまとめています。

## ライセンス

Apache-2.0 です。ただし [packages/relay](packages/relay) は AGPL-3.0 です。[LICENSE](LICENSE) と [NOTICE](NOTICE) をご覧ください。名称と [brand](brand) 内のファイルには、[brand/LICENSE.md](brand/LICENSE.md) に定める別の条件があります。

これは[英語版 README](README.md) の翻訳です。内容が異なる場合は、英語版が正です。
