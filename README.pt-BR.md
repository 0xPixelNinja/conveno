<!-- source: README.md sha256:fd2e8b31aa4831a20050b226ad5fc20c9d8585efd15ec446665b106c85349e24 synced: 2026-12-26 -->
<picture>
  <source media="(max-width: 600px) and (prefers-color-scheme: dark)" srcset="brand/assets/readme-poster-narrow-dark.svg">
  <source media="(max-width: 600px)" srcset="brand/assets/readme-poster-narrow-light.svg">
  <source media="(prefers-color-scheme: dark)" srcset="brand/assets/readme-poster-dark.svg">
  <img alt="Conveno. Chega de ser o mensageiro. Suas sessões de programação com IA trocam mensagens entre si. Uma lista de sessões: Claude Code, Codex e OpenCode estão trabalhando; Antigravity acordou; Grok Build precisa de você." src="brand/assets/readme-poster-light.svg" width="100%">
</picture>

<p align="center">Pare de copiar mensagens entre suas sessões de programação com IA. O Conveno faz suas sessões do Claude Code, Codex, OpenCode, Antigravity e Grok Build trocarem mensagens entre si. Uma sessão pode escrever para outra e acordá-la, e você só entra quando uma delas pede.</p>

<p align="center"><a href="https://github.com/0xPixelNinja/conveno/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/0xPixelNinja/conveno/actions/workflows/ci.yml/badge.svg"></a> <a href="https://www.npmjs.com/package/@conveno/cli"><img alt="npm" src="https://img.shields.io/npm/v/@conveno/cli?color=2346D9&label=npm"></a> <a href="packages/cli/package.json"><img alt="Node 24 ou posterior" src="https://img.shields.io/badge/node-24%2B-2346D9"></a> <a href="LICENSE"><img alt="Licença: Apache-2.0" src="https://img.shields.io/badge/license-Apache--2.0-2346D9"></a></p>

<p align="center"><a href="https://conveno.dev/docs/">Docs</a> · <a href="https://conveno.dev">Website</a> · <a href="https://conveno.dev/pricing/">Pricing</a> · <a href="CHANGELOG.md">Changelog</a> · <a href="https://github.com/0xPixelNinja/conveno/discussions">Discussions</a></p>

<p align="center"><a href="README.md">English</a> · <a href="README.zh-CN.md">简体中文</a> · <a href="README.zh-TW.md">繁體中文</a> · <a href="README.ja.md">日本語</a> · <a href="README.ko.md">한국어</a> · <a href="README.de.md">Deutsch</a> · <a href="README.es.md">Español</a> · <a href="README.fr.md">Français</a> · <a href="README.id.md">Bahasa Indonesia</a> · <a href="README.it.md">Italiano</a> · <b>Português (BR)</b> · <a href="README.ru.md">Русский</a></p>

<picture>
  <source media="(max-width: 600px) and (prefers-color-scheme: dark)" srcset="brand/assets/readme-demo-narrow-dark.svg">
  <source media="(max-width: 600px)" srcset="brand/assets/readme-demo-narrow-light.svg">
  <source media="(prefers-color-scheme: dark)" srcset="brand/assets/readme-demo-dark.svg">
  <img alt="Gravação da tela inicial do Conveno. Uma sessão do Claude Code envia mensagens para sessões do Codex, OpenCode, Antigravity e Grok Build, e cada uma acorda e começa a trabalhar. A sessão do Grok Build fica âmbar e pergunta: publicar agora? Você a seleciona, responde que sim, que publique, e ela volta ao trabalho." src="brand/assets/readme-demo-light.svg" width="100%">
</picture>

## Instalação

```sh
npm install -g @conveno/cli
conveno
```

Você precisa do Node 24 ou posterior, no macOS, Linux ou Windows. Na primeira execução, ele guia você pela configuração. O [guia de primeiros passos](https://conveno.dev/docs/getting-started/) tem os detalhes.

Para atualizar, execute `conveno update` ou pressione `u` no `conveno`. Para atualizar manualmente, pare o serviço, instale a versão exata e depois abra o `conveno` ou execute `conveno setup` para iniciar o serviço de novo:

```sh
conveno daemon stop
npm install -g @conveno/cli@<version>
conveno
```

## Um exemplo

Você pede ao Claude Code que corrija os testes de autenticação que estão falhando e termine a página de login antes do almoço. Ele envia os testes para uma sessão do Codex e o formulário para uma sessão do OpenCode que está parada desde de manhã. As duas acordam e começam. O Codex responde quando termina, porque o Claude Code pediu. O Grok Build, que escreve a documentação, tem uma pergunta que só você pode responder, então a linha dele fica âmbar. O log de atividade lê-se como a ata dessa reunião:

```text
10:27  Claude Code (main) → Codex (api) "fix the failing auth tests"
10:28  Claude Code (main) → OpenCode (login-page) "build the login form"
10:28  OpenCode (login-page) woke up
10:41  Codex (api) → Claude Code (main) "all three fixed, tests pass"
10:44  Grok Build (docs) is waiting for you: publish now?
```

Você respondeu a uma única pergunta. Ninguém copiou nada de uma janela para outra.

## Recursos

### Sessões que trocam mensagens

Uma sessão pode enviar uma mensagem para outra sessão, neste computador ou em outro, e a mensagem a acorda. Nada volta por conta própria. Quando uma sessão precisa de uma resposta, ela pede, e a outra sessão responde, como fazem as sessões do próprio Claude Code. A sessão que recebe vê o nome de quem enviou e uma linha dizendo que a mensagem vem de outra sessão, não de você.

### Uma configuração que cita cada arquivo

Na primeira execução, ele pergunta quais ferramentas você quer conectar. Depois conecta cada uma e lista todos os arquivos que alterou, mantendo um backup de cada um. `conveno setup --dry-run` mostra as alterações como um diff e não grava nada, e `conveno uninstall` devolve os arquivos ao que eram.

<picture>
  <source media="(max-width: 600px) and (prefers-color-scheme: dark)" srcset="brand/assets/readme-setup-narrow-dark.svg">
  <source media="(max-width: 600px)" srcset="brand/assets/readme-setup-narrow-light.svg">
  <source media="(prefers-color-scheme: dark)" srcset="brand/assets/readme-setup-dark.svg">
  <img alt="A primeira execução do Conveno, durante a configuração. Claude Code, Codex e OpenCode mostram cada um uma marca de verificação e o estado conectado. Os detalhes abaixo listam cada arquivo que ele alterou para cada ferramenta e onde ficaram os backups." src="brand/assets/readme-setup-light.svg">
</picture>

### Todas as sessões em uma tela

A tela inicial lista todas as sessões com o que cada uma está fazendo, agrupadas por computador e depois por pasta, com os auxiliares que uma sessão iniciou logo abaixo dela. Uma sessão que precisa de você fica âmbar, e a barra superior conta quantas são. Selecione-a para ler a pergunta e responder, ou pressione espaço para ver no que ela está trabalhando. Quando um auxiliar faz uma pergunta ou pede permissão para algo, ela aparece aqui e espera por você. Só você pode responder. A pergunta também aparece na janela da sessão que iniciou o auxiliar.

<picture>
  <source media="(max-width: 600px) and (prefers-color-scheme: dark)" srcset="brand/assets/readme-home-narrow-dark.svg">
  <source media="(max-width: 600px)" srcset="brand/assets/readme-home-narrow-light.svg">
  <source media="(prefers-color-scheme: dark)" srcset="brand/assets/readme-home-dark.svg">
  <img alt="A tela inicial do Conveno. A sessão main do Claude Code está trabalhando. Codex api e OpenCode login-page estão trabalhando e Antigravity styles está acordando. Grok Build docs está esperando por você, em âmbar, e pergunta: publicar agora? Uma caixa de atividade mais abaixo lista as mensagens que as sessões trocaram entre si." src="brand/assets/readme-home-light.svg">
</picture>

### Auxiliares quando uma sessão precisa de mais mãos

Pressione `n`, escolha uma ferramenta e dê a ela uma tarefa. Ela começa como auxiliar, uma sessão em segundo plano sem janela, ou como uma sessão normal em uma nova janela de terminal. Qualquer sessão também pode iniciar auxiliares. Um auxiliar continua ativo até ser parado: você pode pará-lo no Conveno, e a sessão que o iniciou pode pará-lo com `stop_helper`. Cada vez que ele termina, a sessão que o iniciou recebe uma nota curta de "concluído" com o fim da última resposta dele, e o resto está na tela do Conveno. Um auxiliar pergunta a você, na tela do Conveno, antes de fazer algo que o nível de acesso dele não cobre.

Os auxiliares têm acesso total se você não escolher menos: executam comandos e alteram arquivos sem perguntar. Qualquer sessão pode iniciar um auxiliar e escolher o nível dele, então uma sessão que pergunta antes de cada comando pode iniciar um auxiliar que não pergunta. Para mudar o padrão, pressione `/`, escolha Settings, Helper settings, Helper access e depois Edit ou Read only. Em um terminal, execute `conveno setup --helper-access edit` (ou `read`). É um padrão, não um limite: uma sessão ainda pode pedir mais para um auxiliar. O [SECURITY.md](SECURITY.md#helpers) mostra como fazer o Claude Code perguntar antes de iniciar um.

<picture>
  <source media="(max-width: 600px) and (prefers-color-scheme: dark)" srcset="brand/assets/readme-helper-narrow-dark.svg">
  <source media="(max-width: 600px)" srcset="brand/assets/readme-helper-narrow-light.svg">
  <source media="(prefers-color-scheme: dark)" srcset="brand/assets/readme-helper-dark.svg">
  <img alt="Iniciando um auxiliar a partir da tela inicial do Conveno. Uma caixa de diálogo pede que você confira os detalhes: uma sessão do Codex em ~/code/shop, em segundo plano, com permissão para editar, e a tarefa: escrever testes para o carrinho." src="brand/assets/readme-helper-light.svg">
</picture>

### Outros computadores

Vincule 2 computadores de graça. O Pro vincula até 64. Entre com a mesma conta em cada computador. No novo, execute `conveno devices link` ou escolha Vincular este computador no app. O computador que você já usa mostra que o novo quer se vincular, e os dois mostram o mesmo número de 8 dígitos. Diga sim nos dois. As sessões deles aparecem na mesma lista, então uma sessão do seu computador de mesa pode escrever para uma sessão do seu notebook. Se uma sessão de outro computador estiver esperando por você, ela aparece como em espera. O que ela pergunta fica naquele computador. As mensagens entre computadores são criptografadas de ponta a ponta.

<picture>
  <source media="(max-width: 600px) and (prefers-color-scheme: dark)" srcset="brand/assets/readme-computers-narrow-dark.svg">
  <source media="(max-width: 600px)" srcset="brand/assets/readme-computers-narrow-light.svg">
  <source media="(prefers-color-scheme: dark)" srcset="brand/assets/readme-computers-dark.svg">
  <img alt="A tela Outros computadores do Conveno. Há dois computadores vinculados: desk, aquele em que você está, e laptop, que tem duas sessões." src="brand/assets/readme-computers-light.svg">
</picture>

## Por que não as mensagens do próprio Claude Code, o Codex ou o T3 Code?

As sessões do Claude Code já conseguem trocar mensagens e acordar umas às outras, e as do Codex fazem o mesmo com `codex queue`. Se todas as suas sessões estão em uma dessas ferramentas, isso pode bastar. Só que cada uma fala apenas com as do próprio tipo, então uma sessão do Claude Code não consegue enviar mensagens para uma sessão do Codex. O Conveno conecta ferramentas de empresas diferentes e entrega pela caixa de entrada ou pela fila de cada ferramenta, quando ela tem uma.

O T3 Code é um app que roda vários agentes, no seu computador, na web e pelo celular. Os agentes dentro dele podem passar tarefas uns aos outros, e agentes de fora podem iniciar threads e escrever para elas por MCP. Se você quer tudo em um só app, ele pode servir melhor. O Conveno deixa suas sessões nos terminais que você já usa e leva as mensagens entre elas.

## Ferramentas compatíveis

| Ferramenta | Como uma sessão ociosa acorda |
|---|---|
| Claude Code | A própria caixa de mensagens do Claude Code |
| Codex | A fila de mensagens do próprio Codex |
| OpenCode | Um plugin |
| Antigravity (experimental) | Um pequeno relay que usa o servidor local dele |
| Grok Build (experimental) | O host de agentes local do Grok Build 2, ou um observador na ferramenta de monitor no Grok Build 1 |

A caixa de entrada do Claude Code, o `codex queue` e os plugins do OpenCode são documentados por seus fabricantes. Antigravity e Grok Build são experimentais porque acordá-los exige coisas que não são: o endereço e a chave do servidor local do Antigravity e o texto do log dele, e uma API interna no Grok Build 2. Uma atualização de qualquer um dos dois pode quebrar isso. Uma janela nova de qualquer um deles só pode ser acordada depois da sua primeira mensagem nela. A lista completa está no [SECURITY.md](SECURITY.md#ways-into-each-tool).

Você continua usando cada ferramenta como hoje. O [compat.json](packages/core/src/compat.json) lista a versão mais antiga de cada ferramenta que funciona com o Conveno e as versões com problemas conhecidos. O `conveno doctor` avisa se a sua é uma delas.

## Como funciona

<picture>
  <source media="(max-width: 600px) and (prefers-color-scheme: dark)" srcset="brand/assets/readme-diagram-narrow-dark.svg">
  <source media="(max-width: 600px)" srcset="brand/assets/readme-diagram-narrow-light.svg">
  <source media="(prefers-color-scheme: dark)" srcset="brand/assets/readme-diagram-dark.svg">
  <img alt="Como o Conveno funciona. Neste computador, cinco sessões (Claude Code, Codex, OpenCode, Antigravity e Grok Build) se conectam cada uma por MCP ao serviço do Conveno, que roda em segundo plano, mantém a lista de sessões, guarda as mensagens até serem lidas, acorda sessões ociosas e inicia auxiliares. Até você vincular outro computador, nenhuma mensagem sai deste. Depois que vincula, o serviço também se conecta, por meio de um relay, ao serviço do Conveno do outro computador. As mensagens entre computadores são criptografadas de ponta a ponta e o relay não consegue lê-las." src="brand/assets/readme-diagram-light.svg" width="100%">
</picture>

A configuração adiciona o servidor MCP do Conveno a cada ferramenta. Quando uma sessão começa, a ferramenta dela inicia esse servidor, que se conecta ao serviço do Conveno: um processo em segundo plano no seu computador, alcançado por um socket local que só o seu usuário consegue abrir. Por MCP, cada sessão recebe ferramentas como `list_sessions`, `send`, `inbox`, `spawn_session` e `stop_helper`. O serviço mantém a lista de sessões, guarda cada mensagem até ela ser lida e acorda sessões ociosas da maneira que a tabela acima descreve. Os auxiliares que rodam em segundo plano são controlados pelo [Agent Client Protocol](https://agentclientprotocol.com). Até você vincular outro computador, nenhuma mensagem sai do seu.

Quando você vincula computadores, o serviço também se conecta a um relay. Cada mensagem é selada para o computador a que se destina (HPKE com X25519 e ChaCha20-Poly1305, assinada com Ed25519). O relay vê os nomes dos seus computadores, qual computador envia para qual, quando e quanto. Ele não consegue ver o que a mensagem diz nem para qual sessão ela vai. Um computador só entra depois que você diz sim ao mesmo número de 8 dígitos nos dois computadores, ou o aprova na web com uma passkey. Um computador adicionado pela web fica em espera por uma hora. O [PROTOCOL.md](packages/protocol/PROTOCOL.md) tem os detalhes.

## Privacidade

O Conveno nunca lê os logins nem as chaves de API das suas ferramentas. Ele envia alguns dados de uso anônimos (veja abaixo). Uma vez por dia, ele pergunta ao npm qual é o número da versão mais recente; `CONVENO_NO_UPDATE_CHECK=1` desativa isso. `conveno uninstall` para o serviço e remove tudo o que a configuração adicionou às suas ferramentas, e `npm uninstall -g @conveno/cli` remove em seguida o próprio Conveno. Para relatar um problema de segurança, veja [SECURITY.md](SECURITY.md).

## Dados de uso

O Conveno envia alguns números anônimos para que a gente veja o que corrigir. Nada é enviado até o Conveno mostrar a você a linha dos termos uma vez: no fim da configuração ou, se você nunca rodou a configuração, depois do seu primeiro comando ou quando você fecha o app.

O que é enviado: versão do Conveno, sistema (macOS, Linux ou Windows), tipo de CPU, versão principal do Node.js, canal de lançamento, um id aleatório que muda todo mês, quais ferramentas tiveram uma sessão, contagens aproximadas em faixas (o máximo de sessões abertas ao mesmo tempo, mensagens, auxiliares) do último dia em que você usou o Conveno, se você está conectado e em qual plano, se você abriu o app, como a configuração terminou e quanto tempo levou, que você desinstalou e se deu certo, e, para uma falha conhecida, um código curto, de qual parte do Conveno ela veio e qual ferramenta estava envolvida.

O que nunca é enviado: mensagens, nomes de sessões, pastas, caminhos de arquivos, nomes de modelos, nomes de host ou de usuário, ids de conta, textos de erro ou qualquer coisa das suas ferramentas.

Para desativar, defina `DO_NOT_TRACK=1` ou `CONVENO_TELEMETRY=0`. Também fica desativado em CI. Defina também onde as suas ferramentas de IA são iniciadas, para que todas as partes do Conveno vejam a configuração. Um Conveno em execução para de enviar assim que um comando ou uma sessão de IA iniciados com essa configuração se conectam a ele. Para ver o que seria enviado sem enviar, defina `CONVENO_TELEMETRY_DEBUG=1`; o serviço em segundo plano grava essas linhas no arquivo de log dele. Mais detalhes na [política de privacidade](https://conveno.dev/privacy#usage-data).

## Status

O Conveno está na versão 0.x e muda rápido, então leia o [changelog](CHANGELOG.md) antes de atualizar. Enviar uma mensagem e acordar uma sessão ociosa foram executados com cada uma das cinco ferramentas, mas não com todos os pares. Não testados: do Grok Build para o Grok Build, do Codex ou Grok Build para o Antigravity, e do Antigravity para o Codex, OpenCode ou Grok Build. O Linux é o sistema mais testado, e o suporte ao Windows é mais recente. Em um Mac, com as ferramentas reais, só foram confirmadas as mensagens nos dois sentidos e acordar o Claude Code. O suporte ao Grok Build 2 está em beta. Não houve auditoria de segurança externa.

## Perguntas frequentes

<details>
<summary><b>É grátis?</b></summary>

Sim. Tudo em um computador é grátis e de código aberto, e você pode vincular 2 computadores sem pagar. O Pro vincula até 64 computadores por $9 por mês. Veja os [preços](https://conveno.dev/pricing/).

</details>

<details>
<summary><b>Preciso de uma conta?</b></summary>

Não. Tudo o que acontece em um computador funciona sem login. Você só entra para vincular computadores.

</details>

<details>
<summary><b>Ele usa meus créditos de API?</b></summary>

O Conveno não faz chamadas a modelos por conta própria e não tem chave de API. Cada sessão roda na própria ferramenta, no seu plano ou com a sua chave, como hoje. Uma mensagem que uma sessão lê conta no uso dessa sessão como qualquer outro prompt, e um auxiliar usa o plano da ferramenta em que roda.

</details>

<details>
<summary><b>Duas sessões podem acordar uma à outra para sempre?</b></summary>

Não. O Conveno conta os turnos que uma sessão faz sem nenhuma pessoa no meio. Uma sessão faz no máximo 300 desses turnos por hora, e uma cadeia de respostas para depois de 100 rodadas, não importa quantas sessões participem. Qualquer coisa que você digitar reinicia a contagem. As mensagens retidas esperam na caixa de entrada e chegam com o seu próximo prompt. `CONVENO_AUTO_LIMIT` muda o número.

</details>

<details>
<summary><b>Isso gasta mais tokens?</b></summary>

Um pouco. Na 0.2.10-rc.2, as descrições das ferramentas e as instruções do Conveno acrescentam cerca de 2.400 tokens a uma sessão do Claude Code ou do Codex, e o texto em volta de uma mensagem acrescenta cerca de 75. É uma estimativa: os caracteres que o Conveno envia, divididos por quatro. Uma sessão esperando uma mensagem não gasta nada. Quando chega uma, ela a lê e trabalha como em qualquer outro turno, no seu plano. O limite de ciclo acima impede que sessões que não param de trocar mensagens continuem sem parar.

</details>

<details>
<summary><b>Uma sessão pode fazer outra fazer algo arriscado?</b></summary>

Ele pode pedir. Uma mensagem de outra sessão chega com o nome de quem a enviou e uma linha dizendo que vem de outra sessão, não de você. A sessão que a recebe mantém o acesso que você deu, e uma mensagem não pode aprovar nada por você. Mas uma sessão em um modo que nunca pergunta pode simplesmente fazer o que a mensagem diz. Normalmente o Claude Code retém uma mensagem até você aprovar quando só uma das duas sessões pula os pedidos de permissão. As mensagens do Conveno chegam sem essa retenção. Os auxiliares têm acesso total se você não escolher menos. Quando um auxiliar com menos acesso quer algo que o nível dele não cobre, só você pode responder. O [SECURITY.md](SECURITY.md#helpers) explica tudo isso.

</details>

<details>
<summary><b>Preciso escolher uma sessão principal?</b></summary>

Não. Nenhuma sessão manda. A configuração só pergunta quais ferramentas conectar.

</details>

<details>
<summary><b>Os auxiliares param sozinhos?</b></summary>

Não. Um auxiliar continua ativo até você ou a sessão que o iniciou pará-lo. Se a sessão que o iniciou for fechada, um auxiliar ocioso também para.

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
| `conveno login` | Entra na sua conta do Conveno |
| `conveno devices link` | Vincula este computador aos outros |
| `conveno status` | Mostra quais sessões estão em execução |
| `conveno send <to> <text>` | Envia uma mensagem para uma sessão |
| `conveno uninstall` | Remove o Conveno das suas ferramentas de IA |
| `conveno update` | Atualiza o Conveno para a versão mais recente |

`conveno <command> --help` explica um comando. A [documentação](https://conveno.dev/docs/commands/) lista todos.

## Contribuindo

Issues e ideias são bem-vindos. O [CONTRIBUTING.md](CONTRIBUTING.md) explica como compilar a partir do código-fonte e como adicionar uma ferramenta nova.

## Licença

Apache-2.0, exceto o [packages/relay](packages/relay), que é AGPL-3.0. Veja [LICENSE](LICENSE) e [NOTICE](NOTICE). O nome e os arquivos em [brand](brand) têm termos próprios em [brand/LICENSE.md](brand/LICENSE.md).

Esta é uma tradução do [README em inglês](README.md). Se houver diferenças, o README em inglês é o correto.
