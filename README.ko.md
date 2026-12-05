<!-- source: README.md sha256:7db9e57ba42c5865bb1a6467a7c583eb9835ffb2feb13a0e96981bc1a5d0f5d9 synced: 2026-12-05 -->
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="brand/assets/readme-hero-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="brand/assets/readme-hero-light.svg">
  <img alt="Conveno: Every AI coding session, in one meeting." src="brand/assets/readme-hero-light.svg" width="100%">
</picture>

**여러 AI 코딩 세션을 하나의 팀처럼.**

[![CI](https://github.com/0xPixelNinja/conveno/actions/workflows/ci.yml/badge.svg)](https://github.com/0xPixelNinja/conveno/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/@conveno/cli?color=2346D9&label=npm)](https://www.npmjs.com/package/@conveno/cli)
[![License: Apache-2.0](https://img.shields.io/badge/license-Apache--2.0-2346D9)](LICENSE)

[문서](https://conveno.dev/docs/) · [웹사이트](https://conveno.dev) · [Pro](https://conveno.dev/pricing/) · [Issues](https://github.com/0xPixelNinja/conveno/issues) · [Discussions](https://github.com/0xPixelNinja/conveno/discussions)

<p align="center"><a href="README.md">English</a> | <a href="README.zh-CN.md">简体中文</a> | <a href="README.ja.md">日本語</a> | <b>한국어</b> | <a href="README.es.md">Español</a> | <a href="README.pt-BR.md">Português (BR)</a></p>

<p align="center"><sub>이 번역은 <a href="README.md">영어 원문</a>보다 늦게 반영될 수 있습니다. 내용은 영어 원문을 기준으로 합니다.</sub></p>

## 설치

```sh
npm i -g @conveno/cli
conveno
```

Node 24 이상이 필요하고, macOS, Linux, Windows에서 동작합니다. 처음 실행하면 어떤 도구를 쓰는지, 어느 세션을 리더(lead)로 둘지 묻습니다. 그다음부터는 모든 세션이 보이는 홈 화면이 열립니다.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="brand/assets/readme-home-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="brand/assets/readme-home-light.svg">
  <img alt="터미널에 표시된 Conveno 홈 화면. Claude Code 세션 boss가 리더로 작업을 계획하고 있습니다. 그 아래에서 Codex api와 OpenCode login-page는 작업 중이고, Antigravity styles는 깨어나는 중입니다. Grok Build docs는 호박색으로 표시되어 '지금 게시할까요?'라는 질문에 대한 답을 기다립니다. 아래 활동 상자에는 세션끼리 주고받은 메시지가 나옵니다." src="brand/assets/readme-home-light.svg" width="100%">
</picture>

## 하는 일

- 세션 하나가 리더가 되어 작업을 나누고 다른 세션에 맡깁니다.
- 쉬고 있는 세션은 메시지가 오면 알아서 깨어납니다.
- 리더는 아래 표의 어떤 도구로든 보조 세션을 백그라운드에서 띄울 수 있습니다.
- 세션이 물어볼 것이 있으면 호박색으로 표시되어 바로 눈에 띕니다.
- 각 도구는 지금처럼, 내 로그인 그대로 쓰면 됩니다.

## 지원 도구

| 도구 | 쉴 때 깨우기 | 방법 |
|---|---|---|
| Claude Code | 가능 | 새 메시지를 기다리는 hook |
| Codex | 가능 | Codex 자체 큐 |
| OpenCode | 가능 | 작은 플러그인 |
| Antigravity | 가능 | 백그라운드에서 도는 릴레이(`conveno agy-relay`) |
| Grok | 가능 | Grok의 monitor 도구에서 도는 감시 프로그램(`conveno watch`) |

setup은 무엇이든 쓰기 전에 바뀌는 내용을 먼저 보여 줍니다. 도구마다 무엇을 추가하는지는 [문서](https://conveno.dev/docs/clis/)에, 확인을 마친 버전은 [compat.json](packages/core/src/compat.json)에 있습니다.

## 다른 컴퓨터 연결(Pro)

Conveno Pro를 쓰면 노트북, 데스크톱, 서버에 있는 세션이 하나의 팀으로 일합니다. 메시지는 릴레이를 거치지만, 릴레이는 종단 간 암호화로 봉인된 메시지만 전달하고 그 내용은 읽을 수 없습니다. Pro는 월 9달러(영국 7파운드, EU 9유로)이고 14일 무료 체험이 있습니다(시작할 때 카드 등록이 필요합니다). 관리는 [app.conveno.dev](https://app.conveno.dev)에서 합니다. 나머지 기능은 계정 없이 쓸 수 있습니다.

## 개인정보와 제거

- Conveno는 API 키나 도구 로그인 정보를 읽거나, 저장하거나, 보내지 않습니다.
- 텔레메트리가 없습니다. Conveno는 하루에 한 번 npm에서 업데이트를 확인하며, `CONVENO_NO_UPDATE_CHECK=1`로 끌 수 있습니다. Pro를 쓰지 않으면 그 밖의 데이터는 내 컴퓨터 밖으로 나가지 않습니다.
- `conveno uninstall`을 실행하면 setup이 추가한 것을 모두 지웁니다.
- 보안 문제를 발견했다면 [SECURITY.md](SECURITY.md)를 봐 주세요.

## 명령어

| 명령어 | 하는 일 |
|---|---|
| `conveno` | 앱 열기 |
| `conveno setup` | Conveno를 AI 도구에 연결 |
| `conveno status` | 실행 중인 세션 보기 |
| `conveno send <to> <text>` | 세션에 메시지 보내기 |
| `conveno uninstall` | AI 도구에서 Conveno 제거 |

`conveno <command> --help`로 명령어 하나의 자세한 설명을 볼 수 있습니다. 더 많은 내용은 [문서](https://conveno.dev/docs/commands/)에 있습니다.

## 기여하기

Conveno는 아직 젊은 프로젝트라 빠르게 바뀌고 있습니다. 이슈와 아이디어는 언제든 환영합니다. 소스에서 빌드하는 방법, 모든 변경이 따르는 규칙, 새 도구를 추가하는 방법은 [CONTRIBUTING.md](CONTRIBUTING.md)에 있습니다.

## 라이선스

코드는 Apache-2.0입니다. 단, [packages/relay](packages/relay)의 릴레이는 AGPL-3.0입니다. 자세한 내용은 [LICENSE](LICENSE)와 [NOTICE](NOTICE)를 보세요.
이름과 [brand](brand) 안의 파일은 이 라이선스에 포함되지 않으며, 조건은 [brand/LICENSE.md](brand/LICENSE.md)에 있습니다.
