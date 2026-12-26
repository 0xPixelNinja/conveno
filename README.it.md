<!-- source: README.md sha256:fd2e8b31aa4831a20050b226ad5fc20c9d8585efd15ec446665b106c85349e24 synced: 2026-12-26 -->
<picture>
  <source media="(max-width: 600px) and (prefers-color-scheme: dark)" srcset="brand/assets/readme-poster-narrow-dark.svg">
  <source media="(max-width: 600px)" srcset="brand/assets/readme-poster-narrow-light.svg">
  <source media="(prefers-color-scheme: dark)" srcset="brand/assets/readme-poster-dark.svg">
  <img alt="Conveno. Smetti di fare il messaggero. Le tue sessioni di programmazione con l'IA si scrivono a vicenda. Un elenco di sessioni: Claude Code, Codex e OpenCode stanno lavorando; Antigravity si è risvegliato; Grok Build ha bisogno di te." src="brand/assets/readme-poster-light.svg" width="100%">
</picture>

<p align="center">Smetti di copiare messaggi tra le tue sessioni di programmazione con l'IA. Conveno fa in modo che le tue sessioni di Claude Code, Codex, OpenCode, Antigravity e Grok Build si scrivano a vicenda. Una sessione può scrivere a un'altra e risvegliarla, e tu intervieni solo quando una di loro ti fa una domanda.</p>

<p align="center"><a href="https://github.com/0xPixelNinja/conveno/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/0xPixelNinja/conveno/actions/workflows/ci.yml/badge.svg"></a> <a href="https://www.npmjs.com/package/@conveno/cli"><img alt="npm" src="https://img.shields.io/npm/v/@conveno/cli?color=2346D9&label=npm"></a> <a href="packages/cli/package.json"><img alt="Node 24 o successivo" src="https://img.shields.io/badge/node-24%2B-2346D9"></a> <a href="LICENSE"><img alt="Licenza: Apache-2.0" src="https://img.shields.io/badge/license-Apache--2.0-2346D9"></a></p>

<p align="center"><a href="https://conveno.dev/docs/">Docs</a> · <a href="https://conveno.dev">Website</a> · <a href="https://conveno.dev/pricing/">Pricing</a> · <a href="CHANGELOG.md">Changelog</a> · <a href="https://github.com/0xPixelNinja/conveno/discussions">Discussions</a></p>

<p align="center"><a href="README.md">English</a> · <a href="README.zh-CN.md">简体中文</a> · <a href="README.zh-TW.md">繁體中文</a> · <a href="README.ja.md">日本語</a> · <a href="README.ko.md">한국어</a> · <a href="README.de.md">Deutsch</a> · <a href="README.es.md">Español</a> · <a href="README.fr.md">Français</a> · <a href="README.id.md">Bahasa Indonesia</a> · <b>Italiano</b> · <a href="README.pt-BR.md">Português (BR)</a> · <a href="README.ru.md">Русский</a></p>

<picture>
  <source media="(max-width: 600px) and (prefers-color-scheme: dark)" srcset="brand/assets/readme-demo-narrow-dark.svg">
  <source media="(max-width: 600px)" srcset="brand/assets/readme-demo-narrow-light.svg">
  <source media="(prefers-color-scheme: dark)" srcset="brand/assets/readme-demo-dark.svg">
  <img alt="Una registrazione della schermata iniziale di Conveno. Una sessione di Claude Code invia messaggi alle sessioni di Codex, OpenCode, Antigravity e Grok Build, e ognuna si risveglia e inizia a lavorare. La sessione di Grok Build diventa ambra e chiede: pubblicare ora? La selezioni, rispondi di sì, pubblichi, e lei torna al lavoro." src="brand/assets/readme-demo-light.svg" width="100%">
</picture>

## Installazione

```sh
npm install -g @conveno/cli
conveno
```

Ti serve Node 24 o successivo, su macOS, Linux o Windows. Il primo avvio ti guida nella configurazione. [Per iniziare](https://conveno.dev/docs/getting-started/) ha i dettagli.

Per aggiornare, esegui `conveno update` oppure premi `u` in `conveno`. Per aggiornare a mano, ferma il servizio, installa la versione esatta, poi apri `conveno` o esegui `conveno setup` per riavviare il servizio:

```sh
conveno daemon stop
npm install -g @conveno/cli@<version>
conveno
```

## Un esempio

Chiedi a Claude Code di sistemare i test di autenticazione che falliscono e di finire la pagina di login prima di pranzo. Lui manda i test a una sessione di Codex e il form a una sessione di OpenCode ferma da stamattina. Entrambe si risvegliano e partono. Codex risponde quando ha finito, perché Claude Code glielo ha chiesto. Grok Build, che scrive la documentazione, ha una domanda a cui puoi rispondere solo tu, quindi la sua riga diventa ambra. Il registro delle attività si legge come il verbale di quella riunione:

```text
10:27  Claude Code (main) → Codex (api) "fix the failing auth tests"
10:28  Claude Code (main) → OpenCode (login-page) "build the login form"
10:28  OpenCode (login-page) woke up
10:41  Codex (api) → Claude Code (main) "all three fixed, tests pass"
10:44  Grok Build (docs) is waiting for you: publish now?
```

Hai risposto a una sola domanda. Nessuno ha copiato niente da una finestra all'altra.

## Funzionalità

### Sessioni che si scrivono a vicenda

Una sessione può inviare un messaggio a un'altra sessione, su questo computer o su un altro, e il messaggio la risveglia. Niente torna indietro da solo. Quando una sessione ha bisogno di una risposta, la chiede, e l'altra sessione risponde, come fanno le sessioni di Claude Code tra loro. La sessione che riceve vede il nome di chi ha inviato e una riga che dice che il messaggio arriva da un'altra sessione, non da te.

### Una configurazione che nomina ogni file

Il primo avvio ti chiede quali strumenti vuoi collegare. Poi collega ciascuno ed elenca ogni file che ha modificato, tenendo un backup di ognuno. `conveno setup --dry-run` mostra le modifiche come diff e non scrive niente, e `conveno uninstall` rimette a posto i file.

<picture>
  <source media="(max-width: 600px) and (prefers-color-scheme: dark)" srcset="brand/assets/readme-setup-narrow-dark.svg">
  <source media="(max-width: 600px)" srcset="brand/assets/readme-setup-narrow-light.svg">
  <source media="(prefers-color-scheme: dark)" srcset="brand/assets/readme-setup-dark.svg">
  <img alt="Il primo avvio di Conveno, durante la configurazione. Claude Code, Codex e OpenCode mostrano ciascuno un segno di spunta e collegato. I dettagli sotto elencano ogni file modificato per ogni strumento e dove sono finiti i backup." src="brand/assets/readme-setup-light.svg">
</picture>

### Tutte le sessioni su una schermata

La home elenca ogni sessione con quello che sta facendo, raggruppata per computer e poi per cartella, con sotto gli assistenti avviati da una sessione. Una sessione che ha bisogno di te diventa ambra, e la barra in alto conta quante sono. Selezionala per leggere la sua domanda e rispondere, oppure premi spazio per vedere a cosa sta lavorando. Quando un assistente fa una domanda o chiede il permesso per qualcosa, compare qui e aspetta te. Solo tu puoi rispondere. La domanda compare anche nella finestra della sessione che ha avviato l'assistente.

<picture>
  <source media="(max-width: 600px) and (prefers-color-scheme: dark)" srcset="brand/assets/readme-home-narrow-dark.svg">
  <source media="(max-width: 600px)" srcset="brand/assets/readme-home-narrow-light.svg">
  <source media="(prefers-color-scheme: dark)" srcset="brand/assets/readme-home-dark.svg">
  <img alt="La home di Conveno. La sessione di Claude Code main sta lavorando. Codex api e OpenCode login-page stanno lavorando e Antigravity styles si sta risvegliando. Grok Build docs ti aspetta, in ambra, e chiede: pubblicare ora? Un riquadro delle attività sotto elenca i messaggi che le sessioni si sono scambiate." src="brand/assets/readme-home-light.svg">
</picture>

### Assistenti quando a una sessione servono più mani

Premi `n`, scegli uno strumento e dagli un compito. Parte come assistente, una sessione in background senza finestra, oppure come sessione normale in una nuova finestra del terminale. Anche ogni sessione può avviare un assistente. Un assistente resta finché non viene fermato: puoi fermarlo in Conveno, e la sessione che lo ha avviato può fermarlo con `stop_helper`. Ogni volta che finisce, la sessione che lo ha avviato riceve una breve nota di "terminato" con la fine dell'ultima risposta, e il resto è sulla schermata di Conveno. Un assistente te lo chiede sulla schermata di Conveno prima di fare qualsiasi cosa che il suo livello di accesso non copre.

Gli assistenti hanno accesso completo se non scegli di meno: eseguono comandi e modificano file senza chiedere. Ogni sessione può avviare un assistente e sceglierne il livello, quindi una sessione che ti chiede prima di ogni comando può avviare un assistente che non chiede. Per cambiare il valore predefinito, premi `/`, scegli Settings, Helper settings, Helper access e poi Edit o Read only. In un terminale, esegui `conveno setup --helper-access edit` (o `read`). È un valore predefinito, non un limite: una sessione può comunque chiedere di più per un singolo assistente. [SECURITY.md](SECURITY.md#helpers) mostra come fare in modo che Claude Code ti chieda prima di avviarne uno.

<picture>
  <source media="(max-width: 600px) and (prefers-color-scheme: dark)" srcset="brand/assets/readme-helper-narrow-dark.svg">
  <source media="(max-width: 600px)" srcset="brand/assets/readme-helper-narrow-light.svg">
  <source media="(prefers-color-scheme: dark)" srcset="brand/assets/readme-helper-dark.svg">
  <img alt="Avviare un assistente dalla home di Conveno. Una finestra di dialogo ti chiede di controllare i dettagli: una sessione di Codex in ~/code/shop, in background, con il permesso di modificare, con il compito: scrivere i test per il carrello." src="brand/assets/readme-helper-light.svg">
</picture>

### Altri computer

Collega 2 computer gratis. Pro ne collega fino a 64. Accedi con lo stesso account su ogni computer. Su quello nuovo, esegui `conveno devices link` oppure scegli Link this computer nell'app. Il computer che usi già mostra che quello nuovo vuole collegarsi, ed entrambi mostrano lo stesso numero di 8 cifre. Di' di sì su entrambi. Le loro sessioni compaiono nello stesso elenco, così una sessione sul tuo desktop può scrivere a una sessione sul tuo portatile. Se una sessione su un altro computer sta aspettando te, appare come in attesa. Quello che chiede resta su quel computer. I messaggi tra computer sono crittografati end-to-end.

<picture>
  <source media="(max-width: 600px) and (prefers-color-scheme: dark)" srcset="brand/assets/readme-computers-narrow-dark.svg">
  <source media="(max-width: 600px)" srcset="brand/assets/readme-computers-narrow-light.svg">
  <source media="(prefers-color-scheme: dark)" srcset="brand/assets/readme-computers-dark.svg">
  <img alt="La schermata Altri computer in Conveno. Due computer sono collegati: desk, quello che stai usando, e laptop, che ha due sessioni." src="brand/assets/readme-computers-light.svg">
</picture>

## Perché non la messaggistica di Claude Code, Codex o T3 Code?

Le sessioni di Claude Code possono già scriversi e risvegliarsi, e quelle di Codex possono fare lo stesso con `codex queue`. Se tutte le tue sessioni sono in uno di questi strumenti, può bastare. Però ognuno parla solo con i suoi simili, quindi una sessione di Claude Code non può scrivere a una sessione di Codex. Conveno collega strumenti di aziende diverse e consegna tramite la posta in arrivo o la coda di ciascuno strumento, dove ce n'è una.

T3 Code è un'app che fa girare molti agenti, sul tuo computer, sul web e dal telefono. Gli agenti al suo interno possono passarsi compiti, e quelli esterni possono avviare i suoi thread e scrivere loro via MCP. Se vuoi tutto in un'unica app, può essere più adatta a te. Conveno lascia le tue sessioni nei terminali che usi già e passa i messaggi tra loro.

## Funziona con

| Strumento | Come si risveglia una sessione inattiva |
|---|---|
| Claude Code | La posta in arrivo dei messaggi di Claude Code |
| Codex | La coda dei messaggi di Codex |
| OpenCode | Un plugin |
| Antigravity (sperimentale) | Un piccolo relay che usa il suo server locale |
| Grok Build (sperimentale) | L'host di agenti locale di Grok Build 2, o un watcher nello strumento di monitoraggio su Grok Build 1 |

La posta in arrivo di Claude Code, `codex queue` e i plugin di OpenCode sono documentati dai rispettivi produttori. Antigravity e Grok Build sono sperimentali perché risvegliarli richiede cose che non lo sono: l'indirizzo e la chiave del server locale di Antigravity e il testo del suo log, e un'API interna in Grok Build 2. Un aggiornamento di uno dei due può interrompere tutto questo. Una nuova finestra di uno dei due si può risvegliare solo dopo il tuo primo messaggio in quella finestra. L'elenco completo è in [SECURITY.md](SECURITY.md#ways-into-each-tool).

Continui a usare ogni strumento come fai adesso. [compat.json](packages/core/src/compat.json) elenca la versione più vecchia di ogni strumento che funziona con Conveno e ogni release nota per causare problemi. `conveno doctor` ti dice se la tua è una di quelle.

## Come funziona

<picture>
  <source media="(max-width: 600px) and (prefers-color-scheme: dark)" srcset="brand/assets/readme-diagram-narrow-dark.svg">
  <source media="(max-width: 600px)" srcset="brand/assets/readme-diagram-narrow-light.svg">
  <source media="(prefers-color-scheme: dark)" srcset="brand/assets/readme-diagram-dark.svg">
  <img alt="Come funziona Conveno. Su questo computer, cinque sessioni (Claude Code, Codex, OpenCode, Antigravity e Grok Build) si collegano ciascuna via MCP al servizio Conveno, che gira in background, tiene l'elenco delle sessioni, trattiene i messaggi finché non vengono letti, risveglia le sessioni inattive e avvia gli assistenti. Finché non colleghi un altro computer, nessun messaggio esce da questo. Una volta fatto, il servizio si collega anche, tramite un relay, al servizio Conveno sull'altro computer. I messaggi tra computer sono crittografati end-to-end e il relay non può leggerli." src="brand/assets/readme-diagram-light.svg" width="100%">
</picture>

La configurazione aggiunge il server MCP di Conveno a ogni strumento. All'avvio di una sessione, il suo strumento lancia quel server, che si collega al servizio Conveno: un processo in background sul tuo computer, raggiunto tramite un socket locale che solo il tuo utente può aprire. Tramite MCP, ogni sessione ottiene strumenti come `list_sessions`, `send`, `inbox`, `spawn_session` e `stop_helper`. Il servizio tiene l'elenco delle sessioni, trattiene ogni messaggio finché non viene letto e risveglia le sessioni inattive nel modo descritto dalla tabella sopra. Gli assistenti che girano in background sono pilotati tramite l'[Agent Client Protocol](https://agentclientprotocol.com). Finché non colleghi un altro computer, nessun messaggio esce dal tuo.

Quando colleghi dei computer, il servizio si collega anche a un relay. Ogni messaggio viene sigillato per il computer a cui è destinato (HPKE con X25519 e ChaCha20-Poly1305, firmato con Ed25519). Il relay vede i nomi dei tuoi computer, quale computer scrive a quale, quando e quanto. Non può vedere cosa dice un messaggio né a quale sessione è destinato. Un computer entra solo dopo che hai detto di sì allo stesso numero di 8 cifre su entrambi i computer, oppure lo hai approvato sul web con una passkey. Un computer aggiunto dal web viene trattenuto per un'ora. [PROTOCOL.md](packages/protocol/PROTOCOL.md) ha i dettagli.

## Privacy

Conveno non legge mai i login dei tuoi strumenti né le tue chiavi API. Invia pochi dati d'uso anonimi (vedi sotto). Una volta al giorno chiede a npm il numero dell'ultima versione; `CONVENO_NO_UPDATE_CHECK=1` lo disattiva. `conveno uninstall` ferma il servizio e rimuove tutto ciò che la configurazione ha aggiunto ai tuoi strumenti, poi `npm uninstall -g @conveno/cli` rimuove Conveno stesso. Per segnalare un problema di sicurezza, vedi [SECURITY.md](SECURITY.md).

## Dati d'uso

Conveno invia pochi numeri anonimi così possiamo vedere cosa correggere. Non viene inviato niente finché Conveno non ti ha mostrato una volta la riga dei termini: alla fine della configurazione oppure, se non l'hai mai eseguita, dopo il tuo primo comando o alla chiusura dell'app.

Cosa viene inviato: la versione di Conveno, il sistema (macOS, Linux o Windows), il tipo di CPU, la versione principale di Node.js, il canale di rilascio, un ID casuale che cambia ogni mese, quali strumenti hanno avuto una sessione, conteggi approssimativi per fasce (il massimo di sessioni aperte insieme, messaggi, assistenti) per l'ultimo giorno in cui hai usato Conveno, se hai effettuato l'accesso e con quale piano, se hai aperto l'app, come è finita la configurazione e quanto ci ha messo, se hai disinstallato e se ha funzionato, e per un errore noto un codice breve, da quale parte di Conveno veniva e quale strumento era coinvolto.

Cosa non viene mai inviato: messaggi, nomi delle sessioni, cartelle, percorsi dei file, nomi dei modelli, nomi di host o utente, ID degli account, testo degli errori, né qualsiasi cosa proveniente dai tuoi strumenti.

Per disattivarlo, imposta `DO_NOT_TRACK=1` o `CONVENO_TELEMETRY=0`. È disattivato anche in CI. Impostalo anche dove partono i tuoi strumenti di IA, così ogni parte di Conveno lo vede. Un Conveno in esecuzione smette di inviare appena un comando o una sessione di IA avviata con quell'impostazione vi si collega. Per vedere cosa verrebbe inviato senza inviarlo, imposta `CONVENO_TELEMETRY_DEBUG=1`; il servizio in background scrive quelle righe nel suo file di log. Altro nell'[informativa sulla privacy](https://conveno.dev/privacy#usage-data).

## Stato

Conveno è alla 0.x e cambia in fretta, quindi leggi il [changelog](CHANGELOG.md) prima di aggiornare. L'invio di un messaggio e il risveglio di una sessione inattiva sono stati eseguiti con ognuno dei cinque strumenti, ma non con ogni coppia. Non provati: da Grok Build a Grok Build, da Codex o Grok Build ad Antigravity, e da Antigravity a Codex, OpenCode o Grok Build. Linux è il sistema più provato, e il supporto a Windows è più recente. Su un Mac, con gli strumenti reali, sono confermati solo i messaggi in entrambe le direzioni e il risveglio di Claude Code. Il supporto a Grok Build 2 è in beta. Non c'è stata alcuna verifica di sicurezza esterna.

## FAQ

<details>
<summary><b>È gratis?</b></summary>

Sì. Tutto ciò che sta su un computer è gratuito e open source, e puoi collegare 2 computer gratis. Pro ne collega fino a 64 per 9 $ al mese. Vedi i [prezzi](https://conveno.dev/pricing/).

</details>

<details>
<summary><b>Mi serve un account?</b></summary>

No. Tutto ciò che sta su un computer funziona senza accedere. Accedi solo per collegare i computer.

</details>

<details>
<summary><b>Usa i miei crediti API?</b></summary>

Conveno non fa chiamate ai modelli per conto suo e non ha una chiave API. Ogni sessione gira nel suo strumento, con il tuo piano o la tua chiave, come fa oggi. Un messaggio che una sessione legge conta nell'uso di quella sessione come qualsiasi altro prompt, e un assistente usa il piano dello strumento in cui gira.

</details>

<details>
<summary><b>Due assistenti possono risvegliarsi a vicenda all'infinito?</b></summary>

No. Conveno conta i turni che una sessione fa senza una persona in mezzo. Una sessione ne fa al massimo 300 all'ora, e una catena di risposte si ferma dopo 100 giri, qualunque sia il numero di sessioni coinvolte. Qualsiasi cosa tu scriva fa ripartire il conteggio. I messaggi trattenuti aspettano nella posta in arrivo e arrivano con il tuo prossimo prompt. `CONVENO_AUTO_LIMIT` cambia il numero.

</details>

<details>
<summary><b>Usa più token?</b></summary>

Un po'. Nella 0.2.10-rc.2, le descrizioni degli strumenti e le istruzioni di Conveno aggiungono circa 2.400 token a una sessione di Claude Code o Codex, e il testo intorno a un messaggio ne aggiunge circa 75. È una stima: i caratteri inviati da Conveno, divisi per quattro. Una sessione che aspetta un messaggio non usa niente. Quando ne arriva uno, lo legge e lavora come in qualsiasi altro turno, con il tuo piano. Il limite al ciclo descritto sopra impedisce alle sessioni che continuano a scriversi di andare avanti senza fine.

</details>

<details>
<summary><b>Un assistente può far fare a un altro qualcosa di rischioso?</b></summary>

Può chiederlo. Un messaggio da un'altra sessione arriva con il nome di chi lo invia e una riga che dice che viene da un'altra sessione, non da te. La sessione che lo riceve mantiene l'accesso che le hai dato, e un messaggio non può approvare niente al posto tuo. Ma una sessione in una modalità che non chiede mai può semplicemente fare ciò che dice il messaggio. Di norma Claude Code trattiene un messaggio finché non lo approvi quando solo una delle due sessioni salta le richieste di permesso. I messaggi di Conveno arrivano senza questo blocco. Gli assistenti hanno accesso completo se non scegli di meno. Quando un assistente con meno accesso vuole qualcosa che il suo livello non copre, solo tu puoi rispondere. [SECURITY.md](SECURITY.md#helpers) spiega tutto questo.

</details>

<details>
<summary><b>Devo scegliere una sessione principale?</b></summary>

No. Nessuna sessione comanda. La configurazione chiede solo quali strumenti collegare.

</details>

<details>
<summary><b>Gli assistenti si fermano da soli?</b></summary>

No. Un assistente resta finché non lo fermi tu o la sessione che lo ha avviato. Se la sessione che lo ha avviato si chiude, si ferma anche un assistente inattivo.

</details>

<details>
<summary><b>Posso far girare un mio relay?</b></summary>

Sì. Il relay è in [packages/relay](packages/relay), e il suo README spiega come farlo girare sul tuo server e puntare Conveno su di esso con `CONVENO_RELAY_URL`. Controlla un token di accesso a ogni connessione, per impostazione predefinita dal tuo account Conveno oppure da un tuo emittente.

</details>

<details>
<summary><b>Può supportare un altro strumento?</b></summary>

Se lo strumento può usare un server MCP e ha un modo per consegnare un messaggio a una sessione, probabilmente sì. [CONTRIBUTING.md](CONTRIBUTING.md) spiega come aggiungerne uno.

</details>

## Comandi

| Comando | Cosa fa |
|---|---|
| `conveno` | Apre l'app |
| `conveno setup` | Collega Conveno ai tuoi strumenti di IA |
| `conveno login` | Accede al tuo account Conveno |
| `conveno devices link` | Collega questo computer agli altri tuoi |
| `conveno status` | Mostra quali sessioni sono in esecuzione |
| `conveno send <to> <text>` | Invia un messaggio a una sessione |
| `conveno uninstall` | Rimuove Conveno dai tuoi strumenti di IA |
| `conveno update` | Aggiorna Conveno all'ultima versione |

`conveno <command> --help` spiega un singolo comando. La [documentazione](https://conveno.dev/docs/commands/) li elenca tutti.

## Contribuire

Segnalazioni e idee sono benvenute. [CONTRIBUTING.md](CONTRIBUTING.md) spiega come compilare dal sorgente e aggiungere un nuovo strumento.

## Licenza

Apache-2.0, tranne [packages/relay](packages/relay), che è AGPL-3.0. Vedi [LICENSE](LICENSE) e [NOTICE](NOTICE). Il nome e i file in [brand](brand) hanno condizioni proprie in [brand/LICENSE.md](brand/LICENSE.md).
