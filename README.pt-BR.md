<!-- source: README.md sha256:7db9e57ba42c5865bb1a6467a7c583eb9835ffb2feb13a0e96981bc1a5d0f5d9 synced: 2026-12-05 -->
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="brand/assets/readme-hero-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="brand/assets/readme-hero-light.svg">
  <img alt="Conveno: Every AI coding session, in one meeting." src="brand/assets/readme-hero-light.svg" width="100%">
</picture>

**Suas sessões de programação com IA, trabalhando como uma só equipe.**

[![CI](https://github.com/0xPixelNinja/conveno/actions/workflows/ci.yml/badge.svg)](https://github.com/0xPixelNinja/conveno/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/@conveno/cli?color=2346D9&label=npm)](https://www.npmjs.com/package/@conveno/cli)
[![License: Apache-2.0](https://img.shields.io/badge/license-Apache--2.0-2346D9)](LICENSE)

[Documentação](https://conveno.dev/docs/) · [Site](https://conveno.dev) · [Pro](https://conveno.dev/pricing/) · [Issues](https://github.com/0xPixelNinja/conveno/issues) · [Discussions](https://github.com/0xPixelNinja/conveno/discussions)

<p align="center"><a href="README.md">English</a> | <a href="README.zh-CN.md">简体中文</a> | <a href="README.ja.md">日本語</a> | <a href="README.ko.md">한국어</a> | <a href="README.es.md">Español</a> | <b>Português (BR)</b></p>

<p align="center"><sub>Esta tradução pode estar atrasada em relação à <a href="README.md">versão em inglês</a>. Em caso de diferença, vale a versão em inglês.</sub></p>

## Instalação

```sh
npm i -g @conveno/cli
conveno
```

Precisa do Node 24 ou mais recente, no macOS, Linux ou Windows. Na primeira vez, o Conveno pergunta quais ferramentas você usa e qual sessão vai ser a líder (lead). Depois disso, ele abre numa tela inicial com todas as suas sessões.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="brand/assets/readme-home-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="brand/assets/readme-home-light.svg">
  <img alt="A tela inicial do Conveno num terminal. A sessão boss do Claude Code é a líder e está planejando o trabalho. Abaixo dela, api do Codex e login-page do OpenCode estão trabalhando, e styles do Antigravity está acordando. docs do Grok Build está esperando por você, em âmbar, com a pergunta: publicar agora? Uma caixa de atividade embaixo mostra as mensagens que as sessões trocaram entre si." src="brand/assets/readme-home-light.svg" width="100%">
</picture>

## O que ele faz

- Uma sessão é a líder. Ela divide o trabalho e passa para as outras.
- Sessões paradas acordam sozinhas quando chega uma mensagem.
- A líder pode iniciar sessões auxiliares em segundo plano, em qualquer uma das ferramentas abaixo.
- Quando uma sessão tem uma pergunta para você, ela aparece em âmbar para você notar logo.
- Você continua usando cada ferramenta do jeito de sempre, com o seu próprio login.

## Funciona com

| Ferramenta | Acorda quando parada | Como |
|---|---|---|
| Claude Code | Sim | Um hook que escuta novas mensagens |
| Codex | Sim | A fila própria do Codex |
| OpenCode | Sim | Um pequeno plugin |
| Antigravity | Sim | Um relay rodando em segundo plano (`conveno agy-relay`) |
| Grok | Sim | Um observador na ferramenta monitor dele (`conveno watch`) |

A configuração mostra cada alteração antes de gravar qualquer coisa. A [documentação](https://conveno.dev/docs/clis/) lista o que ela adiciona em cada ferramenta, e o [compat.json](packages/core/src/compat.json) lista as versões em que foi testada.

## Seus outros computadores (Pro)

Com o Conveno Pro, as sessões do seu notebook, do seu desktop e dos seus servidores trabalham como uma só equipe. As mensagens passam por um relay que só transporta mensagens lacradas, com criptografia de ponta a ponta, que ele não consegue ler. O Pro custa US$ 9 por mês (£ 7 no Reino Unido, € 9 na UE) com 14 dias de teste grátis (é preciso um cartão para começar). Você gerencia tudo em [app.conveno.dev](https://app.conveno.dev). Todo o resto funciona sem conta.

## Privacidade e remoção

- O Conveno nunca lê, guarda nem envia suas chaves de API ou o login das suas ferramentas.
- Sem telemetria. O Conveno consulta o npm uma vez por dia para ver se há atualizações, e você pode desativar isso com `CONVENO_NO_UPDATE_CHECK=1`. Sem o Pro, nada mais sai do seu computador.
- `conveno uninstall` remove tudo o que a configuração adicionou.
- Encontrou um problema de segurança? Veja o [SECURITY.md](SECURITY.md).

## Comandos

| Comando | O que faz |
|---|---|
| `conveno` | Abre o app |
| `conveno setup` | Conecta o Conveno às suas ferramentas de IA |
| `conveno status` | Mostra quais sessões estão rodando |
| `conveno send <to> <text>` | Envia uma mensagem para uma sessão |
| `conveno uninstall` | Remove o Conveno das suas ferramentas de IA |

`conveno <command> --help` explica um comando. Mais detalhes na [documentação](https://conveno.dev/docs/commands/).

## Como contribuir

O Conveno é um projeto novo e muda rápido, então issues e ideias são muito bem-vindas. O [CONTRIBUTING.md](CONTRIBUTING.md) explica como compilar a partir do código-fonte, as regras que toda alteração segue e como adicionar uma ferramenta nova.

## Licença

O código é Apache-2.0, exceto o relay em [packages/relay](packages/relay), que é AGPL-3.0. Veja [LICENSE](LICENSE) e [NOTICE](NOTICE).
O nome e os arquivos em [brand](brand) não são cobertos por essa licença; os termos deles estão em [brand/LICENSE.md](brand/LICENSE.md).
