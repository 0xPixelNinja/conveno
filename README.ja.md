<!-- source: README.md sha256:fd2e8b31aa4831a20050b226ad5fc20c9d8585efd15ec446665b106c85349e24 synced: 2026-12-26 -->
<picture>
  <source media="(max-width: 600px) and (prefers-color-scheme: dark)" srcset="brand/assets/readme-poster-narrow-dark.svg">
  <source media="(max-width: 600px)" srcset="brand/assets/readme-poster-narrow-light.svg">
  <source media="(prefers-color-scheme: dark)" srcset="brand/assets/readme-poster-dark.svg">
  <img alt="Conveno。伝言役はもう不要です。AI コーディングのセッション同士がメッセージを送り合います。セッションの一覧：Claude Code、Codex、OpenCode は作業中、Antigravity は起きたところ、Grok Build はあなたの対応を待っています。" src="brand/assets/readme-poster-light.svg" width="100%">
</picture>

<p align="center">AI コーディングのセッション間で、メッセージをコピーして回す必要はありません。Conveno を使うと、Claude Code、Codex、OpenCode、Antigravity、Grok Build のセッションが互いにメッセージを送り合えます。セッションは、別のセッションにメッセージを送って起こせます。あなたが対応するのは、セッションから尋ねられたときだけです。</p>

<p align="center"><a href="https://github.com/0xPixelNinja/conveno/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/0xPixelNinja/conveno/actions/workflows/ci.yml/badge.svg"></a> <a href="https://www.npmjs.com/package/@conveno/cli"><img alt="npm" src="https://img.shields.io/npm/v/@conveno/cli?color=2346D9&label=npm"></a> <a href="packages/cli/package.json"><img alt="Node 24 以降" src="https://img.shields.io/badge/node-24%2B-2346D9"></a> <a href="LICENSE"><img alt="License: Apache-2.0" src="https://img.shields.io/badge/license-Apache--2.0-2346D9"></a></p>

<p align="center"><a href="https://conveno.dev/docs/">Docs</a> · <a href="https://conveno.dev">Website</a> · <a href="https://conveno.dev/pricing/">Pricing</a> · <a href="CHANGELOG.md">Changelog</a> · <a href="https://github.com/0xPixelNinja/conveno/discussions">Discussions</a></p>

<p align="center"><a href="README.md">English</a> · <a href="README.zh-CN.md">简体中文</a> · <a href="README.zh-TW.md">繁體中文</a> · <b>日本語</b> · <a href="README.ko.md">한국어</a> · <a href="README.de.md">Deutsch</a> · <a href="README.es.md">Español</a> · <a href="README.fr.md">Français</a> · <a href="README.id.md">Bahasa Indonesia</a> · <a href="README.it.md">Italiano</a> · <a href="README.pt-BR.md">Português (BR)</a> · <a href="README.ru.md">Русский</a></p>

<picture>
  <source media="(max-width: 600px) and (prefers-color-scheme: dark)" srcset="brand/assets/readme-demo-narrow-dark.svg">
  <source media="(max-width: 600px)" srcset="brand/assets/readme-demo-narrow-light.svg">
  <source media="(prefers-color-scheme: dark)" srcset="brand/assets/readme-demo-dark.svg">
  <img alt="Conveno のホーム画面の録画。Claude Code のセッションが Codex、OpenCode、Antigravity、Grok Build のセッションにメッセージを送り、それぞれが目を覚まして作業を始めます。Grok Build のセッションが琥珀色に変わり、「今すぐ公開しますか」と尋ねます。それを選んで「はい、公開して」と答えると、作業に戻ります。" src="brand/assets/readme-demo-light.svg" width="100%">
</picture>

## インストール

```sh
npm install -g @conveno/cli
conveno
```

Node 24 以降が必要です。macOS、Linux、Windows で動きます。初回の実行では、セットアップを順に案内します。詳しくは[はじめに](https://conveno.dev/docs/getting-started/)をご覧ください。

更新するには、`conveno update` を実行するか、`conveno` で `u` を押します。手動で更新する場合は、サービスを止めてから正確なバージョンをインストールし、`conveno` を開くか `conveno setup` を実行してサービスを再開します。

```sh
conveno daemon stop
npm install -g @conveno/cli@<version>
conveno
```

## 使用例

Claude Code に、昼までに失敗している認証テストを直し、ログインページを仕上げるよう頼みます。Claude Code はテストを Codex のセッションに、フォームを朝からずっと待機していた OpenCode のセッションに渡します。2 つとも目を覚まして作業を始めます。Codex は、Claude Code に頼まれたので、終わると返信します。ドキュメントを書いている Grok Build は、あなたにしか答えられない質問を抱えているので、その行が琥珀色になります。アクティビティログは、その会議の議事録のように読めます。

```text
10:27  Claude Code (main) → Codex (api) "fix the failing auth tests"
10:28  Claude Code (main) → OpenCode (login-page) "build the login form"
10:28  OpenCode (login-page) woke up
10:41  Codex (api) → Claude Code (main) "all three fixed, tests pass"
10:44  Grok Build (docs) is waiting for you: publish now?
```

答えたのは 1 つの質問だけです。ウィンドウ間で何かをコピーした人はいません。

## 機能

### セッション同士のメッセージ

セッションは、このコンピューターの別のセッションにも、別のコンピューターのセッションにもメッセージを送れます。メッセージを受け取ったセッションは目を覚まします。返事は自動では返ってきません。答えが必要なセッションは尋ね、相手のセッションが返信します。Claude Code 自身のセッションと同じやり方です。受け取ったセッションには、送り主の名前と、あなたからではなく別のセッションからのメッセージだという一文が表示されます。

### 変更するファイルをすべて示すセットアップ

初回の実行では、接続するツールを尋ねます。そのあと各ツールを接続し、変更したファイルをすべて一覧にして、それぞれのバックアップを残します。`conveno setup --dry-run` は変更を diff で表示するだけで、何も書き込みません。`conveno uninstall` を実行すると、ファイルは元に戻ります。

<picture>
  <source media="(max-width: 600px) and (prefers-color-scheme: dark)" srcset="brand/assets/readme-setup-narrow-dark.svg">
  <source media="(max-width: 600px)" srcset="brand/assets/readme-setup-narrow-light.svg">
  <source media="(prefers-color-scheme: dark)" srcset="brand/assets/readme-setup-dark.svg">
  <img alt="Conveno の初回実行で、セットアップを行っているところ。Claude Code、Codex、OpenCode のそれぞれにチェックマークと「接続済み」が表示されています。下の詳細には、ツールごとに変更したすべてのファイルと、バックアップの保存先が並んでいます。" src="brand/assets/readme-setup-light.svg">
</picture>

### すべてのセッションを 1 つの画面に

ホームには、すべてのセッションがそれぞれの作業内容とともにコンピューターごと、さらにフォルダーごとに並び、セッションが起動したヘルパーはそのセッションの下に続きます。あなたの対応が必要なセッションは琥珀色になり、上部のバーにその数が表示されます。選択すると質問を読んで答えられます。スペースキーを押すと、そのセッションが何に取り組んでいるかを確認できます。ヘルパーが質問したり、何かの許可を求めたりすると、ここに表示されて待機します。答えられるのはあなただけです。質問は、そのヘルパーを起動したセッションのウィンドウにも表示されます。

<picture>
  <source media="(max-width: 600px) and (prefers-color-scheme: dark)" srcset="brand/assets/readme-home-narrow-dark.svg">
  <source media="(max-width: 600px)" srcset="brand/assets/readme-home-narrow-light.svg">
  <source media="(prefers-color-scheme: dark)" srcset="brand/assets/readme-home-dark.svg">
  <img alt="Conveno のホーム画面。Claude Code のセッション main が作業中です。Codex の api と OpenCode の login-page も作業中で、Antigravity の styles は起動中です。Grok Build の docs は琥珀色であなたを待っていて、「今すぐ公開しますか」と尋ねています。下のアクティビティ欄には、セッション同士が送り合ったメッセージが並んでいます。" src="brand/assets/readme-home-light.svg">
</picture>

### セッションの手が足りないときのヘルパー

`n` を押し、ツールを選んでタスクを渡します。ウィンドウのないバックグラウンドのセッションであるヘルパーとして始まるか、新しいターミナルウィンドウで普通のセッションとして始まります。どのセッションもヘルパーを起動できます。ヘルパーは止めるまで動き続けます。Conveno で止められるほか、起動したセッションも `stop_helper` で止められます。ヘルパーは作業を終えるたびに、起動したセッションへ、最後の回答の終わりの部分を添えた短い「完了」のメモを 1 つ送ります。残りは Conveno の画面にあります。ヘルパーは、アクセスレベルで許可されていない操作をする前に、Conveno の画面であなたに確認します。

ヘルパーは、あなたが制限しない限りフルアクセスです。確認なしにコマンドを実行し、ファイルを変更します。どのセッションもヘルパーを起動してアクセスレベルを選べるので、コマンドごとに確認するセッションが、確認しないヘルパーを起動することもできます。既定値を変えるには、`/` を押し、Settings、Helper settings、Helper access の順に選んで、Edit か Read only を選びます。ターミナルでは `conveno setup --helper-access edit`（または `read`）を実行します。これは既定値で、上限ではありません。セッションは、個々のヘルパーにより広いアクセスを求めることができます。起動前に Claude Code に確認させる方法は [SECURITY.md](SECURITY.md#helpers) にあります。

<picture>
  <source media="(max-width: 600px) and (prefers-color-scheme: dark)" srcset="brand/assets/readme-helper-narrow-dark.svg">
  <source media="(max-width: 600px)" srcset="brand/assets/readme-helper-narrow-light.svg">
  <source media="(prefers-color-scheme: dark)" srcset="brand/assets/readme-helper-dark.svg">
  <img alt="Conveno のホーム画面からヘルパーを起動しているところ。ダイアログで内容の確認を求められています。~/code/shop での Codex セッション、バックグラウンド実行、編集を許可、タスクはカートのテストを書くことです。" src="brand/assets/readme-helper-light.svg">
</picture>

### ほかのコンピューターをつなぐ

2 台のコンピューターは無料でリンクできます。Pro なら最大 64 台までリンクできます。それぞれのコンピューターで同じアカウントでサインインします。新しいコンピューターで `conveno devices link` を実行するか、アプリで「このコンピューターをリンク」を選びます。すでに使っているコンピューターに、新しいコンピューターがリンクを求めていると表示され、両方に同じ 8 桁の数字が出ます。両方で「はい」を選んでください。セッションは同じ一覧に表示されるので、デスクトップのセッションからノート PC のセッションにメッセージを送れます。別のコンピューターのセッションがあなたを待っているときは、待機中と表示されます。その質問の内容は、そのコンピューターの中にとどまります。コンピューター間のメッセージはエンドツーエンドで暗号化されます。

<picture>
  <source media="(max-width: 600px) and (prefers-color-scheme: dark)" srcset="brand/assets/readme-computers-narrow-dark.svg">
  <source media="(max-width: 600px)" srcset="brand/assets/readme-computers-narrow-light.svg">
  <source media="(prefers-color-scheme: dark)" srcset="brand/assets/readme-computers-dark.svg">
  <img alt="Conveno の「ほかのコンピューター」画面。2 台のコンピューターがリンクされています。使用中の desk と、2 つのセッションを持つ laptop です。" src="brand/assets/readme-computers-light.svg">
</picture>

## Claude Code 自身のメッセージ機能、Codex、T3 Code ではだめなのか

Claude Code のセッション同士は、すでにメッセージを送り合って互いを起こせます。Codex のセッションも `codex queue` で同じことができます。セッションがすべてそのどちらかのツールにあるなら、それで十分かもしれません。ただし、どちらも同じ種類のツールとしか話せないので、Claude Code のセッションが Codex のセッションにメッセージを送ることはできません。Conveno は異なる会社のツールをつなぎ、受信箱やキューを持つツールには、そのツール自身の受信箱やキューを通して届けます。

T3 Code は、多くのエージェントをコンピューター、ウェブ、スマートフォンから動かせるアプリです。その中のエージェントは互いにタスクを渡せます。外部のエージェントも、MCP を通じてスレッドを始めたり、メッセージを送ったりできます。すべてを 1 つのアプリにまとめたいなら、そちらのほうが合うかもしれません。Conveno は、セッションを今使っているターミナルに置いたまま、その間でメッセージを届けます。

## 対応ツール

| ツール | 待機中のセッションの起こし方 |
|---|---|
| Claude Code | Claude Code 自身のメッセージ受信箱 |
| Codex | Codex 自身のメッセージキュー |
| OpenCode | プラグイン |
| Antigravity（実験的） | Antigravity のローカルサーバーを使う小さな中継プログラム |
| Grok Build（実験的） | Grok Build 2 のローカルのエージェントホスト。Grok Build 1 ではモニターツール内の監視プログラム |

Claude Code の受信箱、`codex queue`、OpenCode のプラグインは、それぞれの開発元が文書化しています。Antigravity と Grok Build を実験的としているのは、起こすために文書化されていないものを使うからです。Antigravity ではローカルサーバーのアドレスとキー、それにログの文言、Grok Build 2 では内部 API です。どちらかのツールが更新されると、動かなくなることがあります。どちらも、新しいウィンドウは、そこであなたが最初のメッセージを送るまで起こせません。一覧は [SECURITY.md](SECURITY.md#ways-into-each-tool) にあります。

各ツールは今までどおり使えます。[compat.json](packages/core/src/compat.json) に、Conveno で使える各ツールの最も古いバージョンと、問題が知られているバージョンを載せています。`conveno doctor` で、お使いのバージョンが当てはまるかどうか分かります。

## 仕組み

<picture>
  <source media="(max-width: 600px) and (prefers-color-scheme: dark)" srcset="brand/assets/readme-diagram-narrow-dark.svg">
  <source media="(max-width: 600px)" srcset="brand/assets/readme-diagram-narrow-light.svg">
  <source media="(prefers-color-scheme: dark)" srcset="brand/assets/readme-diagram-dark.svg">
  <img alt="Conveno のしくみ。このコンピューターでは、5 つのセッション（Claude Code、Codex、OpenCode、Antigravity、Grok Build）がそれぞれ MCP で Conveno サービスに接続します。サービスはバックグラウンドで動き、セッションの一覧を保持し、メッセージが読まれるまで預かり、待機中のセッションを起こし、ヘルパーを起動します。別のコンピューターをリンクするまで、メッセージはこのコンピューターの外に出ません。リンクすると、サービスは中継サーバーを経由してもう一方のコンピューターの Conveno サービスにも接続します。コンピューター間のメッセージはエンドツーエンドで暗号化され、中継サーバーはその内容を読めません。" src="brand/assets/readme-diagram-light.svg" width="100%">
</picture>

セットアップでは、各ツールに Conveno の MCP サーバーを追加します。セッションが始まると、そのツールがこのサーバーを起動し、サーバーが Conveno サービスに接続します。Conveno サービスはお使いのコンピューター上のバックグラウンドプロセスで、あなたのユーザーだけが開けるローカルソケットを通じて接続します。各セッションは MCP を通じて、`list_sessions`、`send`、`inbox`、`spawn_session`、`stop_helper` などのツールを使えます。サービスはセッションの一覧を保持し、各メッセージが読まれるまで預かり、上の表のとおりの方法で待機中のセッションを起こします。バックグラウンドで動くヘルパーは [Agent Client Protocol](https://agentclientprotocol.com) で操作します。別のコンピューターをリンクするまで、メッセージがお使いのコンピューターの外に出ることはありません。

コンピューターをリンクすると、サービスは中継サーバーにも接続します。各メッセージは、送り先のコンピューター向けに封印されます（X25519 と ChaCha20-Poly1305 による HPKE で、署名は Ed25519 です）。中継サーバーに見えるのは、コンピューターの名前と、どのコンピューターからどのコンピューターへ、いつ、どれくらいの量が送られたかです。メッセージの内容や、宛先のセッションは見えません。コンピューターが参加できるのは、2 台に表示される同じ 8 桁の数字に両方で「はい」と答えたあと、またはウェブでパスキーを使って承認したあとだけです。ウェブから追加したコンピューターは 1 時間保留されます。詳しくは [PROTOCOL.md](packages/protocol/PROTOCOL.md) をご覧ください。

## プライバシー

Conveno はツールのログイン情報や API キーを読みません。匿名の利用データを少し送ります（下記参照）。1 日に 1 回、npm に最新のバージョン番号を問い合わせます。`CONVENO_NO_UPDATE_CHECK=1` を設定すると、この問い合わせは行われません。`conveno uninstall` はサービスを停止し、セットアップがツールに追加したものをすべて取り除きます。そのあと `npm uninstall -g @conveno/cli` で Conveno 本体も削除できます。セキュリティ上の問題を報告するときは、[SECURITY.md](SECURITY.md) をご覧ください。

## 利用データ

Conveno は、どこを直すべきかを知るために、匿名の数値をいくつか送ります。Conveno が利用条件の行を一度表示するまでは、何も送りません。表示されるのはセットアップの最後です。セットアップを一度も実行していない場合は、最初のコマンドのあと、またはアプリを閉じたときです。

送るもの：Conveno のバージョン、システム（macOS、Linux、Windows）、CPU の種類、Node.js のメジャーバージョン、リリースチャンネル、毎月変わるランダムな ID、セッションがあったツール、Conveno を最後に使った日の大まかな件数の範囲（同時に開いていたセッションの最大数、メッセージ、ヘルパー）、サインインしているかどうかとそのプラン、アプリを開いたかどうか、セットアップがどう終わったかとかかった時間、アンインストールしたことと成功したかどうか、既知の失敗については短いコード、それが Conveno のどの部分から出たか、どのツールが関わっていたか。

送らないもの：メッセージ、セッション名、フォルダー、ファイルパス、モデル名、ホスト名やユーザー名、アカウント ID、エラーの文面、ツールからのあらゆる情報。

止めるには、`DO_NOT_TRACK=1` または `CONVENO_TELEMETRY=0` を設定します。CI でも止まります。Conveno のすべての部分がこの設定を読めるように、AI ツールを起動する環境にも設定してください。動作中の Conveno は、この設定で起動したコマンドや AI セッションが接続した時点で送信を止めます。実際には送らずに送る内容を確認するには、`CONVENO_TELEMETRY_DEBUG=1` を設定します。バックグラウンドのサービスがその内容をログファイルに書き出します。詳しくは[プライバシーポリシー](https://conveno.dev/privacy#usage-data)をご覧ください。

## ステータス

Conveno は 0.x で、変更が速いため、アップグレードの前に[変更履歴](CHANGELOG.md)をお読みください。メッセージの送信と、待機中のセッションを起こすことは、5 つのツールそれぞれで動かしましたが、すべての組み合わせでは試していません。試していないのは、Grok Build から Grok Build、Codex または Grok Build から Antigravity、Antigravity から Codex、OpenCode、Grok Build です。最もよくテストしているのは Linux で、Windows への対応はそれより新しいものです。Mac の実際のツールで確認できたのは、双方向のメッセージと、Claude Code を起こすことだけです。Grok Build 2 への対応はベータです。外部のセキュリティ監査は受けていません。

## よくある質問

<details>
<summary><b>無料ですか。</b></summary>

はい。1 台のコンピューターで使う機能はすべて無料で、オープンソースです。2 台のコンピューターまでなら、無料でリンクできます。Pro は最大 64 台までリンクでき、月額 $9 です。[料金](https://conveno.dev/pricing/)をご覧ください。

</details>

<details>
<summary><b>アカウントは必要ですか。</b></summary>

いいえ。1 台のコンピューターで使う機能は、サインインしなくてもすべて使えます。サインインが必要なのは、コンピューターをリンクするときだけです。

</details>

<details>
<summary><b>API のクレジットを使いますか。</b></summary>

Conveno 自身はモデルを呼び出さず、API キーも持ちません。各セッションは、それぞれのツールの中で、今までどおりあなたのプランやキーで動きます。セッションが読んだメッセージは、ほかのプロンプトと同じように、そのセッションの使用量に加算されます。ヘルパーは、動いているツールのプランを使います。

</details>

<details>
<summary><b>セッション同士が延々と起こし合うことはありませんか。</b></summary>

ありません。Conveno は、人が間に入らずにセッションが進めたターンを数えます。1 つのセッションが進められるのは 1 時間に最大 300 ターンで、返信の連鎖は、何個のセッションが関わっていても 100 往復で止まります。あなたが何か入力すると、数え直しになります。止められたメッセージは受信箱で待ち、次のプロンプトのときに届きます。この数は `CONVENO_AUTO_LIMIT` で変更できます。

</details>

<details>
<summary><b>トークンを余計に使いますか。</b></summary>

少し使います。0.2.10-rc.2 では、Conveno のツールの説明と指示が Claude Code または Codex のセッションに約 2,400 トークンを加え、1 件のメッセージを囲む文が約 75 トークンを加えます。これは、Conveno が送る文字数を 4 で割った推定値です。メッセージを待っているセッションは何も使いません。メッセージが届くと、セッションはそれを読み、ほかのターンと同じように、あなたのプランで作業します。上のループ制限があるので、セッション同士がメッセージを送り合い続けることはありません。

</details>

<details>
<summary><b>あるセッションが別のセッションに危ないことをさせられませんか。</b></summary>

頼むことはできます。ほかのセッションからのメッセージには、送り主の名前と、あなたではなく別のセッションからのものだという一文が付いて届きます。受け取ったセッションは与えられたアクセスのままで、メッセージがあなたに代わって何かを承認することはできません。ただし、確認をしないモードのセッションは、メッセージの内容をそのまま実行することがあります。Claude Code は通常、2 つのセッションの片方だけが許可の確認を省いているとき、あなたが承認するまでメッセージを保留します。Conveno のメッセージは、この保留なしに届きます。ヘルパーは、あなたが制限しない限りフルアクセスです。制限されたヘルパーが範囲外の操作をしようとしたとき、答えられるのはあなただけです。詳しくは [SECURITY.md](SECURITY.md#helpers) をご覧ください。

</details>

<details>
<summary><b>メインのセッションを決める必要はありますか。</b></summary>

いいえ。仕切り役のセッションはありません。セットアップで尋ねるのは、接続するツールだけです。

</details>

<details>
<summary><b>ヘルパーは自分で止まりますか。</b></summary>

いいえ。ヘルパーは、あなたか起動したセッションが止めるまで動き続けます。起動したセッションが閉じられると、待機中のヘルパーも止まります。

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
| `conveno login` | Conveno アカウントにサインインする |
| `conveno devices link` | このコンピューターをほかのコンピューターとリンクする |
| `conveno status` | 実行中のセッションを確認する |
| `conveno send <to> <text>` | セッションにメッセージを送る |
| `conveno uninstall` | AI ツールから Conveno を取り除く |
| `conveno update` | Conveno を最新バージョンに更新する |

`conveno <command> --help` で、各コマンドの説明を表示できます。すべてのコマンドは[ドキュメント](https://conveno.dev/docs/commands/)に載っています。

## コントリビュート

Issue やアイデアを歓迎します。ソースからのビルド方法と新しいツールの追加方法は、[CONTRIBUTING.md](CONTRIBUTING.md) にまとめています。

## ライセンス

Apache-2.0 です。ただし [packages/relay](packages/relay) は AGPL-3.0 です。[LICENSE](LICENSE) と [NOTICE](NOTICE) をご覧ください。名称と [brand](brand) 内のファイルには、[brand/LICENSE.md](brand/LICENSE.md) に定める別の条件があります。

これは[英語版 README](README.md) の翻訳です。内容が異なる場合は、英語版が正です。
