<!-- source: README.md sha256:fd2e8b31aa4831a20050b226ad5fc20c9d8585efd15ec446665b106c85349e24 synced: 2026-12-26 -->
<picture>
  <source media="(max-width: 600px) and (prefers-color-scheme: dark)" srcset="brand/assets/readme-poster-narrow-dark.svg">
  <source media="(max-width: 600px)" srcset="brand/assets/readme-poster-narrow-light.svg">
  <source media="(prefers-color-scheme: dark)" srcset="brand/assets/readme-poster-dark.svg">
  <img alt="Conveno。別再當傳話筒了。您的 AI 程式設計工作階段會彼此傳訊息。一份工作階段清單：Claude Code、Codex 和 OpenCode 正在執行；Antigravity 剛被喚醒；Grok Build 需要您。" src="brand/assets/readme-poster-light.svg" width="100%">
</picture>

<p align="center">別再在您的 AI 程式設計工作階段之間複製訊息了。Conveno 讓您的 Claude Code、Codex、OpenCode、Antigravity 和 Grok Build 工作階段彼此傳訊息。一個工作階段可以傳訊息給另一個工作階段並喚醒它，只有在其中一個向您提問時，您才需要介入。</p>

<p align="center"><a href="https://github.com/0xPixelNinja/conveno/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/0xPixelNinja/conveno/actions/workflows/ci.yml/badge.svg"></a> <a href="https://www.npmjs.com/package/@conveno/cli"><img alt="npm" src="https://img.shields.io/npm/v/@conveno/cli?color=2346D9&label=npm"></a> <a href="packages/cli/package.json"><img alt="Node 24 或更新版本" src="https://img.shields.io/badge/node-24%2B-2346D9"></a> <a href="LICENSE"><img alt="授權：Apache-2.0" src="https://img.shields.io/badge/license-Apache--2.0-2346D9"></a></p>

<p align="center"><a href="https://conveno.dev/docs/">Docs</a> · <a href="https://conveno.dev">Website</a> · <a href="https://conveno.dev/pricing/">Pricing</a> · <a href="CHANGELOG.md">Changelog</a> · <a href="https://github.com/0xPixelNinja/conveno/discussions">Discussions</a></p>

<p align="center"><a href="README.md">English</a> · <a href="README.zh-CN.md">简体中文</a> · <b>繁體中文</b> · <a href="README.ja.md">日本語</a> · <a href="README.ko.md">한국어</a> · <a href="README.de.md">Deutsch</a> · <a href="README.es.md">Español</a> · <a href="README.fr.md">Français</a> · <a href="README.id.md">Bahasa Indonesia</a> · <a href="README.it.md">Italiano</a> · <a href="README.pt-BR.md">Português (BR)</a> · <a href="README.ru.md">Русский</a></p>

<picture>
  <source media="(max-width: 600px) and (prefers-color-scheme: dark)" srcset="brand/assets/readme-demo-narrow-dark.svg">
  <source media="(max-width: 600px)" srcset="brand/assets/readme-demo-narrow-light.svg">
  <source media="(prefers-color-scheme: dark)" srcset="brand/assets/readme-demo-dark.svg">
  <img alt="Conveno 首頁的錄影畫面。一個 Claude Code 工作階段向 Codex、OpenCode、Antigravity 和 Grok Build 工作階段傳送訊息，每一個都被喚醒並開始工作。Grok Build 工作階段變成琥珀色並問：現在發布嗎？您選取它，回答是，發布後，它又繼續工作。" src="brand/assets/readme-demo-light.svg" width="100%">
</picture>

## 安裝

```sh
npm install -g @conveno/cli
conveno
```

您需要 Node 24 或更新版本，作業系統為 macOS、Linux 或 Windows。第一次執行時會引導您完成設定。詳情請見[開始使用](https://conveno.dev/docs/getting-started/)。

要更新，請執行 `conveno update`，或在 `conveno` 中按 `u`。若要手動更新，請先停止服務，安裝指定版本，然後開啟 `conveno` 或執行 `conveno setup` 以重新啟動服務：

```sh
conveno daemon stop
npm install -g @conveno/cli@<version>
conveno
```

## 範例

您請 Claude Code 在午餐前修好失敗的驗證測試，並完成登入頁面。它把測試交給一個 Codex 工作階段，把表單交給一個從早上起就閒置的 OpenCode 工作階段。兩者都被喚醒並開始動工。Codex 做完後會回覆，因為 Claude Code 要求它這麼做。負責寫文件的 Grok Build 有一個只有您能回答的問題，所以它那一列變成琥珀色。活動記錄讀起來就像這場會議的紀錄：

```text
10:27  Claude Code (main) → Codex (api) "fix the failing auth tests"
10:28  Claude Code (main) → OpenCode (login-page) "build the login form"
10:28  OpenCode (login-page) woke up
10:41  Codex (api) → Claude Code (main) "all three fixed, tests pass"
10:44  Grok Build (docs) is waiting for you: publish now?
```

您只回答了一個問題。沒有人把任何東西從一個視窗複製到另一個視窗。

## 功能

### 彼此傳訊息的工作階段

一個工作階段可以向另一個工作階段傳送訊息，無論在這台電腦或另一台電腦上，而訊息會喚醒它。不會有任何東西自行傳回。當工作階段需要答覆時，它會提問，另一個工作階段就會回覆，就像 Claude Code 自己的工作階段那樣。接收的工作階段會看到傳送者的名稱，以及一行說明此訊息來自另一個工作階段，而不是來自您。

### 會列出每個檔案的設定

第一次執行時會詢問您要連接哪些工具。接著逐一連接，並列出它變更的每個檔案，每個檔案都會保留備份。`conveno setup --dry-run` 以 diff 顯示變更而不寫入任何東西，`conveno uninstall` 則會把檔案還原。

<picture>
  <source media="(max-width: 600px) and (prefers-color-scheme: dark)" srcset="brand/assets/readme-setup-narrow-dark.svg">
  <source media="(max-width: 600px)" srcset="brand/assets/readme-setup-narrow-light.svg">
  <source media="(prefers-color-scheme: dark)" srcset="brand/assets/readme-setup-dark.svg">
  <img alt="Conveno 第一次執行，正在設定。Claude Code、Codex 和 OpenCode 各顯示一個勾號和「已連接」。下方列出每個工具所變更的每個檔案，以及備份的存放位置。" src="brand/assets/readme-setup-light.svg">
</picture>

### 所有工作階段在同一個畫面

首頁會列出每個工作階段及其正在做的事，依電腦分組，再依資料夾分組，工作階段啟動的輔助工作階段則列在它下方。需要您的工作階段會變成琥珀色，頂端列會計算有幾個這樣的工作階段。選取它即可閱讀它的問題並回答，或按空白鍵查看它正在處理什麼。當輔助工作階段提出問題或要求某項權限時，它會顯示在這裡並等待您。只有您能回答。這個問題也會出現在啟動該輔助工作階段的工作階段視窗中。

<picture>
  <source media="(max-width: 600px) and (prefers-color-scheme: dark)" srcset="brand/assets/readme-home-narrow-dark.svg">
  <source media="(max-width: 600px)" srcset="brand/assets/readme-home-narrow-light.svg">
  <source media="(prefers-color-scheme: dark)" srcset="brand/assets/readme-home-dark.svg">
  <img alt="Conveno 首頁。Claude Code 工作階段 main 正在工作。Codex api 和 OpenCode login-page 正在工作，Antigravity styles 正在被喚醒。Grok Build docs 以琥珀色顯示，正在等您，並問：現在發布嗎？下方的活動方塊列出各工作階段彼此傳送的訊息。" src="brand/assets/readme-home-light.svg">
</picture>

### 工作階段需要更多人手時的輔助工作階段

按 `n`，選一個工具並交給它一項任務。它會以輔助工作階段（沒有視窗的背景工作階段）啟動，或以一般工作階段在新的終端機視窗中啟動。任何工作階段也都能啟動輔助工作階段。輔助工作階段會一直存在，直到被停止：您可以在 Conveno 中停止它，啟動它的工作階段也可以用 `stop_helper` 停止它。每次它完成時，啟動它的工作階段會收到一則簡短的「已完成」通知，附上它最後一次回答的結尾，其餘內容則在 Conveno 的畫面上。在做任何超出其存取層級的事之前，輔助工作階段會在 Conveno 的畫面上詢問您。

除非您選擇較低的層級，否則輔助工作階段擁有完整存取權限：執行指令、修改檔案都不會詢問。任何工作階段都能啟動輔助工作階段並選擇它的層級，所以一個每條指令都會問您的工作階段，也能啟動一個不詢問的輔助工作階段。要變更預設值，請按 `/`，依序選擇 Settings、Helper settings、Helper access，再選 Edit 或 Read only。在終端機中可以執行 `conveno setup --helper-access edit`（或 `read`）。這是預設值，不是上限：工作階段仍可為某個輔助工作階段要求更高的權限。如何讓 Claude Code 在啟動前先問您，請見 [SECURITY.md](SECURITY.md#helpers)。

<picture>
  <source media="(max-width: 600px) and (prefers-color-scheme: dark)" srcset="brand/assets/readme-helper-narrow-dark.svg">
  <source media="(max-width: 600px)" srcset="brand/assets/readme-helper-narrow-light.svg">
  <source media="(prefers-color-scheme: dark)" srcset="brand/assets/readme-helper-dark.svg">
  <img alt="從 Conveno 首頁啟動輔助工作階段。對話方塊請您確認細節：一個位於 ~/code/shop 的 Codex 工作階段，在背景執行，允許編輯，任務是：為購物車撰寫測試。" src="brand/assets/readme-helper-light.svg">
</picture>

### 其他電腦

可免費連結 2 台電腦。Pro 最多可連結 64 台。在每台電腦上用同一個帳號登入。在新電腦上執行 `conveno devices link`，或在應用程式中選擇 Link this computer。您已在使用的那台電腦會顯示新電腦想要連結，兩台都會顯示同一組 8 位數字。在兩邊都選是。它們的工作階段會出現在同一份清單中，所以桌上型電腦上的工作階段可以傳訊息給筆記型電腦上的工作階段。如果另一台電腦上有工作階段在等您，它會顯示為等待中。它所問的內容只會留在那台電腦上。電腦之間的訊息採用端對端加密。

<picture>
  <source media="(max-width: 600px) and (prefers-color-scheme: dark)" srcset="brand/assets/readme-computers-narrow-dark.svg">
  <source media="(max-width: 600px)" srcset="brand/assets/readme-computers-narrow-light.svg">
  <source media="(prefers-color-scheme: dark)" srcset="brand/assets/readme-computers-dark.svg">
  <img alt="Conveno 的「其他電腦」畫面。兩台電腦已連結：desk 是您正在使用的這台，laptop 有兩個工作階段。" src="brand/assets/readme-computers-light.svg">
</picture>

## 為什麼不用 Claude Code、Codex 或 T3 Code 自己的訊息功能？

Claude Code 的工作階段本來就能彼此傳訊息並互相喚醒，Codex 的工作階段也能用 `codex queue` 做到同樣的事。如果您所有的工作階段都在其中一個工具裡，這可能就夠了。不過每個工具只能和同類溝通，所以 Claude Code 工作階段無法傳訊息給 Codex 工作階段。Conveno 連接不同公司的工具，並在工具有收件匣或佇列的情況下，透過該工具自己的收件匣或佇列遞送。

T3 Code 是一個執行多個 agent 的應用程式，可以在電腦、網頁和手機上使用。其中的 agent 可以互相交接任務，外部的 agent 也能透過 MCP 啟動它的執行緒並傳送訊息。如果您想把一切放在同一個應用程式裡，它可能更適合您。Conveno 讓您的工作階段留在您已在使用的終端機中，並在它們之間傳遞訊息。

## 支援的工具

| 工具 | 閒置的工作階段如何被喚醒 |
|---|---|
| Claude Code | Claude Code 自己的訊息收件匣 |
| Codex | Codex 自己的訊息佇列 |
| OpenCode | 外掛 |
| Antigravity（實驗性） | 使用其本機伺服器的小型中繼程式 |
| Grok Build（實驗性） | Grok Build 2 的本機 agent 主機；在 Grok Build 1 上是監控工具中的 watcher |

Claude Code 的收件匣、`codex queue` 和 OpenCode 的外掛都有各自廠商的文件。Antigravity 和 Grok Build 標為實驗性，因為喚醒它們要用到沒有文件的東西：Antigravity 本機伺服器的位址和金鑰以及它記錄檔的措辭，還有 Grok Build 2 的內部 API。其中任何一個工具更新後，都可能失效。這兩個工具的新視窗，要等您在裡面送出第一則訊息之後才能被喚醒。完整清單請見 [SECURITY.md](SECURITY.md#ways-into-each-tool)。

您可以繼續像現在這樣使用每個工具。[compat.json](packages/core/src/compat.json) 列出了每個工具中可與 Conveno 搭配使用的最舊版本，以及已知會造成問題的任何版本。`conveno doctor` 會告訴您，您的版本是否屬於其中之一。

## 運作方式

<picture>
  <source media="(max-width: 600px) and (prefers-color-scheme: dark)" srcset="brand/assets/readme-diagram-narrow-dark.svg">
  <source media="(max-width: 600px)" srcset="brand/assets/readme-diagram-narrow-light.svg">
  <source media="(prefers-color-scheme: dark)" srcset="brand/assets/readme-diagram-dark.svg">
  <img alt="Conveno 的運作方式。在這台電腦上，五個工作階段（Claude Code、Codex、OpenCode、Antigravity 和 Grok Build）各自透過 MCP 連接到 Conveno 服務。該服務在背景執行，維護工作階段清單，保留訊息直到被讀取，喚醒閒置的工作階段，並啟動輔助工作階段。在您連結另一台電腦之前，沒有任何訊息會離開這台電腦。連結之後，服務還會透過中繼連接到另一台電腦上的 Conveno 服務。電腦之間的訊息採用端對端加密，中繼無法讀取。" src="brand/assets/readme-diagram-light.svg" width="100%">
</picture>

設定會把 Conveno 的 MCP 伺服器加到每個工具中。工作階段啟動時，它的工具會啟動該伺服器，伺服器再連接到 Conveno 服務：這是您電腦上的背景程序，透過只有您的使用者能開啟的本機 socket 連線。透過 MCP，每個工作階段都會取得 `list_sessions`、`send`、`inbox`、`spawn_session` 和 `stop_helper` 等工具。服務維護工作階段清單，保留每則訊息直到被讀取，並以上方表格所述的方式喚醒閒置的工作階段。在背景執行的輔助工作階段透過 [Agent Client Protocol](https://agentclientprotocol.com) 驅動。在您連結另一台電腦之前，沒有任何訊息會離開您的電腦。

連結電腦之後，服務還會連接到一個中繼。每則訊息都會為它要送達的電腦加封（HPKE，搭配 X25519 和 ChaCha20-Poly1305，並以 Ed25519 簽章）。中繼能看到您的電腦名稱、哪台電腦在何時傳了多少給哪台電腦，但看不到訊息的內容，也看不到它是給哪個工作階段的。只有在您於兩台電腦上對同一組 8 位數字都選是，或在網頁上用 passkey 核准之後，電腦才會加入。從網頁加入的電腦會被保留一小時。詳情請見 [PROTOCOL.md](packages/protocol/PROTOCOL.md)。

## 隱私

Conveno 絕不會讀取您的工具登入資訊或 API 金鑰。它會傳送少量匿名的使用資料（見下文）。它每天會向 npm 詢問一次最新的版本號碼；`CONVENO_NO_UPDATE_CHECK=1` 可關閉此行為。`conveno uninstall` 會停止服務，並移除設定加到您工具中的所有內容，之後 `npm uninstall -g @conveno/cli` 會移除 Conveno 本身。若要回報安全性問題，請見 [SECURITY.md](SECURITY.md)。

## 使用資料

Conveno 會傳送幾個匿名數字，讓我們知道該修正什麼。在 Conveno 向您顯示過一次條款說明之前，不會傳送任何資料：這會在設定結束時顯示，如果您從未執行設定，則在您第一次執行指令後或關閉應用程式時顯示。

會傳送的資料：Conveno 版本、系統（macOS、Linux 或 Windows）、CPU 類型、Node.js 主要版本、發行通道、每月更換的隨機 ID、哪些工具有過工作階段、您最後一次使用 Conveno 那天以區間表示的大略計數（同時開啟的最大工作階段數、訊息數、輔助工作階段數）、您是否已登入以及使用哪個方案、您是否開啟過應用程式、設定如何結束及耗時多久、您是否解除安裝以及是否成功，以及對於已知的失敗，一個簡短的代碼、它來自 Conveno 的哪個部分，以及涉及哪個工具。

絕不會傳送的資料：訊息、工作階段名稱、資料夾、檔案路徑、模型名稱、主機名稱或使用者名稱、帳號 ID、錯誤文字，或來自您工具的任何內容。

若要關閉，請設定 `DO_NOT_TRACK=1` 或 `CONVENO_TELEMETRY=0`。在 CI 中它也是關閉的。也請在您的 AI 工具啟動的地方設定它，讓 Conveno 的每個部分都能看到。執行中的 Conveno 一旦有使用此設定啟動的指令或 AI 工作階段連線進來，就會停止傳送。若要查看會傳送什麼而不實際傳送，請設定 `CONVENO_TELEMETRY_DEBUG=1`；背景服務會把這些行寫入它的記錄檔。更多資訊請見[隱私權政策](https://conveno.dev/privacy#usage-data)。

## 狀態

Conveno 處於 0.x 版本，變動很快，所以升級前請先閱讀[變更記錄](CHANGELOG.md)。傳送訊息和喚醒閒置的工作階段在五個工具上都執行過，但並非每種組合都測試過。未測試的有：Grok Build 到 Grok Build，Codex 或 Grok Build 到 Antigravity，以及 Antigravity 到 Codex、OpenCode 或 Grok Build。Linux 是測試最多的系統，Windows 的支援較新。在 Mac 上，用真實工具只確認了雙向訊息和喚醒 Claude Code。對 Grok Build 2 的支援處於 beta 階段。尚未經過外部安全稽核。

## 常見問題

<details>
<summary><b>免費嗎？</b></summary>

是的。單一電腦上的所有功能都免費且開放原始碼，您也可以免費連結 2 台電腦。Pro 最多可連結 64 台電腦，每月 9 美元。請見[價格](https://conveno.dev/pricing/)。

</details>

<details>
<summary><b>我需要帳號嗎？</b></summary>

不需要。單一電腦上的所有功能不用登入就能使用。只有要連結電腦時才需要登入。

</details>

<details>
<summary><b>它會用掉我的 API 額度嗎？</b></summary>

Conveno 本身不呼叫模型，也沒有 API 金鑰。每個工作階段都在自己的工具中執行，使用您的方案或金鑰，和現在一樣。工作階段讀取的訊息會和其他提示詞一樣計入該工作階段的用量，而輔助工作階段使用的是它所在工具的方案。

</details>

<details>
<summary><b>兩個助理會永遠彼此喚醒嗎？</b></summary>

不會。Conveno 會計算工作階段在沒有人介入的情況下進行的回合數。一個工作階段每小時最多進行 300 個這樣的回合，而一串回覆在 100 輪後就會停止，不論其中有多少個工作階段。您輸入的任何內容都會讓計數重新開始。被擋下的訊息會在收件匣中等候，並隨您的下一個提示詞送達。`CONVENO_AUTO_LIMIT` 可變更這個數字。

</details>

<details>
<summary><b>這會用掉更多 token 嗎？</b></summary>

會多一點。在 0.2.10-rc.2 中，Conveno 的工具描述和說明會給一個 Claude Code 或 Codex 工作階段增加約 2,400 個 token，每則訊息外圍的文字約 75 個。這是估算值：Conveno 傳送的字元數除以四。等待訊息的工作階段不會用掉任何東西。訊息送達時，它會讀取並像任何其他回合一樣工作，使用您的方案。上面提到的迴圈上限會阻止不斷互相傳訊息的工作階段無止盡地運作下去。

</details>

<details>
<summary><b>一個助理能讓另一個助理做有風險的事嗎？</b></summary>

它可以提出要求。來自另一個工作階段的訊息會附上傳送者的名稱，以及一行說明它來自另一個工作階段，而不是來自您。接收的工作階段保有您給它的存取權限，訊息也無法替您核准任何事。但處於從不詢問模式的工作階段，可能會直接照訊息去做。通常，當兩個工作階段中只有一個略過權限提示時，Claude Code 會先扣住訊息，等您核准。Conveno 的訊息送達時沒有這一步。除非您選擇較低的層級，否則輔助工作階段擁有完整存取權限。當權限較低的輔助工作階段想做超出層級的事時，只有您能回答。詳情請見 [SECURITY.md](SECURITY.md#helpers)。

</details>

<details>
<summary><b>我一定要選一個主要工作階段嗎？</b></summary>

不用。沒有哪個工作階段作主。設定只會詢問要連接哪些工具。

</details>

<details>
<summary><b>輔助工作階段會自己停止嗎？</b></summary>

不會。輔助工作階段會一直存在，直到您或啟動它的工作階段停止它。如果啟動它的工作階段關閉，閒置的輔助工作階段也會停止。

</details>

<details>
<summary><b>我可以自己執行中繼嗎？</b></summary>

可以。中繼位於 [packages/relay](packages/relay)，它的 README 說明了如何在您自己的伺服器上執行，並用 `CONVENO_RELAY_URL` 讓 Conveno 指向它。它會在每次連線時檢查登入權杖，預設來自您的 Conveno 帳號，或來自您自己的簽發者。

</details>

<details>
<summary><b>它能支援其他工具嗎？</b></summary>

如果該工具能使用 MCP 伺服器，並且有辦法把訊息遞送給工作階段，大概可以。[CONTRIBUTING.md](CONTRIBUTING.md) 說明了如何新增。

</details>

## 指令

| 指令 | 功能 |
|---|---|
| `conveno` | 開啟應用程式 |
| `conveno setup` | 將 Conveno 連接到您的 AI 工具 |
| `conveno login` | 登入您的 Conveno 帳號 |
| `conveno devices link` | 將這台電腦連結到您的其他電腦 |
| `conveno status` | 查看哪些工作階段正在執行 |
| `conveno send <to> <text>` | 傳送訊息給工作階段 |
| `conveno uninstall` | 從您的 AI 工具中移除 Conveno |
| `conveno update` | 將 Conveno 更新到最新版本 |

`conveno <command> --help` 會說明單一指令。[文件](https://conveno.dev/docs/commands/)列出了所有指令。

## 參與貢獻

歡迎提出 issue 和想法。[CONTRIBUTING.md](CONTRIBUTING.md) 說明如何從原始碼建置，以及如何新增工具。

## 授權

Apache-2.0，但 [packages/relay](packages/relay) 採用 AGPL-3.0。請見 [LICENSE](LICENSE) 和 [NOTICE](NOTICE)。名稱以及 [brand](brand) 中的檔案另有條款，載於 [brand/LICENSE.md](brand/LICENSE.md)。
