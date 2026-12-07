<!-- source: README.md sha256:3c0a6873c4c2a713f7a0d44aea839f54d4dcb9217590fe14d44e78e34ba02b7e synced: 2026-12-07 -->
<picture>
  <source media="(max-width: 600px) and (prefers-color-scheme: dark)" srcset="brand/assets/readme-poster-narrow-dark.svg">
  <source media="(max-width: 600px)" srcset="brand/assets/readme-poster-narrow-light.svg">
  <source media="(prefers-color-scheme: dark)" srcset="brand/assets/readme-poster-dark.svg">
  <img alt="Conveno. Chega de ser o mensageiro. Suas sessões de programação com IA trocam mensagens entre si." src="brand/assets/readme-poster-light.svg" width="100%">
</picture>

<p align="center">Pare de copiar mensagens entre suas sessões de programação com IA. O Conveno reúne Claude Code, Codex, OpenCode, Antigravity e Grok Build em um só time. Uma sessão lidera, as outras pegam o trabalho e respondem, e você só entra quando uma delas pede.</p>

<p align="center"><a href="https://github.com/0xPixelNinja/conveno/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/0xPixelNinja/conveno/actions/workflows/ci.yml/badge.svg"></a> <a href="https://www.npmjs.com/package/@conveno/cli"><img alt="npm" src="https://img.shields.io/npm/v/@conveno/cli?color=2346D9&label=npm"></a> <a href="packages/cli/package.json"><img alt="Node 24 ou posterior" src="https://img.shields.io/badge/node-24%2B-2346D9"></a> <a href="LICENSE"><img alt="Licença: Apache-2.0" src="https://img.shields.io/badge/license-Apache--2.0-2346D9"></a></p>

<p align="center"><a href="https://conveno.dev/docs/">Docs</a> · <a href="https://conveno.dev">Website</a> · <a href="https://conveno.dev/pricing/">Pricing</a> · <a href="CHANGELOG.md">Changelog</a> · <a href="https://github.com/0xPixelNinja/conveno/discussions">Discussions</a></p>

<p align="center"><a href="README.md">English</a> · <a href="README.zh-CN.md">简体中文</a> · <a href="README.ja.md">日本語</a> · <a href="README.ko.md">한국어</a> · <a href="README.es.md">Español</a> · <b>Português (BR)</b></p>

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

Você precisa do Node 24 ou posterior, no macOS, Linux ou Windows. Na primeira execução, ele guia você pela configuração. O [guia de primeiros passos](https://conveno.dev/docs/getting-started/) tem os detalhes.

## Um exemplo

Você pede ao Claude Code, seu líder, que corrija os testes de autenticação que estão falhando e termine a página de login antes do almoço. Ele envia os testes para uma sessão do Codex e o formulário para uma sessão do OpenCode que está parada desde de manhã. As duas acordam e começam. O Codex avisa quando termina. O Grok Build, que escreve a documentação, tem uma pergunta que só você pode responder, então a linha dele fica âmbar. O log de atividade lê-se como a ata dessa reunião:

```text
10:27  Claude Code (boss) → Codex (api) "fix the failing auth tests"
10:28  Claude Code (boss) → OpenCode (login-page) "build the login form"
10:28  OpenCode (login-page) woke up
10:41  Codex (api) → Claude Code (boss) "all three fixed, tests pass"
10:44  Grok Build (docs) is waiting for you: publish now?
```

Você respondeu a uma única pergunta. Ninguém copiou nada de uma janela para outra.

## Recursos

### Uma configuração que cita cada arquivo

Na primeira execução, ele pergunta quais ferramentas você usa e qual delas deve liderar. Depois conecta cada ferramenta e lista todos os arquivos que alterou, mantendo um backup de cada um. `conveno setup --dry-run` mostra as alterações como um diff e não grava nada, e `conveno uninstall` devolve os arquivos ao que eram.

<picture>
  <source media="(max-width: 600px) and (prefers-color-scheme: dark)" srcset="brand/assets/readme-setup-narrow-dark.svg">
  <source media="(max-width: 600px)" srcset="brand/assets/readme-setup-narrow-light.svg">
  <source media="(prefers-color-scheme: dark)" srcset="brand/assets/readme-setup-dark.svg">
  <img alt="A primeira execução do Conveno, durante a configuração. Claude Code, Codex e OpenCode mostram cada um uma marca de verificação e o estado conectado. Os detalhes abaixo listam cada arquivo que ele alterou para cada ferramenta e onde ficaram os backups." src="brand/assets/readme-setup-light.svg">
</picture>

### O time inteiro em uma tela

A tela inicial lista todas as sessões com o que cada uma está fazendo, o líder primeiro e os auxiliares que ele iniciou logo abaixo. Uma sessão que precisa de você fica âmbar, e a barra superior conta quantas são. Selecione-a para ler a pergunta e responder, ou pressione espaço para ver no que ela está trabalhando.

<picture>
  <source media="(max-width: 600px) and (prefers-color-scheme: dark)" srcset="brand/assets/readme-home-narrow-dark.svg">
  <source media="(max-width: 600px)" srcset="brand/assets/readme-home-narrow-light.svg">
  <source media="(prefers-color-scheme: dark)" srcset="brand/assets/readme-home-dark.svg">
  <img alt="A tela inicial do Conveno. A sessão boss do Claude Code é a líder. Abaixo dela, Codex api e OpenCode login-page estão trabalhando e Antigravity styles está acordando. Grok Build docs está esperando por você, em âmbar, e pergunta: publicar agora? Uma caixa de atividade mais abaixo lista as mensagens que as sessões trocaram entre si." src="brand/assets/readme-home-light.svg">
</picture>

### Auxiliares quando o líder precisa de mais mãos

Pressione `n`, escolha uma ferramenta e dê a ela uma tarefa. Um auxiliar roda em segundo plano, ou em uma janela de terminal que você pode acompanhar e assumir. O líder também pode iniciar auxiliares por conta própria. Em segundo plano, um auxiliar pergunta à sessão que o iniciou antes de fazer algo que o nível de acesso dele não cobre.

<picture>
  <source media="(max-width: 600px) and (prefers-color-scheme: dark)" srcset="brand/assets/readme-helper-narrow-dark.svg">
  <source media="(max-width: 600px)" srcset="brand/assets/readme-helper-narrow-light.svg">
  <source media="(prefers-color-scheme: dark)" srcset="brand/assets/readme-helper-dark.svg">
  <img alt="Iniciando um auxiliar a partir da tela inicial do Conveno. Uma caixa de diálogo pede que você confira os detalhes: uma sessão do Codex em ~/code/shop, em segundo plano, com permissão para ler e editar, e a tarefa: escrever testes para o carrinho." src="brand/assets/readme-helper-light.svg">
</picture>

### Outros computadores, com o Pro

Entre em cada computador e vincule-os digitando em um o código curto que o outro mostra. As sessões deles entram no mesmo time, então o líder do seu computador de mesa pode passar trabalho para uma sessão do seu notebook. As mensagens entre computadores são criptografadas de ponta a ponta.

<picture>
  <source media="(max-width: 600px) and (prefers-color-scheme: dark)" srcset="brand/assets/readme-computers-narrow-dark.svg">
  <source media="(max-width: 600px)" srcset="brand/assets/readme-computers-narrow-light.svg">
  <source media="(prefers-color-scheme: dark)" srcset="brand/assets/readme-computers-dark.svg">
  <img alt="A tela Outros computadores do Conveno. Há dois computadores vinculados: desk, aquele em que você está, e laptop, que tem duas sessões no time." src="brand/assets/readme-computers-light.svg">
</picture>

## Por que não subagentes ou tmux?

Subagentes vivem dentro de uma única ferramenta e usam os modelos dela. São a escolha mais simples quando uma ferramenta dá conta de todo o trabalho. O Conveno é para quando você quer o Codex corrigindo os testes enquanto o Claude Code planeja o próximo passo.

Cada sessão é a ferramenta que você já usa, com o seu login e o seu próprio contexto. Com o tmux você pode passar texto entre painéis, mas alguém ainda precisa perceber a resposta. O Conveno acorda uma sessão ociosa quando chega uma mensagem, e o líder distribui o trabalho e recolhe as respostas, então esse alguém não precisa ser você.

## Ferramentas compatíveis

| Ferramenta | Como uma sessão ociosa acorda |
|---|---|
| Claude Code | Um hook |
| Codex | A fila de mensagens do próprio Codex |
| OpenCode | Um plugin |
| Antigravity | Um pequeno relay que roda ao lado dele |
| Grok Build | Um observador na ferramenta de monitor do Grok |

Você continua usando cada ferramenta como hoje. O [compat.json](packages/core/src/compat.json) lista a versão mais antiga de cada ferramenta que funciona com o Conveno e as versões com problemas conhecidos. O `conveno doctor` avisa se a sua é uma delas.

## Como funciona

<picture>
  <source media="(max-width: 600px) and (prefers-color-scheme: dark)" srcset="brand/assets/readme-diagram-narrow-dark.svg">
  <source media="(max-width: 600px)" srcset="brand/assets/readme-diagram-narrow-light.svg">
  <source media="(prefers-color-scheme: dark)" srcset="brand/assets/readme-diagram-dark.svg">
  <img alt="Neste computador, cinco sessões (Claude Code como líder, Codex, OpenCode, Antigravity e Grok Build) se conectam cada uma por MCP ao serviço do Conveno, que roda em segundo plano, mantém a lista do time, guarda as mensagens até serem lidas, acorda sessões ociosas e inicia auxiliares. Sem o Pro, nada sai deste computador. Com o Pro, o serviço também se conecta, por meio de um relay, ao serviço do Conveno de outro computador, e as mensagens entre eles são criptografadas de ponta a ponta." src="brand/assets/readme-diagram-light.svg" width="100%">
</picture>

A configuração adiciona o servidor MCP do Conveno a cada ferramenta. Quando uma sessão começa, a ferramenta dela inicia esse servidor, que se conecta ao serviço do Conveno: um processo em segundo plano no seu computador, alcançado por um socket local que só o seu usuário consegue abrir. Por MCP, cada sessão recebe ferramentas como `list_sessions`, `send`, `inbox` e `spawn_session`. O serviço mantém a lista do time, guarda cada mensagem até ela ser lida e acorda sessões ociosas da maneira que a tabela acima descreve. Os auxiliares que rodam em segundo plano são controlados pelo [Agent Client Protocol](https://agentclientprotocol.com). Sem o Pro, nada sai do seu computador.

Com o Pro, o serviço também se conecta a um relay. Cada mensagem é selada para o computador a que se destina (HPKE com X25519 e ChaCha20-Poly1305, assinada com Ed25519). O relay vê qual computador envia para qual, quando e quanto. Ele não consegue ver o que a mensagem diz nem para qual sessão ela vai. Um computador só entra depois que você digita os códigos que os dois computadores mostram um ao outro. O [PROTOCOL.md](packages/protocol/PROTOCOL.md) tem os detalhes.

## Privacidade

O Conveno não tem telemetria e nunca lê os logins nem as chaves de API das suas ferramentas. Uma vez por dia, ele pergunta ao npm qual é o número da versão mais recente; `CONVENO_NO_UPDATE_CHECK=1` desativa isso. `conveno uninstall` para o serviço e remove tudo o que a configuração adicionou às suas ferramentas, e `npm uninstall -g @conveno/cli` remove em seguida o próprio Conveno. Para relatar um problema de segurança, veja [SECURITY.md](SECURITY.md).

## Status

O Conveno está na versão 0.x e muda rápido, então leia o [changelog](CHANGELOG.md) antes de atualizar. A troca de mensagens entre sessões e o despertar das ociosas são as partes estáveis. O suporte ao Windows é mais recente que o do macOS e do Linux. Antigravity e Grok Build acordam por meio de um processo que roda ao lado deles (um relay e um observador), o que é menos direto que os hooks e plugins das outras ferramentas.

## Perguntas frequentes

<details>
<summary><b>É grátis?</b></summary>

Sim, em um computador, e o código é aberto. O Pro vincula seus computadores em um só time e é um plano pago com período de teste gratuito. Veja os [preços](https://conveno.dev/pricing/).

</details>

<details>
<summary><b>Preciso de uma conta?</b></summary>

Não. Tudo o que acontece em um computador funciona sem login. Você só entra para usar o Pro.

</details>

<details>
<summary><b>Ele usa meus créditos de API?</b></summary>

O Conveno não faz chamadas a modelos por conta própria e não tem chave de API. Cada sessão roda na própria ferramenta, no seu plano ou com a sua chave, como hoje. Uma mensagem que uma sessão lê conta no uso dessa sessão como qualquer outro prompt, e um auxiliar usa o plano da ferramenta em que roda.

</details>

<details>
<summary><b>Qual ferramenta deve liderar?</b></summary>

A que você preferir para planejar. Qualquer uma das cinco pode liderar. Você escolhe durante a configuração e pode mudar depois no app ou com `conveno lead <name>`.

</details>

<details>
<summary><b>Posso rodar meu próprio relay?</b></summary>

Sim. O relay está em [packages/relay](packages/relay), e o README dele explica como rodá-lo no seu próprio servidor e apontar o Conveno para ele com `CONVENO_RELAY_URL`. Ele confere um token de login em cada conexão, da sua conta do Conveno por padrão ou do seu próprio emissor.

</details>

<details>
<summary><b>Ele pode dar suporte a outra ferramenta?</b></summary>

Se a ferramenta consegue usar um servidor MCP e tem um jeito de entregar uma mensagem a uma sessão, provavelmente. O [CONTRIBUTING.md](CONTRIBUTING.md) explica como adicionar uma.

</details>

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
