<!-- source: README.md sha256:2c18a3292497d6840c84323c45489303006bc862d834b459fd510e7bd4f9714a synced: 2026-12-21 -->
<picture>
  <source media="(max-width: 600px) and (prefers-color-scheme: dark)" srcset="brand/assets/readme-poster-narrow-dark.svg">
  <source media="(max-width: 600px)" srcset="brand/assets/readme-poster-narrow-light.svg">
  <source media="(prefers-color-scheme: dark)" srcset="brand/assets/readme-poster-dark.svg">
  <img alt="Conveno. Arrêtez de faire le messager. Vos sessions de programmation avec l'IA s'écrivent entre elles. Une liste de sessions : Claude Code, Codex et OpenCode travaillent ; Antigravity s'est réveillé ; Grok Build a besoin de vous." src="brand/assets/readme-poster-light.svg" width="100%">
</picture>

<p align="center">Arrêtez de copier des messages entre vos sessions de programmation avec l'IA. Conveno permet à vos sessions Claude Code, Codex, OpenCode, Antigravity et Grok Build de s'envoyer des messages. N'importe quelle session peut écrire à n'importe quelle autre et la réveiller, et vous n'intervenez que lorsque l'une d'elles vous pose une question.</p>

<p align="center"><a href="https://github.com/0xPixelNinja/conveno/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/0xPixelNinja/conveno/actions/workflows/ci.yml/badge.svg"></a> <a href="https://www.npmjs.com/package/@conveno/cli"><img alt="npm" src="https://img.shields.io/npm/v/@conveno/cli?color=2346D9&label=npm"></a> <a href="packages/cli/package.json"><img alt="Node 24 ou plus récent" src="https://img.shields.io/badge/node-24%2B-2346D9"></a> <a href="LICENSE"><img alt="Licence : Apache-2.0" src="https://img.shields.io/badge/license-Apache--2.0-2346D9"></a></p>

<p align="center"><a href="https://conveno.dev/docs/">Docs</a> · <a href="https://conveno.dev">Website</a> · <a href="https://conveno.dev/pricing/">Pricing</a> · <a href="CHANGELOG.md">Changelog</a> · <a href="https://github.com/0xPixelNinja/conveno/discussions">Discussions</a></p>

<p align="center"><a href="README.md">English</a> · <a href="README.zh-CN.md">简体中文</a> · <a href="README.zh-TW.md">繁體中文</a> · <a href="README.ja.md">日本語</a> · <a href="README.ko.md">한국어</a> · <a href="README.de.md">Deutsch</a> · <a href="README.es.md">Español</a> · <b>Français</b> · <a href="README.id.md">Bahasa Indonesia</a> · <a href="README.it.md">Italiano</a> · <a href="README.pt-BR.md">Português (BR)</a> · <a href="README.ru.md">Русский</a></p>

<picture>
  <source media="(max-width: 600px) and (prefers-color-scheme: dark)" srcset="brand/assets/readme-demo-narrow-dark.svg">
  <source media="(max-width: 600px)" srcset="brand/assets/readme-demo-narrow-light.svg">
  <source media="(prefers-color-scheme: dark)" srcset="brand/assets/readme-demo-dark.svg">
  <img alt="Un enregistrement de l'écran d'accueil de Conveno. Une session Claude Code envoie des messages à des sessions Codex, OpenCode, Antigravity et Grok Build, et chacune se réveille et se met au travail. La session Grok Build passe à l'ambre et demande : publier maintenant ? Vous la sélectionnez, répondez oui, publiez, et elle se remet au travail." src="brand/assets/readme-demo-light.svg" width="100%">
</picture>

## Installation

```sh
npm install -g @conveno/cli
conveno
```

Il vous faut Node 24 ou plus récent, sous macOS, Linux ou Windows. Le premier lancement vous guide dans la configuration. [Prise en main](https://conveno.dev/docs/getting-started/) donne les détails.

Pour mettre à jour, lancez `conveno update`, ou appuyez sur `u` dans `conveno`. Pour mettre à jour à la main, arrêtez le service, installez la version exacte, puis ouvrez `conveno` ou lancez `conveno setup` pour redémarrer le service :

```sh
conveno daemon stop
npm install -g @conveno/cli@<version>
conveno
```

## Un exemple

Vous demandez à Claude Code de corriger les tests d'authentification qui échouent et de terminer la page de connexion avant le déjeuner. Il envoie les tests à une session Codex et le formulaire à une session OpenCode restée inactive depuis ce matin. Les deux se réveillent et s'y mettent. Codex répond quand il a fini, parce que Claude Code le lui a demandé. Grok Build, qui rédige la documentation, a une question à laquelle vous seul pouvez répondre, et sa ligne passe donc à l'ambre. Le journal d'activité se lit comme le compte rendu de cette réunion :

```text
10:27  Claude Code (main) → Codex (api) "fix the failing auth tests"
10:28  Claude Code (main) → OpenCode (login-page) "build the login form"
10:28  OpenCode (login-page) woke up
10:41  Codex (api) → Claude Code (main) "all three fixed, tests pass"
10:44  Grok Build (docs) is waiting for you: publish now?
```

Vous avez répondu à une seule question. Personne n'a rien copié d'une fenêtre à l'autre.

## Fonctionnalités

### Des sessions qui s'envoient des messages

N'importe quelle session peut envoyer un message à n'importe quelle autre session, sur cet ordinateur ou sur un autre, et le message la réveille. Rien ne revient tout seul. Quand une session a besoin d'une réponse, elle la demande, et l'autre session répond, comme le font les sessions de Claude Code entre elles. La session qui reçoit voit le nom de l'expéditeur et une ligne indiquant que le message vient d'une autre session, pas de vous.

### Une configuration qui nomme chaque fichier

Le premier lancement demande quels outils vous voulez connecter. Il connecte ensuite chacun d'eux et liste chaque fichier modifié, en gardant une sauvegarde de chacun. `conveno setup --dry-run` montre les modifications sous forme de diff sans rien écrire, et `conveno uninstall` remet les fichiers en place.

<picture>
  <source media="(max-width: 600px) and (prefers-color-scheme: dark)" srcset="brand/assets/readme-setup-narrow-dark.svg">
  <source media="(max-width: 600px)" srcset="brand/assets/readme-setup-narrow-light.svg">
  <source media="(prefers-color-scheme: dark)" srcset="brand/assets/readme-setup-dark.svg">
  <img alt="Le premier lancement de Conveno, pendant la configuration. Claude Code, Codex et OpenCode affichent chacun une coche et « connecté ». Plus bas, la liste des fichiers modifiés pour chaque outil et l'endroit où sont allées les sauvegardes." src="brand/assets/readme-setup-light.svg">
</picture>

### Toutes les sessions sur un seul écran

L'accueil liste chaque session avec ce qu'elle fait, regroupée par ordinateur, puis par dossier, avec en dessous les assistants qu'une session a lancés. Une session qui a besoin de vous passe à l'ambre, et la barre du haut compte combien elles sont. Sélectionnez-la pour lire sa question et répondre, ou appuyez sur espace pour voir sur quoi elle travaille. Quand un assistant pose une question ou demande la permission de faire quelque chose, cela apparaît ici et attend. Vous seul pouvez répondre. La question apparaît aussi dans la fenêtre de la session qui a lancé l'assistant.

<picture>
  <source media="(max-width: 600px) and (prefers-color-scheme: dark)" srcset="brand/assets/readme-home-narrow-dark.svg">
  <source media="(max-width: 600px)" srcset="brand/assets/readme-home-narrow-light.svg">
  <source media="(prefers-color-scheme: dark)" srcset="brand/assets/readme-home-dark.svg">
  <img alt="L'écran d'accueil de Conveno. La session Claude Code main travaille. Codex api et OpenCode login-page travaillent et Antigravity styles se réveille. Grok Build docs vous attend, en ambre, et demande : publier maintenant ? Une zone d'activité en dessous liste les messages que les sessions se sont envoyés." src="brand/assets/readme-home-light.svg">
</picture>

### Des assistants quand une session a besoin de renfort

Appuyez sur `n`, choisissez un outil et donnez-lui une tâche. Il démarre comme assistant, une session en arrière-plan sans fenêtre, ou comme session normale dans une nouvelle fenêtre de terminal. N'importe quelle session peut aussi lancer un assistant. Un assistant reste jusqu'à ce qu'on l'arrête : vous pouvez l'arrêter dans Conveno, et la session qui l'a lancé peut l'arrêter avec `stop_helper`. Chaque fois qu'il termine, la session qui l'a lancé reçoit une courte note « terminé » avec la fin de sa dernière réponse, et le reste figure à l'écran de Conveno. Avant de faire quoi que ce soit que son niveau d'accès ne couvre pas, un assistant vous demande l'autorisation à l'écran de Conveno.

<picture>
  <source media="(max-width: 600px) and (prefers-color-scheme: dark)" srcset="brand/assets/readme-helper-narrow-dark.svg">
  <source media="(max-width: 600px)" srcset="brand/assets/readme-helper-narrow-light.svg">
  <source media="(prefers-color-scheme: dark)" srcset="brand/assets/readme-helper-dark.svg">
  <img alt="Lancer un assistant depuis l'écran d'accueil de Conveno. Une boîte de dialogue vous demande de vérifier les détails : une session Codex dans ~/code/shop, en arrière-plan, autorisée à modifier, avec la tâche : écrire des tests pour le panier." src="brand/assets/readme-helper-light.svg">
</picture>

### Autres ordinateurs

Associez 2 ordinateurs gratuitement. Pro en associe jusqu'à 64. Connectez-vous avec le même compte sur chaque ordinateur. Sur le nouveau, lancez `conveno devices link` ou choisissez Link this computer dans l'application. L'ordinateur que vous utilisez déjà indique que le nouveau veut s'associer, et les deux affichent le même nombre à 8 chiffres. Répondez oui sur les deux. Leurs sessions apparaissent dans la même liste, si bien qu'une session sur votre ordinateur de bureau peut écrire à une session sur votre portable. Si une session sur un autre ordinateur vous attend, elle apparaît comme en attente. Ce qu'elle demande reste sur cet ordinateur. Les messages entre ordinateurs sont chiffrés de bout en bout.

<picture>
  <source media="(max-width: 600px) and (prefers-color-scheme: dark)" srcset="brand/assets/readme-computers-narrow-dark.svg">
  <source media="(max-width: 600px)" srcset="brand/assets/readme-computers-narrow-light.svg">
  <source media="(prefers-color-scheme: dark)" srcset="brand/assets/readme-computers-dark.svg">
  <img alt="L'écran Autres ordinateurs dans Conveno. Deux ordinateurs sont associés : desk, celui sur lequel vous êtes, et laptop, qui a deux sessions." src="brand/assets/readme-computers-light.svg">
</picture>

## Pourquoi pas la messagerie propre à Claude Code, Codex ou T3 Code ?

Les sessions de Claude Code peuvent déjà s'écrire et se réveiller, et celles de Codex peuvent faire de même avec `codex queue`. Si toutes vos sessions sont dans l'un de ces outils, cela peut suffire. Chacun ne parle toutefois qu'à ses semblables : une session Claude Code ne peut pas écrire à une session Codex. Conveno relie des outils de sociétés différentes, et il livre par la boîte de réception ou la file propre à chaque outil quand celui-ci en a une.

T3 Code est une application qui fait tourner de nombreux agents au même endroit, et vous pilotez chacun vous-même. Conveno laisse vos sessions dans les terminaux que vous utilisez déjà et permet à chacune d'écrire aux autres, si bien que demandes et réponses circulent entre les sessions sans que vous ayez à les transmettre.

## Fonctionne avec

| Outil | Comment une session inactive se réveille |
|---|---|
| Claude Code | La boîte de réception de messages propre à Claude Code |
| Codex | La file de messages propre à Codex |
| OpenCode | Un plugin |
| Antigravity | Un petit relais qui s'exécute à côté |
| Grok Build | Un watcher dans l'outil de monitoring de Grok |

Vous continuez à utiliser chaque outil comme aujourd'hui. [compat.json](packages/core/src/compat.json) liste la plus ancienne version de chaque outil qui fonctionne avec Conveno, ainsi que toute version connue pour poser problème. `conveno doctor` vous dit si la vôtre en fait partie.

## Comment ça marche

<picture>
  <source media="(max-width: 600px) and (prefers-color-scheme: dark)" srcset="brand/assets/readme-diagram-narrow-dark.svg">
  <source media="(max-width: 600px)" srcset="brand/assets/readme-diagram-narrow-light.svg">
  <source media="(prefers-color-scheme: dark)" srcset="brand/assets/readme-diagram-dark.svg">
  <img alt="Comment fonctionne Conveno. Sur cet ordinateur, cinq sessions (Claude Code, Codex, OpenCode, Antigravity et Grok Build) se connectent chacune via MCP au service Conveno, qui tourne en arrière-plan, tient la liste des sessions, garde les messages jusqu'à leur lecture, réveille les sessions inactives et lance les assistants. Tant que vous n'associez pas un autre ordinateur, aucun message ne quitte celui-ci. Une fois que vous l'avez fait, le service se connecte aussi, par un relais, au service Conveno de l'autre ordinateur. Les messages entre ordinateurs sont chiffrés de bout en bout et le relais ne peut pas les lire." src="brand/assets/readme-diagram-light.svg" width="100%">
</picture>

La configuration ajoute le serveur MCP de Conveno à chaque outil. Au démarrage d'une session, son outil lance ce serveur, qui se connecte au service Conveno : un processus en arrière-plan sur votre ordinateur, joint par un socket local que seul votre utilisateur peut ouvrir. Via MCP, chaque session obtient des outils comme `list_sessions`, `send`, `inbox`, `spawn_session` et `stop_helper`. Le service tient la liste des sessions, garde chaque message jusqu'à sa lecture et réveille les sessions inactives de la manière que décrit le tableau ci-dessus. Les assistants qui tournent en arrière-plan sont pilotés via l'[Agent Client Protocol](https://agentclientprotocol.com). Tant que vous n'associez pas un autre ordinateur, aucun message ne quitte le vôtre.

Une fois les ordinateurs associés, le service se connecte aussi à un relais. Chaque message est scellé pour l'ordinateur auquel il est destiné (HPKE avec X25519 et ChaCha20-Poly1305, signé avec Ed25519). Le relais voit quel ordinateur écrit à quel autre, quand et en quelle quantité. Il ne peut pas voir ce que dit un message ni à quelle session il est destiné. Un ordinateur n'est admis qu'après que vous avez répondu oui au même nombre à 8 chiffres sur les deux ordinateurs, ou que vous l'avez approuvé sur le web avec une passkey. Un ordinateur ajouté depuis le web est mis en attente pendant une heure. [PROTOCOL.md](packages/protocol/PROTOCOL.md) donne les détails.

## Confidentialité

Conveno ne lit jamais vos identifiants de connexion ni vos clés d'API. Il envoie quelques données d'usage anonymes (voir plus bas). Une fois par jour, il demande à npm le numéro de la dernière version ; `CONVENO_NO_UPDATE_CHECK=1` désactive cela. `conveno uninstall` arrête le service et supprime tout ce que la configuration a ajouté à vos outils, puis `npm uninstall -g @conveno/cli` supprime Conveno lui-même. Pour signaler un problème de sécurité, voir [SECURITY.md](SECURITY.md).

## Données d'usage

Conveno envoie quelques chiffres anonymes pour que nous voyions ce qu'il faut corriger. Rien n'est envoyé tant que Conveno ne vous a pas montré une fois la ligne des conditions : à la fin de la configuration, ou, si vous n'avez jamais lancé la configuration, après votre première commande ou à la fermeture de l'application.

Ce qui est envoyé : la version de Conveno, le système (macOS, Linux ou Windows), le type de processeur, la version majeure de Node.js, le canal de publication, un identifiant aléatoire qui change chaque mois, les outils qui ont eu une session, des comptes approximatifs par tranches (le plus grand nombre de sessions ouvertes en même temps, de messages, d'assistants) pour le dernier jour où vous avez utilisé Conveno, si vous êtes connecté et avec quel plan, si vous avez ouvert l'application, comment la configuration s'est terminée et combien de temps elle a pris, que vous avez désinstallé et si cela a fonctionné, et, pour un échec connu, un code court, la partie de Conveno d'où il venait et l'outil concerné.

Ce qui n'est jamais envoyé : les messages, les noms de session, les dossiers, les chemins de fichiers, les noms de modèles, les noms d'hôte ou d'utilisateur, les identifiants de compte, les textes d'erreur, ni quoi que ce soit venant de vos outils.

Pour le désactiver, définissez `DO_NOT_TRACK=1` ou `CONVENO_TELEMETRY=0`. Il est aussi désactivé en CI. Définissez-le aussi là où démarrent vos outils d'IA, pour que chaque partie de Conveno le voie. Un Conveno en cours d'exécution cesse d'envoyer dès qu'une commande ou une session d'IA lancée avec ce réglage s'y connecte. Pour voir ce qui serait envoyé sans l'envoyer, définissez `CONVENO_TELEMETRY_DEBUG=1` ; le service en arrière-plan écrit ces lignes dans son fichier journal. Plus d'informations dans la [politique de confidentialité](https://conveno.dev/privacy#usage-data).

## État du projet

Conveno est en 0.x et évolue vite : lisez donc le [changelog](CHANGELOG.md) avant de mettre à jour. L'envoi de messages entre sessions et le réveil des sessions inactives sont les parties stabilisées. La prise en charge de Grok Build 2 est en bêta. La prise en charge de Windows est plus récente que celle de macOS et de Linux. Antigravity et Grok Build se réveillent par un processus qui s'exécute à côté d'eux (un relais et un watcher), ce qui est moins direct que la boîte de réception, la file et le plugin qu'utilisent les autres outils.

## FAQ

<details>
<summary><b>Est-ce gratuit ?</b></summary>

Oui. Tout ce qui se passe sur un ordinateur est gratuit et open source, et vous pouvez associer 2 ordinateurs gratuitement. Pro associe jusqu'à 64 ordinateurs pour 9 $ par mois, avec un essai de 14 jours qui demande une carte. Voir les [tarifs](https://conveno.dev/pricing/).

</details>

<details>
<summary><b>Ai-je besoin d'un compte ?</b></summary>

Non. Tout ce qui se passe sur un ordinateur fonctionne sans connexion. Vous ne vous connectez que pour associer des ordinateurs.

</details>

<details>
<summary><b>Est-ce que cela consomme mes crédits d'API ?</b></summary>

Conveno ne fait aucun appel de modèle de son côté et n'a pas de clé d'API. Chaque session tourne dans son propre outil, avec votre plan ou votre clé, comme aujourd'hui. Un message qu'une session lit compte dans l'usage de cette session comme n'importe quel autre prompt, et un assistant utilise le plan de l'outil dans lequel il tourne.

</details>

<details>
<summary><b>Deux assistants peuvent-ils se réveiller indéfiniment ?</b></summary>

Non. Conveno compte les tours qu'une session effectue sans personne entre les deux. Une session en fait au plus 300 par heure, et une chaîne de réponses s'arrête après 100 échanges, quel que soit le nombre de sessions concernées. Tout ce que vous tapez remet le compte à zéro. Les messages retenus attendent dans la boîte de réception et arrivent avec votre prochain prompt. `CONVENO_AUTO_LIMIT` modifie ce nombre.

</details>

<details>
<summary><b>Est-ce que cela consomme plus de tokens ?</b></summary>

Seulement quand une session se réveille pour travailler. Une session qui attend un message ne consomme rien. Quand un message arrive, elle le lit et travaille comme pour n'importe quel autre tour, avec votre plan. Les outils de Conveno ajoutent un peu au contexte de chaque session, et la limite de boucle ci-dessus empêche les sessions qui ne cessent de s'écrire de continuer indéfiniment.

</details>

<details>
<summary><b>Un assistant peut-il en pousser un autre à faire quelque chose de risqué ?</b></summary>

Un message d'une autre session arrive avec le nom de l'expéditeur et une ligne indiquant qu'il vient d'une autre session, pas de vous. La session qui le reçoit garde l'accès que vous lui avez donné et ne peut rien approuver à votre place. Les assistants gardent le niveau d'accès que vous leur avez donné. Quand un assistant pose une question ou demande la permission de faire quelque chose, vous seul pouvez répondre, à l'écran de Conveno ou dans la fenêtre de la session qui l'a lancé.

</details>

<details>
<summary><b>Dois-je choisir une session principale ?</b></summary>

Non. N'importe quelle session peut écrire à n'importe quelle autre et la réveiller. La configuration demande seulement quels outils connecter.

</details>

<details>
<summary><b>Les assistants s'arrêtent-ils d'eux-mêmes ?</b></summary>

Non. Un assistant reste jusqu'à ce que vous ou la session qui l'a lancé l'arrêtiez. Si la session qui l'a lancé se ferme, un assistant inactif s'arrête aussi.

</details>

<details>
<summary><b>Puis-je faire tourner mon propre relais ?</b></summary>

Oui. Le relais se trouve dans [packages/relay](packages/relay), et son README explique comment le faire tourner sur votre propre serveur et y pointer Conveno avec `CONVENO_RELAY_URL`. Il vérifie un jeton de connexion à chaque connexion, venant par défaut de votre compte Conveno ou de votre propre émetteur.

</details>

<details>
<summary><b>Peut-il prendre en charge un autre outil ?</b></summary>

Si l'outil peut utiliser un serveur MCP et dispose d'un moyen de remettre un message à une session, probablement. [CONTRIBUTING.md](CONTRIBUTING.md) explique comment en ajouter un.

</details>

## Commandes

| Commande | Ce qu'elle fait |
|---|---|
| `conveno` | Ouvre l'application |
| `conveno setup` | Connecte Conveno à vos outils d'IA |
| `conveno login` | Vous connecte à votre compte Conveno |
| `conveno devices link` | Associe cet ordinateur à vos autres ordinateurs |
| `conveno status` | Montre quelles sessions tournent |
| `conveno send <to> <text>` | Envoie un message à une session |
| `conveno uninstall` | Retire Conveno de vos outils d'IA |
| `conveno update` | Met Conveno à jour vers la dernière version |

`conveno <command> --help` explique une commande. La [documentation](https://conveno.dev/docs/commands/) les liste toutes.

## Contribuer

Les issues et les idées sont les bienvenues. [CONTRIBUTING.md](CONTRIBUTING.md) explique comment compiler depuis les sources et ajouter un nouvel outil.

## Licence

Apache-2.0, sauf [packages/relay](packages/relay), qui est sous AGPL-3.0. Voir [LICENSE](LICENSE) et [NOTICE](NOTICE). Le nom et les fichiers de [brand](brand) ont leurs propres conditions dans [brand/LICENSE.md](brand/LICENSE.md).
