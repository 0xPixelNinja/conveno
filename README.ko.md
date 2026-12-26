<!-- source: README.md sha256:fd2e8b31aa4831a20050b226ad5fc20c9d8585efd15ec446665b106c85349e24 synced: 2026-12-26 -->
<picture>
  <source media="(max-width: 600px) and (prefers-color-scheme: dark)" srcset="brand/assets/readme-poster-narrow-dark.svg">
  <source media="(max-width: 600px)" srcset="brand/assets/readme-poster-narrow-light.svg">
  <source media="(prefers-color-scheme: dark)" srcset="brand/assets/readme-poster-dark.svg">
  <img alt="Conveno. 더 이상 전달자 노릇을 하지 않아도 됩니다. AI 코딩 세션끼리 서로 메시지를 주고받습니다. 세션 목록: Claude Code, Codex, OpenCode는 작업 중이고, Antigravity는 깨어났고, Grok Build는 사용자가 필요합니다." src="brand/assets/readme-poster-light.svg" width="100%">
</picture>

<p align="center">AI 코딩 세션 사이에서 메시지를 복사해 나르지 않아도 됩니다. Conveno를 쓰면 Claude Code, Codex, OpenCode, Antigravity, Grok Build 세션이 서로 메시지를 보낼 수 있습니다. 세션은 다른 세션에 메시지를 보내 깨울 수 있고, 사용자는 세션이 물어볼 때만 나서면 됩니다.</p>

<p align="center"><a href="https://github.com/0xPixelNinja/conveno/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/0xPixelNinja/conveno/actions/workflows/ci.yml/badge.svg"></a> <a href="https://www.npmjs.com/package/@conveno/cli"><img alt="npm" src="https://img.shields.io/npm/v/@conveno/cli?color=2346D9&label=npm"></a> <a href="packages/cli/package.json"><img alt="Node 24 이상" src="https://img.shields.io/badge/node-24%2B-2346D9"></a> <a href="LICENSE"><img alt="License: Apache-2.0" src="https://img.shields.io/badge/license-Apache--2.0-2346D9"></a></p>

<p align="center"><a href="https://conveno.dev/docs/">Docs</a> · <a href="https://conveno.dev">Website</a> · <a href="https://conveno.dev/pricing/">Pricing</a> · <a href="CHANGELOG.md">Changelog</a> · <a href="https://github.com/0xPixelNinja/conveno/discussions">Discussions</a></p>

<p align="center"><a href="README.md">English</a> · <a href="README.zh-CN.md">简体中文</a> · <a href="README.zh-TW.md">繁體中文</a> · <a href="README.ja.md">日本語</a> · <b>한국어</b> · <a href="README.de.md">Deutsch</a> · <a href="README.es.md">Español</a> · <a href="README.fr.md">Français</a> · <a href="README.id.md">Bahasa Indonesia</a> · <a href="README.it.md">Italiano</a> · <a href="README.pt-BR.md">Português (BR)</a> · <a href="README.ru.md">Русский</a></p>

<picture>
  <source media="(max-width: 600px) and (prefers-color-scheme: dark)" srcset="brand/assets/readme-demo-narrow-dark.svg">
  <source media="(max-width: 600px)" srcset="brand/assets/readme-demo-narrow-light.svg">
  <source media="(prefers-color-scheme: dark)" srcset="brand/assets/readme-demo-dark.svg">
  <img alt="Conveno 홈 화면 녹화 영상입니다. Claude Code 세션이 Codex, OpenCode, Antigravity, Grok Build 세션에 메시지를 보내면, 각 세션이 깨어나 작업을 시작합니다. Grok Build 세션이 호박색으로 바뀌며 지금 배포할까요라고 묻습니다. 그 세션을 선택해 예, 배포하세요라고 답하면 다시 작업에 들어갑니다." src="brand/assets/readme-demo-light.svg" width="100%">
</picture>

## 설치

```sh
npm install -g @conveno/cli
conveno
```

Node 24 이상이 필요하며, macOS, Linux, Windows에서 사용할 수 있습니다. 처음 실행하면 설정을 차례대로 안내합니다. 자세한 내용은 [시작하기](https://conveno.dev/docs/getting-started/)를 참고하세요.

업데이트하려면 `conveno update`를 실행하거나 `conveno`에서 `u`를 누르세요. 직접 업데이트하려면 서비스를 멈추고, 정확한 버전을 설치한 뒤, `conveno`를 열거나 `conveno setup`을 실행해 서비스를 다시 시작하세요.

```sh
conveno daemon stop
npm install -g @conveno/cli@<version>
conveno
```

## 사용 예시

Claude Code에게 점심 전까지 실패하는 인증 테스트를 고치고 로그인 페이지를 마무리해 달라고 합니다. Claude Code는 테스트를 Codex 세션에, 폼을 아침부터 쉬고 있던 OpenCode 세션에 맡깁니다. 두 세션이 모두 깨어나 작업을 시작합니다. Claude Code가 부탁했기 때문에 Codex는 끝나면 답장합니다. 문서를 쓰는 Grok Build는 사용자만 답할 수 있는 질문이 생겨서 해당 행이 호박색으로 바뀝니다. 활동 로그는 그 회의의 회의록처럼 읽힙니다.

```text
10:27  Claude Code (main) → Codex (api) "fix the failing auth tests"
10:28  Claude Code (main) → OpenCode (login-page) "build the login form"
10:28  OpenCode (login-page) woke up
10:41  Codex (api) → Claude Code (main) "all three fixed, tests pass"
10:44  Grok Build (docs) is waiting for you: publish now?
```

사용자가 답한 질문은 하나뿐입니다. 한 창에서 다른 창으로 무언가를 복사한 사람은 없습니다.

## 기능

### 서로 메시지를 보내는 세션

세션은 이 컴퓨터나 다른 컴퓨터의 다른 세션에 메시지를 보낼 수 있고, 메시지는 받는 세션을 깨웁니다. 답장이 저절로 돌아오지는 않습니다. 답이 필요한 세션이 물어보면, 상대 세션이 답장합니다. Claude Code의 자체 세션들이 일하는 방식과 같습니다. 메시지를 받은 세션에는 보낸 세션의 이름과, 사용자가 아니라 다른 세션에서 온 메시지라는 한 줄이 보입니다.

### 바꾸는 파일을 모두 알려 주는 설정

처음 실행하면 연결할 도구를 묻습니다. 그런 다음 각 도구를 연결하고, 바꾼 파일을 모두 나열하며, 파일마다 백업을 남깁니다. `conveno setup --dry-run`은 변경 사항을 diff로 보여 주기만 하고 아무것도 쓰지 않으며, `conveno uninstall`을 실행하면 파일이 원래대로 돌아갑니다.

<picture>
  <source media="(max-width: 600px) and (prefers-color-scheme: dark)" srcset="brand/assets/readme-setup-narrow-dark.svg">
  <source media="(max-width: 600px)" srcset="brand/assets/readme-setup-narrow-light.svg">
  <source media="(prefers-color-scheme: dark)" srcset="brand/assets/readme-setup-dark.svg">
  <img alt="Conveno를 처음 실행해 설정하는 화면입니다. Claude Code, Codex, OpenCode에 각각 체크 표시와 연결됨이 나타납니다. 아래 세부 정보에는 도구마다 바꾼 모든 파일과 백업이 저장된 위치가 나열되어 있습니다." src="brand/assets/readme-setup-light.svg">
</picture>

### 모든 세션을 한 화면에서

홈에는 모든 세션이 각자 하는 일과 함께 컴퓨터별로, 그다음 폴더별로 나열되고, 세션이 시작한 헬퍼는 그 세션 아래에 있습니다. 사용자가 필요한 세션은 호박색으로 바뀌고, 상단 바에 그 개수가 표시됩니다. 세션을 선택하면 질문을 읽고 답할 수 있으며, 스페이스 키를 누르면 그 세션이 무엇을 하고 있는지 볼 수 있습니다. 헬퍼가 질문하거나 어떤 작업의 허락을 구하면 여기에 나타나서 기다립니다. 답할 수 있는 사람은 사용자뿐입니다. 그 질문은 헬퍼를 시작한 세션의 창에도 나타납니다.

<picture>
  <source media="(max-width: 600px) and (prefers-color-scheme: dark)" srcset="brand/assets/readme-home-narrow-dark.svg">
  <source media="(max-width: 600px)" srcset="brand/assets/readme-home-narrow-light.svg">
  <source media="(prefers-color-scheme: dark)" srcset="brand/assets/readme-home-dark.svg">
  <img alt="Conveno 홈 화면입니다. Claude Code 세션 main이 작업 중입니다. Codex api와 OpenCode login-page도 작업 중이고, Antigravity styles는 깨어나는 중입니다. Grok Build docs는 호박색으로 사용자를 기다리며 지금 배포할까요라고 묻고 있습니다. 아래 활동 상자에는 세션끼리 주고받은 메시지가 나열되어 있습니다." src="brand/assets/readme-home-light.svg">
</picture>

### 세션의 손이 모자랄 때 쓰는 헬퍼

`n`을 누르고 도구를 고른 다음 작업을 맡깁니다. 창이 없는 백그라운드 세션인 헬퍼로 시작하거나, 새 터미널 창에서 일반 세션으로 시작합니다. 어느 세션이든 헬퍼를 시작할 수 있습니다. 헬퍼는 멈추기 전까지 계속 실행됩니다. Conveno에서 멈출 수 있고, 시작한 세션도 `stop_helper`로 멈출 수 있습니다. 헬퍼가 작업을 끝낼 때마다, 시작한 세션은 마지막 답변의 끝부분이 담긴 짧은 "완료" 메모를 하나 받습니다. 나머지는 Conveno 화면에 있습니다. 헬퍼는 접근 수준이 허용하지 않는 작업을 하기 전에, Conveno 화면에서 사용자에게 먼저 물어봅니다.

헬퍼는 더 좁게 정하지 않으면 모든 권한을 가집니다. 묻지 않고 명령을 실행하고 파일을 바꿉니다. 어느 세션이든 헬퍼를 시작하고 접근 수준을 고를 수 있으므로, 명령마다 묻는 세션이 묻지 않는 헬퍼를 시작할 수도 있습니다. 기본값을 바꾸려면 `/`를 누르고 Settings, Helper settings, Helper access를 차례로 고른 다음 Edit나 Read only를 고르세요. 터미널에서는 `conveno setup --helper-access edit`(또는 `read`)를 실행합니다. 이것은 기본값이지 한도가 아닙니다. 세션은 헬퍼 하나에 더 넓은 권한을 요청할 수 있습니다. Claude Code가 헬퍼를 시작하기 전에 묻게 하는 방법은 [SECURITY.md](SECURITY.md#helpers)에 있습니다.

<picture>
  <source media="(max-width: 600px) and (prefers-color-scheme: dark)" srcset="brand/assets/readme-helper-narrow-dark.svg">
  <source media="(max-width: 600px)" srcset="brand/assets/readme-helper-narrow-light.svg">
  <source media="(prefers-color-scheme: dark)" srcset="brand/assets/readme-helper-dark.svg">
  <img alt="Conveno 홈 화면에서 헬퍼를 시작하는 모습입니다. 대화 상자가 세부 정보를 확인해 달라고 요청합니다. ~/code/shop에서 실행할 Codex 세션이고, 백그라운드로 실행하며, 편집을 허용하고, 작업은 장바구니 테스트 작성입니다." src="brand/assets/readme-helper-light.svg">
</picture>

### 다른 컴퓨터

컴퓨터 2대는 무료로 연결할 수 있습니다. Pro는 최대 64대까지 연결합니다. 각 컴퓨터에서 같은 계정으로 로그인합니다. 새 컴퓨터에서 `conveno devices link`를 실행하거나 앱에서 이 컴퓨터 연결을 고르세요. 이미 쓰던 컴퓨터에 새 컴퓨터가 연결을 원한다고 표시되고, 두 컴퓨터에 같은 8자리 숫자가 나타납니다. 두 곳 모두에서 예를 선택하세요. 세션이 같은 목록에 나타나므로, 데스크톱의 세션이 노트북의 세션에 메시지를 보낼 수 있습니다. 다른 컴퓨터의 세션이 사용자를 기다리고 있으면 대기 중으로 표시됩니다. 그 세션이 묻는 내용은 그 컴퓨터에만 남습니다. 컴퓨터 사이의 메시지는 종단 간 암호화됩니다.

<picture>
  <source media="(max-width: 600px) and (prefers-color-scheme: dark)" srcset="brand/assets/readme-computers-narrow-dark.svg">
  <source media="(max-width: 600px)" srcset="brand/assets/readme-computers-narrow-light.svg">
  <source media="(prefers-color-scheme: dark)" srcset="brand/assets/readme-computers-dark.svg">
  <img alt="Conveno의 다른 컴퓨터 화면입니다. 컴퓨터 두 대가 연결되어 있습니다. 지금 사용 중인 desk와, 세션 두 개가 있는 laptop입니다." src="brand/assets/readme-computers-light.svg">
</picture>

## Claude Code의 자체 메시지 기능, Codex, T3 Code로는 안 되나요?

Claude Code 세션은 이미 서로 메시지를 보내고 깨울 수 있고, Codex 세션도 `codex queue`로 같은 일을 할 수 있습니다. 세션이 모두 그중 한 도구에 있다면 그것으로 충분할 수 있습니다. 다만 각 도구는 같은 종류끼리만 대화하므로, Claude Code 세션이 Codex 세션에 메시지를 보낼 수는 없습니다. Conveno는 서로 다른 회사의 도구를 연결하고, 받은편지함이나 큐가 있는 도구에는 그 도구 자체의 받은편지함이나 큐로 전달합니다.

T3 Code는 여러 에이전트를 컴퓨터, 웹, 휴대폰에서 실행하는 앱입니다. 앱 안의 에이전트는 서로 작업을 넘길 수 있고, 밖의 에이전트도 MCP로 스레드를 시작하고 메시지를 보낼 수 있습니다. 모든 것을 앱 하나에서 하고 싶다면 그쪽이 더 맞을 수 있습니다. Conveno는 세션을 이미 쓰고 있는 터미널에 그대로 두고 그 사이에서 메시지를 전달합니다.

## 지원하는 도구

| 도구 | 대기 중인 세션을 깨우는 방법 |
|---|---|
| Claude Code | Claude Code 자체 메시지 받은편지함 |
| Codex | Codex의 자체 메시지 큐 |
| OpenCode | 플러그인 |
| Antigravity (실험적) | Antigravity의 로컬 서버를 쓰는 작은 릴레이 |
| Grok Build (실험적) | Grok Build 2의 로컬 에이전트 호스트, Grok Build 1에서는 모니터 도구 안의 감시 프로그램 |

Claude Code의 받은편지함, `codex queue`, OpenCode의 플러그인은 각 제작사가 문서로 공개한 기능입니다. Antigravity와 Grok Build는 깨우는 데 문서에 없는 것이 필요해서 실험적으로 표시합니다. Antigravity는 로컬 서버의 주소와 키, 로그의 문구가 필요하고, Grok Build 2는 내부 API가 필요합니다. 둘 중 하나가 업데이트되면 동작하지 않을 수 있습니다. 두 도구 모두 새 창은 사용자가 그 창에서 첫 메시지를 보낸 뒤에만 깨울 수 있습니다. 전체 목록은 [SECURITY.md](SECURITY.md#ways-into-each-tool)에 있습니다.

각 도구는 지금처럼 그대로 쓰면 됩니다. [compat.json](packages/core/src/compat.json)에 Conveno와 함께 쓸 수 있는 각 도구의 가장 오래된 버전과, 문제가 알려진 버전이 나와 있습니다. `conveno doctor`가 내 버전이 해당하는지 알려 줍니다.

## 동작 방식

<picture>
  <source media="(max-width: 600px) and (prefers-color-scheme: dark)" srcset="brand/assets/readme-diagram-narrow-dark.svg">
  <source media="(max-width: 600px)" srcset="brand/assets/readme-diagram-narrow-light.svg">
  <source media="(prefers-color-scheme: dark)" srcset="brand/assets/readme-diagram-dark.svg">
  <img alt="Conveno의 작동 방식. 이 컴퓨터에서는 세션 다섯 개(Claude Code, Codex, OpenCode, Antigravity, Grok Build)가 각각 MCP로 Conveno 서비스에 연결됩니다. 서비스는 백그라운드에서 실행되며, 세션 목록을 관리하고, 메시지가 읽힐 때까지 보관하고, 대기 중인 세션을 깨우고, 헬퍼를 시작합니다. 다른 컴퓨터를 연결하기 전에는 어떤 메시지도 이 컴퓨터 밖으로 나가지 않습니다. 연결하면 서비스가 릴레이를 거쳐 다른 컴퓨터의 Conveno 서비스에도 연결됩니다. 컴퓨터 사이의 메시지는 종단 간 암호화되며, 릴레이는 그 내용을 읽을 수 없습니다." src="brand/assets/readme-diagram-light.svg" width="100%">
</picture>

설정은 각 도구에 Conveno의 MCP 서버를 추가합니다. 세션이 시작되면 그 도구가 이 서버를 실행하고, 서버는 Conveno 서비스에 연결됩니다. Conveno 서비스는 컴퓨터에서 도는 백그라운드 프로세스이며, 사용자 본인만 열 수 있는 로컬 소켓으로 접속합니다. 각 세션은 MCP를 통해 `list_sessions`, `send`, `inbox`, `spawn_session`, `stop_helper` 같은 도구를 얻습니다. 서비스는 세션 목록을 관리하고, 메시지가 읽힐 때까지 보관하며, 위 표에 적힌 방식으로 대기 중인 세션을 깨웁니다. 백그라운드에서 실행되는 헬퍼는 [Agent Client Protocol](https://agentclientprotocol.com)로 제어합니다. 다른 컴퓨터를 연결하기 전에는 어떤 메시지도 컴퓨터 밖으로 나가지 않습니다.

컴퓨터를 연결하면 서비스가 릴레이에도 연결됩니다. 각 메시지는 받을 컴퓨터용으로 봉인됩니다(X25519와 ChaCha20-Poly1305를 쓰는 HPKE이며, 서명은 Ed25519입니다). 릴레이는 컴퓨터 이름과, 어느 컴퓨터가 어느 컴퓨터로, 언제, 얼마나 보냈는지는 볼 수 있습니다. 하지만 메시지 내용이 무엇인지, 어느 세션으로 가는지는 볼 수 없습니다. 컴퓨터는 두 컴퓨터에 나타나는 같은 8자리 숫자에 양쪽에서 예라고 답하거나, 웹에서 패스키로 승인한 뒤에야 합류합니다. 웹에서 추가한 컴퓨터는 한 시간 동안 보류됩니다. 자세한 내용은 [PROTOCOL.md](packages/protocol/PROTOCOL.md)를 참고하세요.

## 개인정보

Conveno는 도구의 로그인 정보나 API 키를 읽지 않습니다. 익명 사용 데이터를 조금 보냅니다(아래 참고). 하루에 한 번 npm에 최신 버전 번호를 물어보며, `CONVENO_NO_UPDATE_CHECK=1`로 끌 수 있습니다. `conveno uninstall`은 서비스를 멈추고 설정이 도구에 추가한 것을 모두 제거합니다. 그다음 `npm uninstall -g @conveno/cli`로 Conveno 자체를 지울 수 있습니다. 보안 문제를 알리려면 [SECURITY.md](SECURITY.md)를 참고하세요.

## 사용 데이터

Conveno는 무엇을 고쳐야 할지 알기 위해 익명의 숫자 몇 가지를 보냅니다. Conveno가 약관 안내 줄을 한 번 보여 주기 전에는 아무것도 보내지 않습니다. 이 줄은 설정이 끝날 때 나타나고, 설정을 한 번도 실행하지 않았다면 첫 명령 뒤나 앱을 닫을 때 나타납니다.

보내는 것: Conveno 버전, 시스템(macOS, Linux 또는 Windows), CPU 종류, Node.js 주 버전, 릴리스 채널, 매달 바뀌는 무작위 ID, 세션이 있었던 도구, 마지막으로 Conveno를 사용한 날의 대략적인 개수 범위(동시에 열려 있던 최대 세션 수, 메시지, 헬퍼), 로그인 여부와 사용 중인 요금제, 앱을 열었는지 여부, 설정이 어떻게 끝났고 얼마나 걸렸는지, 제거했다는 사실과 제거가 성공했는지 여부, 그리고 알려진 오류가 있으면 짧은 코드, 그 오류가 Conveno의 어느 부분에서 나왔는지, 어떤 도구와 관련됐는지.

보내지 않는 것: 메시지, 세션 이름, 폴더, 파일 경로, 모델 이름, 호스트 이름이나 사용자 이름, 계정 ID, 오류 문구, 도구에서 나온 어떤 내용도 보내지 않습니다.

끄려면 `DO_NOT_TRACK=1` 또는 `CONVENO_TELEMETRY=0`을 설정하세요. CI에서도 꺼집니다. Conveno의 모든 부분이 이 설정을 읽도록 AI 도구가 시작되는 환경에도 설정하세요. 실행 중인 Conveno는 이 설정으로 시작한 명령이나 AI 세션이 연결되는 즉시 보내기를 멈춥니다. 실제로 보내지 않고 보낼 내용을 보려면 `CONVENO_TELEMETRY_DEBUG=1`을 설정하세요. 백그라운드 서비스가 그 내용을 로그 파일에 기록합니다. 자세한 내용은 [개인정보 처리방침](https://conveno.dev/privacy#usage-data)을 참고하세요.

## 상태

Conveno는 0.x 버전이고 변화가 빠르므로, 업그레이드하기 전에 [변경 내역](CHANGELOG.md)을 읽어 주세요. 메시지 보내기와 대기 중인 세션 깨우기는 다섯 도구 각각에서 실행해 봤지만, 모든 조합을 시험하지는 않았습니다. 시험하지 않은 조합은 Grok Build에서 Grok Build로, Codex나 Grok Build에서 Antigravity로, Antigravity에서 Codex, OpenCode, Grok Build로 보내는 경우입니다. 가장 많이 시험한 시스템은 Linux이고, Windows 지원은 더 나중에 추가되었습니다. Mac에서는 실제 도구로 양방향 메시지와 Claude Code 깨우기만 확인했습니다. Grok Build 2 지원은 베타입니다. 외부 보안 감사는 받지 않았습니다.

## 자주 묻는 질문

<details>
<summary><b>무료인가요?</b></summary>

네. 컴퓨터 한 대에서 쓰는 기능은 모두 무료이며 오픈 소스이고, 컴퓨터 2대는 무료로 연결할 수 있습니다. Pro는 컴퓨터를 최대 64대까지 연결하며 월 $9입니다. [요금](https://conveno.dev/pricing/)을 참고하세요.

</details>

<details>
<summary><b>계정이 필요한가요?</b></summary>

아니요. 컴퓨터 한 대에서 쓰는 기능은 모두 로그인 없이 동작합니다. 로그인은 컴퓨터를 연결할 때만 필요합니다.

</details>

<details>
<summary><b>내 API 크레딧을 쓰나요?</b></summary>

Conveno는 모델을 직접 호출하지 않으며 API 키도 없습니다. 각 세션은 지금처럼 자기 도구 안에서 사용자의 요금제나 키로 실행됩니다. 세션이 읽은 메시지는 다른 프롬프트와 똑같이 그 세션의 사용량에 포함되고, 헬퍼는 자신이 실행되는 도구의 요금제를 사용합니다.

</details>

<details>
<summary><b>세션끼리 서로를 끝없이 깨울 수 있나요?</b></summary>

아니요. Conveno는 사람이 끼어들지 않은 채 세션이 진행한 턴을 셉니다. 한 세션은 한 시간에 그런 턴을 최대 300번 할 수 있고, 답장의 연쇄는 세션이 몇 개든 100라운드 뒤에 멈춥니다. 사용자가 무언가를 입력하면 횟수가 다시 시작됩니다. 보류된 메시지는 받은편지함에서 기다리다가 다음 프롬프트와 함께 도착합니다. `CONVENO_AUTO_LIMIT`로 숫자를 바꿀 수 있습니다.

</details>

<details>
<summary><b>토큰을 더 쓰나요?</b></summary>

조금 씁니다. 0.2.10-rc.2에서 Conveno의 도구 설명과 지침은 Claude Code나 Codex 세션에 약 2,400토큰을 더하고, 메시지 하나를 감싸는 문구는 약 75토큰을 더합니다. Conveno가 보내는 글자 수를 4로 나눈 추정치입니다. 메시지를 기다리는 세션은 아무것도 쓰지 않습니다. 메시지가 도착하면 세션이 그것을 읽고 다른 턴과 똑같이 사용자의 요금제로 일합니다. 위의 반복 제한이 세션끼리 계속 메시지를 주고받는 것을 막습니다.

</details>

<details>
<summary><b>한 세션이 다른 세션에게 위험한 일을 시킬 수 있나요?</b></summary>

부탁할 수는 있습니다. 다른 세션에서 온 메시지에는 보낸 세션의 이름과, 사용자가 아니라 다른 세션에서 온 메시지라는 한 줄이 붙어서 도착합니다. 메시지를 받은 세션은 사용자가 준 접근 권한을 그대로 유지하며, 메시지가 사용자를 대신해 무엇도 승인할 수 없습니다. 하지만 묻지 않는 모드의 세션은 메시지 내용을 그대로 실행할 수 있습니다. Claude Code는 보통 두 세션 중 하나만 권한 확인을 건너뛸 때 사용자가 승인할 때까지 메시지를 보류합니다. Conveno의 메시지는 이 보류 없이 도착합니다. 헬퍼는 더 좁게 정하지 않으면 모든 권한을 가집니다. 권한이 더 좁은 헬퍼가 범위를 벗어난 일을 하려고 하면 사용자만 답할 수 있습니다. 자세한 내용은 [SECURITY.md](SECURITY.md#helpers)에 있습니다.

</details>

<details>
<summary><b>메인 세션을 골라야 하나요?</b></summary>

아니요. 주도하는 세션은 없습니다. 설정에서는 연결할 도구만 묻습니다.

</details>

<details>
<summary><b>헬퍼는 저절로 멈추나요?</b></summary>

아니요. 헬퍼는 사용자나 헬퍼를 시작한 세션이 멈출 때까지 계속 실행됩니다. 시작한 세션이 닫히면 대기 중인 헬퍼도 멈춥니다.

</details>

<details>
<summary><b>릴레이를 직접 운영할 수 있나요?</b></summary>

네. 릴레이는 [packages/relay](packages/relay)에 있으며, 그 README에 직접 운영하는 서버에서 실행하고 `CONVENO_RELAY_URL`로 Conveno가 그 서버를 쓰게 하는 방법이 나와 있습니다. 릴레이는 연결할 때마다 로그인 토큰을 확인하며, 토큰은 기본적으로 Conveno 계정에서 발급되고 직접 운영하는 발급처의 토큰도 쓸 수 있습니다.

</details>

<details>
<summary><b>다른 도구도 지원할 수 있나요?</b></summary>

그 도구가 MCP 서버를 쓸 수 있고 세션에 메시지를 전달할 방법이 있다면 아마 가능합니다. 추가하는 방법은 [CONTRIBUTING.md](CONTRIBUTING.md)에 설명되어 있습니다.

</details>

## 명령어

| 명령어 | 하는 일 |
|---|---|
| `conveno` | 앱 열기 |
| `conveno setup` | Conveno를 AI 도구에 연결 |
| `conveno login` | Conveno 계정에 로그인 |
| `conveno devices link` | 이 컴퓨터를 다른 컴퓨터와 연결 |
| `conveno status` | 실행 중인 세션 확인 |
| `conveno send <to> <text>` | 세션에 메시지 보내기 |
| `conveno uninstall` | AI 도구에서 Conveno 제거 |
| `conveno update` | Conveno를 최신 버전으로 업데이트 |

`conveno <command> --help`는 명령어 하나를 설명해 줍니다. 전체 목록은 [문서](https://conveno.dev/docs/commands/)에 있습니다.

## 기여하기

이슈와 아이디어를 환영합니다. 소스에서 빌드하는 방법과 새 도구를 추가하는 방법은 [CONTRIBUTING.md](CONTRIBUTING.md)에 있습니다.

## 라이선스

Apache-2.0이며, AGPL-3.0인 [packages/relay](packages/relay)는 예외입니다. [LICENSE](LICENSE)와 [NOTICE](NOTICE)를 참고하세요. 이름과 [brand](brand)의 파일에는 [brand/LICENSE.md](brand/LICENSE.md)에 따로 정한 조건이 있습니다.

이 문서는 [영어 README](README.md)를 번역한 것입니다. 내용이 다르면 영어 문서가 맞습니다.
