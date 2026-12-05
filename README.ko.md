<!-- source: README.md sha256:cff614c0cd27a2318ff8a7cbc22553658e524cb95e211d21fcb1b38e8797c3dc synced: 2026-12-05 -->
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="brand/assets/lockup-horizontal-dark.svg">
  <img alt="Conveno" src="brand/assets/lockup-horizontal-light.svg" height="56">
</picture>

Conveno는 AI 코딩 세션끼리 서로 메시지를 주고받게 해 줍니다. 한 세션이 리더가 되어 작업을 나눠 주고, 나머지 세션은 대기 중이어도 그 작업을 받아 처리하며, 결정이 필요하면 사용자에게 물어봅니다.

[![CI](https://github.com/0xPixelNinja/conveno/actions/workflows/ci.yml/badge.svg)](https://github.com/0xPixelNinja/conveno/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/@conveno/cli?color=2346D9&label=npm)](https://www.npmjs.com/package/@conveno/cli)
[![License: Apache-2.0](https://img.shields.io/badge/license-Apache--2.0-2346D9)](LICENSE)

[Docs](https://conveno.dev/docs/) · [Website](https://conveno.dev) · [Discussions](https://github.com/0xPixelNinja/conveno/discussions)

[English](README.md) · [简体中文](README.zh-CN.md) · [日本語](README.ja.md) · **한국어** · [Español](README.es.md) · [Português (BR)](README.pt-BR.md)

<picture>
  <source media="(max-width: 600px) and (prefers-color-scheme: dark)" srcset="brand/assets/readme-demo-narrow-dark.svg">
  <source media="(max-width: 600px)" srcset="brand/assets/readme-demo-narrow-light.svg">
  <source media="(prefers-color-scheme: dark)" srcset="brand/assets/readme-demo-dark.svg">
  <img alt="Conveno 홈 화면 녹화 영상입니다. 리더인 Claude Code 세션이 Codex, OpenCode, Antigravity, Grok Build 세션에 작업을 보내면, 각 세션이 깨어나 작업을 시작합니다. Grok Build 세션이 호박색으로 바뀌며 지금 배포할까요라고 묻습니다. 그 세션을 선택해 예, 배포하세요라고 답하면 다시 작업에 들어갑니다." src="brand/assets/readme-demo-light.svg" width="100%">
</picture>

## 설치

```sh
npm install -g @conveno/cli
conveno
```

Node 24 이상이 필요하며, macOS, Linux, Windows에서 사용할 수 있습니다. 처음 실행하면 어떤 도구를 쓰는지, 어느 세션을 리더로 할지 묻습니다. 도구의 설정을 바꾸기 전에는 해당 파일을 하나씩 보여 주고 확인을 받습니다. 자세한 내용은 [시작하기](https://conveno.dev/docs/getting-started/)를 참고하세요.

## 지원하는 도구

| 도구 | 대기 중인 세션을 깨우는 방법 |
|---|---|
| Claude Code | 훅 |
| Codex | `codex queue` |
| OpenCode | 플러그인 |
| Antigravity | `conveno agy-relay` (대화 안에서 실행되는 동안) |
| Grok Build | `conveno watch` (Grok의 모니터에서 실행되는 동안) |

각 도구는 지금처럼 본인의 로그인으로 계속 쓰면 됩니다. 리더는 이 도구들 중 어느 것에서든 보조 세션을 시작할 수 있으며, 백그라운드로 실행해도 되고 직접 볼 수 있는 창에서 실행해도 됩니다. Conveno를 테스트한 버전은 [compat.json](packages/core/src/compat.json)에 나와 있습니다.

## 동작 방식

각 세션은 컴퓨터에서 실행되는 작은 서비스에 연결되고, 이 서비스가 메시지를 전달합니다. [Conveno Pro](https://conveno.dev/pricing/)를 쓰면 다른 컴퓨터의 세션도 같은 팀에 들어올 수 있습니다. 컴퓨터 사이의 메시지는 종단 간 암호화되므로, 메시지를 중계하는 릴레이는 내용을 읽을 수 없습니다. 그 밖의 기능은 계정 없이 동작합니다.

## 개인정보

Conveno에는 텔레메트리가 없으며, 도구의 로그인 정보나 API 키를 읽지 않습니다. 하루에 한 번 npm에 최신 버전 번호를 물어보는데, `CONVENO_NO_UPDATE_CHECK=1`로 끌 수 있습니다. `conveno uninstall`은 서비스를 멈추고, setup이 도구에 추가한 모든 것을 제거합니다. 보안 문제를 알리려면 [SECURITY.md](SECURITY.md)를 참고하세요.

## 명령어

| 명령어 | 하는 일 |
|---|---|
| `conveno` | 앱 열기 |
| `conveno setup` | Conveno를 AI 도구에 연결 |
| `conveno status` | 실행 중인 세션 확인 |
| `conveno send <to> <text>` | 세션에 메시지 보내기 |
| `conveno uninstall` | AI 도구에서 Conveno 제거 |

`conveno <command> --help`는 명령어 하나를 설명합니다. 전체 목록은 [문서](https://conveno.dev/docs/commands/)에 있습니다.

## 기여하기

이슈와 아이디어는 언제든 환영합니다. 소스에서 빌드하는 방법과 새 도구를 추가하는 방법은 [CONTRIBUTING.md](CONTRIBUTING.md)에 있습니다.

## 라이선스

Apache-2.0이며, [packages/relay](packages/relay)만 AGPL-3.0입니다. [LICENSE](LICENSE)와 [NOTICE](NOTICE)를 참고하세요. 이름과 [brand](brand)의 파일에는 [brand/LICENSE.md](brand/LICENSE.md)에 따로 정한 조건이 있습니다.

이 문서는 [영어 README](README.md)를 번역한 것입니다. 내용이 다르면 영어 문서가 맞습니다.
