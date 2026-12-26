<!-- source: README.md sha256:fd2e8b31aa4831a20050b226ad5fc20c9d8585efd15ec446665b106c85349e24 synced: 2026-12-26 -->
<picture>
  <source media="(max-width: 600px) and (prefers-color-scheme: dark)" srcset="brand/assets/readme-poster-narrow-dark.svg">
  <source media="(max-width: 600px)" srcset="brand/assets/readme-poster-narrow-light.svg">
  <source media="(prefers-color-scheme: dark)" srcset="brand/assets/readme-poster-dark.svg">
  <img alt="Conveno. Schluss damit, der Bote zu sein. Ihre KI-Coding-Sitzungen schreiben einander. Eine Sitzungsliste: Claude Code, Codex und OpenCode arbeiten; Antigravity ist aufgewacht; Grok Build braucht Sie." src="brand/assets/readme-poster-light.svg" width="100%">
</picture>

<p align="center">Schluss damit, Nachrichten zwischen Ihren KI-Coding-Sitzungen hin- und herzukopieren. Mit Conveno schicken sich Ihre Sitzungen von Claude Code, Codex, OpenCode, Antigravity und Grok Build gegenseitig Nachrichten. Eine Sitzung kann einer anderen eine Nachricht senden und sie aufwecken, und Sie greifen nur ein, wenn eine von ihnen Sie etwas fragt.</p>

<p align="center"><a href="https://github.com/0xPixelNinja/conveno/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/0xPixelNinja/conveno/actions/workflows/ci.yml/badge.svg"></a> <a href="https://www.npmjs.com/package/@conveno/cli"><img alt="npm" src="https://img.shields.io/npm/v/@conveno/cli?color=2346D9&label=npm"></a> <a href="packages/cli/package.json"><img alt="Node 24 oder neuer" src="https://img.shields.io/badge/node-24%2B-2346D9"></a> <a href="LICENSE"><img alt="Lizenz: Apache-2.0" src="https://img.shields.io/badge/license-Apache--2.0-2346D9"></a></p>

<p align="center"><a href="https://conveno.dev/docs/">Docs</a> · <a href="https://conveno.dev">Website</a> · <a href="https://conveno.dev/pricing/">Pricing</a> · <a href="CHANGELOG.md">Changelog</a> · <a href="https://github.com/0xPixelNinja/conveno/discussions">Discussions</a></p>

<p align="center"><a href="README.md">English</a> · <a href="README.zh-CN.md">简体中文</a> · <a href="README.zh-TW.md">繁體中文</a> · <a href="README.ja.md">日本語</a> · <a href="README.ko.md">한국어</a> · <b>Deutsch</b> · <a href="README.es.md">Español</a> · <a href="README.fr.md">Français</a> · <a href="README.id.md">Bahasa Indonesia</a> · <a href="README.it.md">Italiano</a> · <a href="README.pt-BR.md">Português (BR)</a> · <a href="README.ru.md">Русский</a></p>

<picture>
  <source media="(max-width: 600px) and (prefers-color-scheme: dark)" srcset="brand/assets/readme-demo-narrow-dark.svg">
  <source media="(max-width: 600px)" srcset="brand/assets/readme-demo-narrow-light.svg">
  <source media="(prefers-color-scheme: dark)" srcset="brand/assets/readme-demo-dark.svg">
  <img alt="Eine Aufnahme des Conveno-Startbildschirms. Eine Claude-Code-Sitzung schickt Nachrichten an Sitzungen von Codex, OpenCode, Antigravity und Grok Build, und jede wacht auf und beginnt zu arbeiten. Die Grok-Build-Sitzung wird bernsteinfarben und fragt: Jetzt veröffentlichen? Sie wählen sie aus, antworten mit Ja, veröffentlichen, und sie arbeitet weiter." src="brand/assets/readme-demo-light.svg" width="100%">
</picture>

## Installation

```sh
npm install -g @conveno/cli
conveno
```

Sie brauchen Node 24 oder neuer, unter macOS, Linux oder Windows. Beim ersten Start führt Sie Conveno durch die Einrichtung. Details finden Sie unter [Erste Schritte](https://conveno.dev/docs/getting-started/).

Zum Aktualisieren führen Sie `conveno update` aus oder drücken in `conveno` die Taste `u`. Wenn Sie manuell aktualisieren möchten, stoppen Sie den Dienst, installieren Sie die genaue Version und öffnen Sie dann `conveno` oder führen Sie `conveno setup` aus, um den Dienst wieder zu starten:

```sh
conveno daemon stop
npm install -g @conveno/cli@<version>
conveno
```

## Ein Beispiel

Sie bitten Claude Code, die fehlschlagenden Auth-Tests zu reparieren und die Login-Seite vor dem Mittagessen fertigzustellen. Es schickt die Tests an eine Codex-Sitzung und das Formular an eine OpenCode-Sitzung, die seit heute Morgen untätig herumsteht. Beide wachen auf und legen los. Codex antwortet, wenn es fertig ist, weil Claude Code darum gebeten hat. Grok Build, das die Dokumentation schreibt, hat eine Frage, die nur Sie beantworten können, also wird seine Zeile bernsteinfarben. Das Aktivitätsprotokoll liest sich wie das Protokoll dieser Besprechung:

```text
10:27  Claude Code (main) → Codex (api) "fix the failing auth tests"
10:28  Claude Code (main) → OpenCode (login-page) "build the login form"
10:28  OpenCode (login-page) woke up
10:41  Codex (api) → Claude Code (main) "all three fixed, tests pass"
10:44  Grok Build (docs) is waiting for you: publish now?
```

Sie haben eine Frage beantwortet. Niemand hat etwas von einem Fenster ins andere kopiert.

## Funktionen

### Sitzungen, die sich gegenseitig Nachrichten schicken

Eine Sitzung kann eine Nachricht an eine andere Sitzung senden, auf diesem Computer oder auf einem anderen, und die Nachricht weckt sie auf. Von selbst kommt nichts zurück. Braucht eine Sitzung eine Antwort, fragt sie nach, und die andere Sitzung antwortet, so wie es auch die Sitzungen von Claude Code untereinander tun. Die empfangende Sitzung sieht den Namen des Absenders und eine Zeile, die sagt, dass die Nachricht von einer anderen Sitzung stammt und nicht von Ihnen.

### Einrichtung, die jede Datei nennt

Beim ersten Start fragt Conveno, welche Tools Sie verbinden möchten. Dann verbindet es jedes einzelne und listet jede Datei auf, die es geändert hat, und legt von jeder ein Backup an. `conveno setup --dry-run` zeigt die Änderungen als Diff und schreibt nichts, und `conveno uninstall` stellt die Dateien wieder her.

<picture>
  <source media="(max-width: 600px) and (prefers-color-scheme: dark)" srcset="brand/assets/readme-setup-narrow-dark.svg">
  <source media="(max-width: 600px)" srcset="brand/assets/readme-setup-narrow-light.svg">
  <source media="(prefers-color-scheme: dark)" srcset="brand/assets/readme-setup-dark.svg">
  <img alt="Der erste Start von Conveno bei der Einrichtung. Claude Code, Codex und OpenCode zeigen jeweils ein Häkchen und „verbunden“. Darunter ist für jedes Tool aufgelistet, welche Dateien Conveno geändert hat und wohin die Backups gelegt wurden." src="brand/assets/readme-setup-light.svg">
</picture>

### Alle Sitzungen auf einem Bildschirm

Die Startansicht listet jede Sitzung mit dem auf, was sie gerade tut, gruppiert nach Computer und dann nach Ordner, mit den Helfern, die eine Sitzung gestartet hat, darunter. Eine Sitzung, die Sie braucht, wird bernsteinfarben, und die obere Leiste zählt, wie viele es sind. Wählen Sie sie aus, um ihre Frage zu lesen und zu antworten, oder drücken Sie die Leertaste, um zu sehen, woran sie arbeitet. Wenn ein Helfer eine Frage stellt oder für etwas eine Berechtigung möchte, erscheint das hier und wartet auf Sie. Nur Sie können antworten. Die Frage erscheint auch im Fenster der Sitzung, die den Helfer gestartet hat.

<picture>
  <source media="(max-width: 600px) and (prefers-color-scheme: dark)" srcset="brand/assets/readme-home-narrow-dark.svg">
  <source media="(max-width: 600px)" srcset="brand/assets/readme-home-narrow-light.svg">
  <source media="(prefers-color-scheme: dark)" srcset="brand/assets/readme-home-dark.svg">
  <img alt="Der Conveno-Startbildschirm. Die Claude-Code-Sitzung main arbeitet. Codex api und OpenCode login-page arbeiten, und Antigravity styles wacht gerade auf. Grok Build docs wartet auf Sie, in Bernstein, und fragt: Jetzt veröffentlichen? Ein Aktivitätsfeld darunter listet die Nachrichten auf, die sich die Sitzungen geschickt haben." src="brand/assets/readme-home-light.svg">
</picture>

### Helfer, wenn eine Sitzung mehr Hände braucht

Drücken Sie `n`, wählen Sie ein Tool und geben Sie ihm eine Aufgabe. Es startet als Helfer, also als Hintergrundsitzung ohne Fenster, oder als normale Sitzung in einem neuen Terminalfenster. Auch jede Sitzung kann einen Helfer starten. Ein Helfer bleibt, bis er gestoppt wird: Sie können ihn in Conveno stoppen, und die Sitzung, die ihn gestartet hat, kann ihn mit `stop_helper` stoppen. Jedes Mal, wenn er fertig ist, erhält die Sitzung, die ihn gestartet hat, eine kurze Meldung „fertig“ mit dem Ende seiner letzten Antwort, und der Rest steht auf dem Bildschirm von Conveno. Bevor ein Helfer etwas tut, das seine Zugriffsstufe nicht abdeckt, fragt er Sie auf dem Bildschirm von Conveno.

Helfer haben vollen Zugriff, wenn Sie nichts Engeres wählen: Sie führen Befehle aus und ändern Dateien, ohne zu fragen. Jede Sitzung kann einen Helfer starten und seine Stufe wählen. Eine Sitzung, die Sie vor jedem Befehl fragt, kann also einen Helfer starten, der nicht fragt. Um den Standard zu ändern, drücken Sie `/`, wählen Settings, Helper settings, Helper access und dann Edit oder Read only. Im Terminal geht es mit `conveno setup --helper-access edit` (oder `read`). Das ist ein Standard, keine Grenze: Eine Sitzung kann für einen einzelnen Helfer weiterhin mehr verlangen. [SECURITY.md](SECURITY.md#helpers) zeigt, wie Claude Code Sie fragt, bevor es einen startet.

<picture>
  <source media="(max-width: 600px) and (prefers-color-scheme: dark)" srcset="brand/assets/readme-helper-narrow-dark.svg">
  <source media="(max-width: 600px)" srcset="brand/assets/readme-helper-narrow-light.svg">
  <source media="(prefers-color-scheme: dark)" srcset="brand/assets/readme-helper-dark.svg">
  <img alt="Einen Helfer vom Conveno-Startbildschirm aus starten. Ein Dialog bittet Sie, die Angaben zu prüfen: eine Codex-Sitzung in ~/code/shop, im Hintergrund, mit Bearbeitungsrecht, mit der Aufgabe: Tests für den Warenkorb schreiben." src="brand/assets/readme-helper-light.svg">
</picture>

### Andere Computer

Sie können 2 Computer kostenlos koppeln. Mit Pro sind es bis zu 64. Melden Sie sich auf jedem Computer mit demselben Konto an. Führen Sie auf dem neuen `conveno devices link` aus oder wählen Sie in der App „Link this computer“. Der Computer, den Sie schon nutzen, zeigt an, dass der neue sich koppeln möchte, und beide zeigen dieselbe 8-stellige Zahl. Bestätigen Sie auf beiden mit Ja. Ihre Sitzungen erscheinen dann in derselben Liste, sodass eine Sitzung auf Ihrem Desktop einer Sitzung auf Ihrem Laptop eine Nachricht schicken kann. Wartet eine Sitzung auf einem anderen Computer auf Sie, wird sie als wartend angezeigt. Was sie fragt, bleibt auf diesem Computer. Nachrichten zwischen Computern sind Ende-zu-Ende-verschlüsselt.

<picture>
  <source media="(max-width: 600px) and (prefers-color-scheme: dark)" srcset="brand/assets/readme-computers-narrow-dark.svg">
  <source media="(max-width: 600px)" srcset="brand/assets/readme-computers-narrow-light.svg">
  <source media="(prefers-color-scheme: dark)" srcset="brand/assets/readme-computers-dark.svg">
  <img alt="Der Bildschirm „Andere Computer“ in Conveno. Zwei Computer sind gekoppelt: desk, auf dem Sie gerade arbeiten, und laptop, der zwei Sitzungen hat." src="brand/assets/readme-computers-light.svg">
</picture>

## Warum nicht das Messaging von Claude Code, Codex oder T3 Code?

Sitzungen von Claude Code können einander bereits Nachrichten schicken und aufwecken, und Sitzungen von Codex können dasselbe mit `codex queue`. Wenn alle Ihre Sitzungen in einem dieser Tools laufen, reicht das vielleicht schon. Jedes Tool spricht aber nur mit seinesgleichen, eine Claude-Code-Sitzung kann also keiner Codex-Sitzung schreiben. Conveno verbindet Tools verschiedener Hersteller und liefert über den Posteingang oder die Warteschlange des jeweiligen Tools aus, wo es einen gibt.

T3 Code ist eine App, die viele Agenten ausführt, auf Ihrem Computer, im Web und vom Telefon aus. Agenten darin können einander Aufgaben übergeben, und Agenten außerhalb können über MCP Threads starten und ihnen schreiben. Wenn Sie alles in einer App haben möchten, passt sie vielleicht besser zu Ihnen. Conveno lässt Ihre Sitzungen in den Terminals, die Sie ohnehin nutzen, und gibt Nachrichten zwischen ihnen weiter.

## Funktioniert mit

| Tool | Wie eine untätige Sitzung aufwacht |
|---|---|
| Claude Code | Der eigene Nachrichten-Posteingang von Claude Code |
| Codex | Die eigene Nachrichtenwarteschlange von Codex |
| OpenCode | Ein Plugin |
| Antigravity (experimentell) | Ein kleines Relay, das den lokalen Server von Antigravity nutzt |
| Grok Build (experimentell) | Der lokale Agent-Host von Grok Build 2, bei Grok Build 1 ein Watcher im Monitor-Tool |

Der Posteingang von Claude Code, `codex queue` und die Plugins von OpenCode sind von ihren Herstellern dokumentiert. Antigravity und Grok Build sind experimentell, weil das Aufwecken dort Dinge braucht, die nicht dokumentiert sind: Adresse und Schlüssel des lokalen Servers von Antigravity und den Wortlaut seines Logs sowie eine interne API in Grok Build 2. Ein Update eines der beiden Tools kann das unterbrechen. Ein neues Fenster dieser Tools lässt sich erst nach Ihrer ersten Nachricht darin aufwecken. Die ganze Liste steht in [SECURITY.md](SECURITY.md#ways-into-each-tool).

Sie nutzen jedes Tool weiter wie bisher. [compat.json](packages/core/src/compat.json) listet die älteste Version jedes Tools auf, die mit Conveno funktioniert, sowie alle Releases, die bekanntermaßen Probleme machen. `conveno doctor` sagt Ihnen, ob Ihre Version dazugehört.

## So funktioniert es

<picture>
  <source media="(max-width: 600px) and (prefers-color-scheme: dark)" srcset="brand/assets/readme-diagram-narrow-dark.svg">
  <source media="(max-width: 600px)" srcset="brand/assets/readme-diagram-narrow-light.svg">
  <source media="(prefers-color-scheme: dark)" srcset="brand/assets/readme-diagram-dark.svg">
  <img alt="So funktioniert Conveno. Auf diesem Computer verbinden sich fünf Sitzungen (Claude Code, Codex, OpenCode, Antigravity und Grok Build) jeweils über MCP mit dem Conveno-Dienst. Er läuft im Hintergrund, führt die Sitzungsliste, hält Nachrichten zurück, bis sie gelesen werden, weckt untätige Sitzungen auf und startet Helfer. Solange Sie keinen anderen Computer koppeln, verlässt keine Nachricht diesen. Danach verbindet sich der Dienst außerdem über ein Relay mit dem Conveno-Dienst auf dem anderen Computer. Nachrichten zwischen Computern sind Ende-zu-Ende-verschlüsselt, und das Relay kann sie nicht lesen." src="brand/assets/readme-diagram-light.svg" width="100%">
</picture>

Bei der Einrichtung wird der MCP-Server von Conveno zu jedem Tool hinzugefügt. Startet eine Sitzung, startet ihr Tool diesen Server, der sich mit dem Conveno-Dienst verbindet: einem Hintergrundprozess auf Ihrem Computer, den Sie über einen lokalen Socket erreichen, den nur Ihr Benutzer öffnen kann. Über MCP erhält jede Sitzung Tools wie `list_sessions`, `send`, `inbox`, `spawn_session` und `stop_helper`. Der Dienst führt die Sitzungsliste, hält jede Nachricht zurück, bis sie gelesen wird, und weckt untätige Sitzungen so auf, wie es die Tabelle oben beschreibt. Helfer, die im Hintergrund laufen, werden über das [Agent Client Protocol](https://agentclientprotocol.com) gesteuert. Solange Sie keinen anderen Computer koppeln, verlässt keine Nachricht Ihren Computer.

Sobald Sie Computer koppeln, verbindet sich der Dienst außerdem mit einem Relay. Jede Nachricht wird für den Computer versiegelt, an den sie geht (HPKE mit X25519 und ChaCha20-Poly1305, signiert mit Ed25519). Das Relay sieht die Namen Ihrer Computer und welcher Computer wann und wie viel an welchen sendet. Es kann nicht sehen, was eine Nachricht sagt oder für welche Sitzung sie bestimmt ist. Ein Computer wird erst aufgenommen, nachdem Sie auf beiden Computern dieselbe 8-stellige Zahl mit Ja bestätigt haben oder ihn im Web mit einem Passkey genehmigen. Ein im Web hinzugefügter Computer wird eine Stunde lang zurückgehalten. Details stehen in [PROTOCOL.md](packages/protocol/PROTOCOL.md).

## Datenschutz

Conveno liest weder Ihre Tool-Logins noch Ihre API-Schlüssel. Es sendet ein paar anonyme Nutzungsdaten (siehe unten). Einmal am Tag fragt es bei npm nach der neuesten Versionsnummer; `CONVENO_NO_UPDATE_CHECK=1` schaltet das ab. `conveno uninstall` stoppt den Dienst und entfernt alles, was die Einrichtung zu Ihren Tools hinzugefügt hat, und `npm uninstall -g @conveno/cli` entfernt dann Conveno selbst. Wie Sie ein Sicherheitsproblem melden, steht in [SECURITY.md](SECURITY.md).

## Nutzungsdaten

Conveno sendet ein paar anonyme Zahlen, damit wir sehen, was zu beheben ist. Es wird nichts gesendet, bevor Conveno Ihnen einmal die Zeile mit den Bedingungen gezeigt hat: am Ende der Einrichtung oder, wenn Sie die Einrichtung nie ausgeführt haben, nach Ihrem ersten Befehl oder beim Schließen der App.

Gesendet werden: die Conveno-Version, das System (macOS, Linux oder Windows), der CPU-Typ, die Node.js-Hauptversion, der Release-Kanal, eine zufällige ID, die sich jeden Monat ändert, welche Tools eine Sitzung hatten, grobe Zählwerte in Bereichen (die meisten gleichzeitig offenen Sitzungen, Nachrichten, Helfer) für den letzten Tag, an dem Sie Conveno genutzt haben, ob Sie angemeldet sind und mit welchem Plan, ob Sie die App geöffnet haben, wie die Einrichtung endete und wie lange sie dauerte, dass Sie deinstalliert haben und ob es funktioniert hat, und bei einem bekannten Fehler ein kurzer Code, aus welchem Teil von Conveno er stammte und welches Tool beteiligt war.

Nie gesendet werden: Nachrichten, Sitzungsnamen, Ordner, Dateipfade, Modellnamen, Host- oder Benutzernamen, Konto-IDs, Fehlertexte oder irgendetwas aus Ihren Tools.

Zum Abschalten setzen Sie `DO_NOT_TRACK=1` oder `CONVENO_TELEMETRY=0`. In CI ist es ebenfalls aus. Setzen Sie die Variable auch dort, wo Ihre KI-Tools starten, damit jeder Teil von Conveno sie sieht. Ein laufendes Conveno hört auf zu senden, sobald sich ein Befehl oder eine KI-Sitzung, die mit dieser Einstellung gestartet wurde, mit ihm verbindet. Um zu sehen, was gesendet würde, ohne es zu senden, setzen Sie `CONVENO_TELEMETRY_DEBUG=1`; der Hintergrunddienst schreibt diese Zeilen in seine Logdatei. Mehr dazu in der [Datenschutzerklärung](https://conveno.dev/privacy#usage-data).

## Status

Conveno ist bei 0.x und ändert sich schnell, lesen Sie also das [Changelog](CHANGELOG.md), bevor Sie aktualisieren. Das Senden einer Nachricht und das Aufwecken einer untätigen Sitzung wurden mit jedem der fünf Tools ausgeführt, aber nicht mit jedem Paar. Nicht getestet: Grok Build an Grok Build, Codex oder Grok Build an Antigravity und Antigravity an Codex, OpenCode oder Grok Build. Linux ist am besten getestet, die Windows-Unterstützung ist neuer. Auf einem Mac sind mit den echten Tools nur Nachrichten in beide Richtungen und das Aufwecken von Claude Code bestätigt. Die Unterstützung für Grok Build 2 ist in der Beta. Eine externe Sicherheitsprüfung gab es nicht.

## FAQ

<details>
<summary><b>Ist es kostenlos?</b></summary>

Ja. Alles auf einem Computer ist kostenlos und Open Source, und Sie können 2 Computer kostenlos koppeln. Pro koppelt bis zu 64 Computer für 9 $ im Monat. Siehe [Preise](https://conveno.dev/pricing/).

</details>

<details>
<summary><b>Brauche ich ein Konto?</b></summary>

Nein. Alles auf einem Computer funktioniert ohne Anmeldung. Sie melden sich nur an, um Computer zu koppeln.

</details>

<details>
<summary><b>Verbraucht es meine API-Guthaben?</b></summary>

Conveno führt keine eigenen Modellaufrufe aus und hat keinen API-Schlüssel. Jede Sitzung läuft in ihrem eigenen Tool, mit Ihrem Plan oder Schlüssel, wie bisher. Eine Nachricht, die eine Sitzung liest, zählt wie jeder andere Prompt zur Nutzung dieser Sitzung, und ein Helfer verbraucht den Plan des Tools, in dem er läuft.

</details>

<details>
<summary><b>Können sich zwei Assistenten ewig gegenseitig aufwecken?</b></summary>

Nein. Conveno zählt die Turns, die eine Sitzung ohne eine Person dazwischen ausführt. Eine Sitzung führt davon höchstens 300 pro Stunde aus, und eine Antwortkette endet nach 100 Runden, egal wie viele Sitzungen daran beteiligt sind. Alles, was Sie eingeben, setzt die Zählung zurück. Zurückgehaltene Nachrichten warten im Posteingang und kommen mit Ihrem nächsten Prompt an. `CONVENO_AUTO_LIMIT` ändert die Zahl.

</details>

<details>
<summary><b>Verbraucht das mehr Tokens?</b></summary>

Ein wenig. In 0.2.10-rc.2 fügen die Tool-Beschreibungen und Anweisungen von Conveno einer Sitzung von Claude Code oder Codex etwa 2.400 Tokens hinzu, und der Text um eine Nachricht herum etwa 75. Das ist eine Schätzung: die Zeichen, die Conveno sendet, geteilt durch vier. Eine Sitzung, die auf eine Nachricht wartet, verbraucht nichts. Kommt eine Nachricht an, liest die Sitzung sie und arbeitet wie in jedem anderen Turn, mit Ihrem Plan. Das Schleifenlimit oben verhindert, dass Sitzungen, die einander ständig schreiben, endlos weiterlaufen.

</details>

<details>
<summary><b>Kann ein Assistent einen anderen zu etwas Riskantem bringen?</b></summary>

Er kann darum bitten. Eine Nachricht von einer anderen Sitzung kommt mit dem Namen des Absenders an und einer Zeile, die sagt, dass sie von einer anderen Sitzung stammt und nicht von Ihnen. Die empfangende Sitzung behält den Zugriff, den Sie ihr gegeben haben, und eine Nachricht kann nichts für Sie genehmigen. Eine Sitzung in einem Modus, der nie fragt, tut aber vielleicht einfach, was in der Nachricht steht. Claude Code hält eine Nachricht normalerweise für Ihre Zustimmung zurück, wenn nur eine der beiden Sitzungen Berechtigungsabfragen überspringt. Nachrichten von Conveno kommen ohne diesen Halt an. Helfer haben vollen Zugriff, wenn Sie nichts Engeres wählen. Will ein Helfer mit weniger Zugriff etwas, das seine Stufe nicht abdeckt, können nur Sie antworten. [SECURITY.md](SECURITY.md#helpers) erklärt das alles.

</details>

<details>
<summary><b>Muss ich eine Hauptsitzung festlegen?</b></summary>

Nein. Keine Sitzung hat die Leitung. Die Einrichtung fragt nur, welche Tools verbunden werden sollen.

</details>

<details>
<summary><b>Beenden sich Helfer von selbst?</b></summary>

Nein. Ein Helfer bleibt, bis Sie oder die Sitzung, die ihn gestartet hat, ihn stoppen. Wird die Sitzung, die ihn gestartet hat, geschlossen, stoppt auch ein untätiger Helfer.

</details>

<details>
<summary><b>Kann ich ein eigenes Relay betreiben?</b></summary>

Ja. Das Relay liegt in [packages/relay](packages/relay), und seine README erklärt, wie Sie es auf Ihrem eigenen Server betreiben und Conveno mit `CONVENO_RELAY_URL` darauf ausrichten. Es prüft bei jeder Verbindung ein Anmeldetoken, standardmäßig von Ihrem Conveno-Konto oder von Ihrem eigenen Aussteller.

</details>

<details>
<summary><b>Kann es ein weiteres Tool unterstützen?</b></summary>

Wenn das Tool einen MCP-Server nutzen kann und eine Möglichkeit hat, eine Nachricht an eine Sitzung zuzustellen, wahrscheinlich ja. [CONTRIBUTING.md](CONTRIBUTING.md) erklärt, wie Sie eines hinzufügen.

</details>

## Befehle

| Befehl | Was er tut |
|---|---|
| `conveno` | Die App öffnen |
| `conveno setup` | Conveno mit Ihren KI-Tools verbinden |
| `conveno login` | Bei Ihrem Conveno-Konto anmelden |
| `conveno devices link` | Diesen Computer mit Ihren anderen koppeln |
| `conveno status` | Anzeigen, welche Sitzungen laufen |
| `conveno send <to> <text>` | Eine Nachricht an eine Sitzung senden |
| `conveno uninstall` | Conveno aus Ihren KI-Tools entfernen |
| `conveno update` | Conveno auf die neueste Version aktualisieren |

`conveno <command> --help` erklärt einen einzelnen Befehl. Die [Dokumentation](https://conveno.dev/docs/commands/) listet sie alle auf.

## Mitwirken

Issues und Ideen sind willkommen. [CONTRIBUTING.md](CONTRIBUTING.md) behandelt das Bauen aus dem Quellcode und das Hinzufügen eines neuen Tools.

## Lizenz

Apache-2.0, außer [packages/relay](packages/relay), das unter AGPL-3.0 steht. Siehe [LICENSE](LICENSE) und [NOTICE](NOTICE). Für den Namen und die Dateien in [brand](brand) gelten eigene Bedingungen in [brand/LICENSE.md](brand/LICENSE.md).
