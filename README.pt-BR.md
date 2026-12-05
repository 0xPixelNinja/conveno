<!-- source: README.md sha256:9e570f23d6f4db7d4d9239093765b5fa907e26c679775d846462744f454d77dc synced: 2026-12-05 -->
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="brand/assets/lockup-horizontal-dark.svg">
  <img alt="Conveno" src="brand/assets/lockup-horizontal-light.svg" height="56">
</picture>

O Conveno faz suas sessões de programação com IA trocarem mensagens entre si. Uma sessão lidera e distribui o trabalho. As outras o pegam, mesmo quando estão ociosas, e perguntam a você quando precisam de uma decisão.

[![CI](https://github.com/0xPixelNinja/conveno/actions/workflows/ci.yml/badge.svg)](https://github.com/0xPixelNinja/conveno/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/@conveno/cli?color=2346D9&label=npm)](https://www.npmjs.com/package/@conveno/cli)
[![License: Apache-2.0](https://img.shields.io/badge/license-Apache--2.0-2346D9)](LICENSE)

[Docs](https://conveno.dev/docs/) · [Website](https://conveno.dev) · [Discussions](https://github.com/0xPixelNinja/conveno/discussions)

[English](README.md) · [简体中文](README.zh-CN.md) · [日本語](README.ja.md) · [한국어](README.ko.md) · [Español](README.es.md) · **Português (BR)**

<picture>
  <source media="(max-width: 600px) and (prefers-color-scheme: dark)" srcset="brand/assets/readme-demo-narrow-dark.svg">
  <source media="(max-width: 600px)" srcset="brand/assets/readme-demo-narrow-light.svg">
  <source media="(prefers-color-scheme: dark)" srcset="brand/assets/readme-demo-dark.svg">
  <img alt="Gravação da tela inicial do Conveno. A líder, uma sessão do Claude Code, envia tarefas para sessões do Codex, OpenCode, Antigravity e Grok Build, e cada uma acorda e começa a trabalhar. A sessão do Grok Build fica âmbar e pergunta: publicar agora? Você a seleciona, responde que sim, que publique, e ela volta ao trabalho." src="brand/assets/readme-demo-light.svg" width="100%">
</picture>

## Instalação

```sh
npm install -g @conveno/cli
conveno
```

Você precisa do Node 24 ou posterior, no macOS, Linux ou Windows. Na primeira execução, ele pergunta quais ferramentas você usa e qual sessão deve liderar. Antes de alterar a configuração de uma ferramenta, mostra cada arquivo e pede sua confirmação. O [guia de primeiros passos](https://conveno.dev/docs/getting-started/) tem os detalhes.

## Ferramentas compatíveis

| Ferramenta | Como uma sessão ociosa acorda |
|---|---|
| Claude Code | Um hook |
| Codex | A fila de mensagens do próprio Codex |
| OpenCode | Um plugin |
| Antigravity | Um pequeno relay que roda ao lado dele |
| Grok Build | Um observador na ferramenta de monitor do Grok |

Você continua usando cada ferramenta como hoje, com o seu próprio login. O líder também pode iniciar sessões auxiliares em qualquer uma delas, em segundo plano ou em uma janela que você possa acompanhar. O [compat.json](packages/core/src/compat.json) lista as versões com as quais o Conveno foi testado.

## Como funciona

Cada sessão se conecta a um pequeno serviço no seu computador, e o serviço repassa as mensagens. Com o [Conveno Pro](https://conveno.dev/pricing/), as sessões dos seus outros computadores entram no mesmo time. As mensagens entre computadores são criptografadas de ponta a ponta, então o relay que as transporta não consegue lê-las. Todo o resto funciona sem conta.

## Privacidade

O Conveno não tem telemetria e nunca lê os logins nem as chaves de API das suas ferramentas. Uma vez por dia, ele pergunta ao npm qual é a versão mais recente; `CONVENO_NO_UPDATE_CHECK=1` desativa isso. `conveno uninstall` para o serviço e remove tudo o que o setup adicionou às suas ferramentas. Para relatar um problema de segurança, veja [SECURITY.md](SECURITY.md).

## Comandos

| Comando | O que faz |
|---|---|
| `conveno` | Abre o app |
| `conveno setup` | Conecta o Conveno às suas ferramentas de IA |
| `conveno status` | Mostra quais sessões estão em execução |
| `conveno send <to> <text>` | Envia uma mensagem para uma sessão |
| `conveno uninstall` | Remove o Conveno das suas ferramentas de IA |

`conveno <command> --help` explica um comando. A [documentação](https://conveno.dev/docs/commands/) lista todos.

## Contribuindo

Issues e ideias são bem-vindos. O [CONTRIBUTING.md](CONTRIBUTING.md) explica como compilar a partir do código-fonte e como adicionar uma ferramenta nova.

## Licença

Apache-2.0, exceto o [packages/relay](packages/relay), que é AGPL-3.0. Veja [LICENSE](LICENSE) e [NOTICE](NOTICE). O nome e os arquivos em [brand](brand) têm termos próprios em [brand/LICENSE.md](brand/LICENSE.md).

Esta é uma tradução do [README em inglês](README.md). Se houver diferenças, o README em inglês é o correto.
