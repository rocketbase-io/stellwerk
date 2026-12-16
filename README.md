<div align="center">

<img src="resources/icon.png" width="120" alt="stellwerk Icon">

# stellwerk

### Das Terminal für Claude Code.

Viele Claude-Sessions, mehrere Projekte, ein Fenster.<br>
stellwerk zeigt dir in vertikalen Tabs, **welche Session arbeitet, welche fertig ist und welche auf dich wartet**,<br>
und bringt Editor, Git, Zeiterfassung und Limits gleich mit.

<br>

<a href="https://stellwerkide.app"><b>stellwerkide.app</b></a> &nbsp;·&nbsp;
<a href="#-was-stellwerk-kann">Funktionen</a> &nbsp;·&nbsp;
<a href="#-dein-look-sechs-stile">Stile</a> &nbsp;·&nbsp;
<a href="#-loslegen">Loslegen</a> &nbsp;·&nbsp;
<a href="#-entwicklung">Entwicklung</a>

<br><br>

![Electron](https://img.shields.io/badge/Electron-45-47848f?style=flat-square&logo=electron&logoColor=white)
![React](https://img.shields.io/badge/React-19-61dafb?style=flat-square&logo=react&logoColor=white)
![TypeScript](https://img.shields.io/badge/TypeScript-6-3178c6?style=flat-square&logo=typescript&logoColor=white)
![xterm.js](https://img.shields.io/badge/xterm.js-6-0b0e0c?style=flat-square)
![Monaco](https://img.shields.io/badge/Monaco-Editor-1e1e1e?style=flat-square&logo=visualstudiocode&logoColor=white)
![Plattform](https://img.shields.io/badge/macOS-Apple%20Silicon-cdd6c9?style=flat-square&logo=apple&logoColor=white)

<br>

<img src="docs/screenshots/terminal.png" alt="stellwerk: Projektgruppen mit Claude-Sessions, Status, Branch, Tokens und Limits" width="100%">

<sub>Projektgruppen mit laufenden Claude-Sessions: Status, Branch, Kontextgröße und Limits auf einen Blick.</sub>

</div>

<br>

## ✦ Warum stellwerk?

Wer mit Claude Code ernsthaft arbeitet, hat schnell **fünf Sessions in drei Projekten** offen. In einem normalen
Terminal heißt das: durch Tabs klicken, raten, wer gerade fertig ist, und hoffen, dass zwei Sessions nicht dieselbe
Datei umschreiben.

Ein Stellwerk behält alle Züge im Blick und stellt die Weichen. stellwerk macht das für deine Sessions:

<table>
<tr>
<td width="33%" valign="top" align="center">
<h3>👀</h3>
<b>Sehen</b><br>
<sub>Jeder Tab zeigt live, ob Claude arbeitet, fertig ist oder fragt, mit Session, Branch und Tokens.</sub>
</td>
<td width="33%" valign="top" align="center">
<h3>🔀</h3>
<b>Ordnen</b><br>
<sub>Tabs bündeln sich zu Projekten. Sessions eines Projekts wissen voneinander und melden Konflikte.</sub>
</td>
<td width="33%" valign="top" align="center">
<h3>⚡</h3>
<b>Weitermachen</b><br>
<sub>Editor, Git, Zeiten und Limits stecken im selben Fenster. Nach einem Neustart laufen alle Sessions weiter.</sub>
</td>
</tr>
</table>

> [!TIP]
> Claude Code muss nicht extra eingerichtet werden. stellwerk liest, was Claude ohnehin lokal speichert.

<br>

## ✳ Was stellwerk kann

<table>
<tr>
<td width="50%" valign="top">

### ✳ Claude im Blick

Jeder Tab zeigt, ob Claude **arbeitet**, **fertig** ist oder **auf dich wartet**, dazu Session-Name, Branch und
Kontextgröße. Die Gruppenköpfe zählen mit, wie viele Sessions gerade arbeiten oder warten.

</td>
<td width="50%" valign="top">

### ▤ Projektgruppen

Tabs lassen sich zu **Gruppen** bündeln, eine pro Projektordner, auf Wunsch mit eigenen **Untergruppen**. Gruppen
sortierst du per Drag & Drop. Eingeklappt zeigen sie, wie viele Sessions arbeiten oder warten.

</td>
</tr>
<tr>
<td valign="top">

### ⇄ Sessions stimmen sich ab

Claude-Sessions einer Gruppe wissen voneinander. Ändern zwei Sessions dieselbe offene Datei, meldet stellwerk den
**Konflikt**. Nachrichten zwischen Sessions und getroffene **Absprachen** stehen in der Kopfzeile.

</td>
<td valign="top">

### { } Editor je Projekt

`⌘E` schaltet zwischen Terminal und **Editor** um: Monaco mit Dateibaum (anlegen, umbenennen, verschieben),
Git-Änderungen am Rand, Diff gegen `HEAD`, Schnellsuche `⌘P`, Befehlspalette `⌘⇧P`, Suchen und Ersetzen im Projekt,
Probleme, Statuszeile, Prettier und `.editorconfig`, Scripts aus `package.json` und ein Terminal-Panel darunter.
Ändert Claude eine offene Datei, wird sie still nachgeladen; mit eigenen ungespeicherten Änderungen überschreibt
Speichern nichts, sondern bietet Vergleichen an. Datei:Zeile im Terminal öffnet per `⌘`-Klick den Editor, `⌥⌘K`
schickt die Auswahl als `@pfad#L…` an eine Claude-Session, „Folgen“ springt mit, wenn Claude schreibt.

</td>
</tr>
<tr>
<td valign="top">

### ⎇ Git-Sicht

`⌘⇧G` zeigt Änderungen, Commits, Branches und Worktrees eines Projekts. Stagen, committen, pushen, pullen und
mergen gehen per Klick. Riskantes wie Verwerfen fragt vorher nach, `--force` und `reset --hard` gibt es nicht.

</td>
<td valign="top">

### ◷ Zeiterfassung

Aus den Claude-Sessions entstehen **Arbeitsblöcke** im Wochenkalender, getrennt nach Planung und Umsetzung, mit
Thema und Commits. Eigene Einträge ziehst du mit der Maus auf. Ein **Report** zeigt Verlauf, Themen und Rhythmus.

</td>
</tr>
<tr>
<td valign="top">

### 🔔 Benachrichtigungen

Kleine Toasts oben rechts:
<img src="https://img.shields.io/badge/-fertig-7dff9b?style=flat-square" height="16" alt="grün"> wenn Claude fertig
ist, <img src="https://img.shields.io/badge/-Nachfrage-6cb6ff?style=flat-square" height="16" alt="blau"> wenn es eine
Freigabe braucht. Ein Klick springt direkt in die Session.

</td>
<td valign="top">

### ▮ Limits live

Unten in der Seitenleiste: Konto, Plan, **5h-** und **Wochenlimit** als Balken mit Reset-Zeit, nach jeder
Claude-Antwort aktualisiert. Grün, gelb oder rot, je nach Auslastung.

</td>
</tr>
<tr>
<td valign="top">

### ↻ Sessions überleben Neustarts

Beim Beenden merkt sich stellwerk die Claude-Session jedes Tabs und setzt sie beim nächsten Start mit
`claude --resume` fort. Geschlossene Sessions liegen in der Schublade **Wiederaufnehmen**, mit Suche.

</td>
<td valign="top">

### ◆ Nicht nur Claude

Erkennt auch **Codex**, **Gemini CLI**, **Aider** und **opencode**. Ohne KI-Tool ist stellwerk einfach ein schnelles
Terminal mit WebGL, Truecolor, klickbaren Links und Drag & Drop für Dateien und Bilder.

</td>
</tr>
</table>

<br>

## 🎨 Dein Look: sechs Stile

stellwerk passt sich an, wie du arbeiten willst. Unter **Darstellung › Stil** gibt es zwei Familien mit je drei
Stilen. Terminal, Editor, Toasts und Diagramme ziehen jeweils mit. Neu installiert startet stellwerk als **Web-App**
in der Hausfarbe **Stellwerk-Cyan**.

#### Terminal: Monospace überall, das Terminal steht im Mittelpunkt

<table>
<tr>
<td width="33%" valign="top">
<img src="docs/screenshots/stile/retro.png" alt="Stil Retro">
<p align="center"><b>Retro</b><br><sub>Grüner Phosphor-Look mit leuchtenden Status-Punkten.</sub></p>
</td>
<td width="33%" valign="top">
<img src="docs/screenshots/stile/modern.png" alt="Stil Modern">
<p align="center"><b>Modern</b><br><sub>Ruhig und neutral, Reiter mit Unterstrich, Block-Cursor, viel Luft.</sub></p>
</td>
<td width="33%" valign="top">
<img src="docs/screenshots/stile/bloecke.png" alt="Stil Blöcke">
<p align="center"><b>Blöcke</b><br><sub>Inhalt als Karte mit runden Ecken, der aktive Tab als eigene Karte.</sub></p>
</td>
</tr>
</table>

#### Anwendung: Systemschrift und Oberflächen wie in einer IDE oder Web-App

<table>
<tr>
<td width="33%" valign="top">
<img src="docs/screenshots/stile/ide.png" alt="Stil IDE">
<p align="center"><b>IDE</b><br><sub>Reiterleiste, kompakte Seitenleiste und eine Statusleiste mit Projekt, Branch und Claude-Status.</sub></p>
</td>
<td width="33%" valign="top">
<img src="docs/screenshots/stile/web-app.png" alt="Stil Web-App">
<p align="center"><b>Web-App</b> · Standard<br><sub>Weiche Karte mit Schatten, runde Knöpfe, viel Weißraum.</sub></p>
</td>
<td width="33%" valign="top">
<img src="docs/screenshots/stile/macos.png" alt="Stil macOS">
<p align="center"><b>macOS</b><br><sub>Werkzeugleiste mit Segmentsteuerung und Quellliste wie im Finder.</sub></p>
</td>
</tr>
</table>

#### Hell, dunkel und deine Farbe

<table>
<tr>
<td width="50%" valign="top">
<img src="docs/screenshots/stile/bloecke-hell.png" alt="Stil Blöcke im hellen Modus">
</td>
<td width="50%" valign="top">
<img src="docs/screenshots/stile/web-app-hell.png" alt="Stil Web-App im hellen Modus">
</td>
</tr>
</table>

- **Erscheinungsbild:** hell, dunkel oder wie das System (**Darstellung › Erscheinungsbild**). Jeder Stil hat
  eigene, auf Kontrast geprüfte Farben für beide Modi.
- **Akzentfarbe** für Auswahl, Knöpfe und Fokus:
  <img src="https://img.shields.io/badge/-Stellwerk-22c3d6?style=flat-square" height="16" alt="Stellwerk-Cyan">
  <img src="https://img.shields.io/badge/-Gr%C3%BCn-4cd964?style=flat-square" height="16" alt="Grün">
  <img src="https://img.shields.io/badge/-Violett-bf5af2?style=flat-square" height="16" alt="Violett">
  <img src="https://img.shields.io/badge/-Pink-ff5ac8?style=flat-square" height="16" alt="Pink">
  <img src="https://img.shields.io/badge/-Graphit-98989d?style=flat-square" height="16" alt="Graphit">
  oder die **Systemfarbe** von macOS. stellwerk hebt sie bei Bedarf auf genug Kontrast an. Farben, die man mit
  einem Tab-Status verwechseln könnte (Blau = wartet, Gelb = ausstehend, Rot = Limit), gibt es nicht.
- **Schriftgröße** mit `⌘+` / `⌘-` / `⌘0`, gilt für Terminal und Editor.

<br>

## 📸 Mehr Screenshots

<table>
<tr>
<td width="50%" valign="top">
<img src="docs/screenshots/gruppe.png" alt="Absprachen zwischen Sessions und die Schublade Wiederaufnehmen">
<p align="center"><sub><b>Absprachen</b> zwischen Sessions einer Gruppe, unten die Schublade <b>Wiederaufnehmen</b></sub></p>
</td>
<td width="50%" valign="top">
<img src="docs/screenshots/editor.png" alt="Editor-Sicht mit Dateibaum und Monaco">
<p align="center"><sub><b>Editor</b> je Projekt, Dateibaum mit Git-Markierungen</sub></p>
</td>
</tr>
<tr>
<td valign="top">
<img src="docs/screenshots/zeiterfassung.png" alt="Zeiterfassung über alle Projekte im Wochenkalender">
<p align="center"><sub><b>Zeiterfassung</b> über alle Projekte</sub></p>
</td>
<td valign="top">
<img src="docs/screenshots/report.png" alt="Report mit Verlauf, Themen und Rhythmus">
<p align="center"><sub><b>Report</b>: Verlauf, Themen, Rhythmus</sub></p>
</td>
</tr>
<tr>
<td valign="top">
<img src="docs/screenshots/projekt-zeiten.png" alt="Projekt-Sicht mit Zeiten einer Gruppe">
<p align="center"><sub><b>Projekt-Sicht</b>: Zeiten, Report und Einstellungen einer Gruppe</sub></p>
</td>
<td valign="top">
<br><br><br>
<p align="center"><img src="docs/screenshots/toasts.png" alt="Benachrichtigungen: Nachfrage und fertig" width="80%"></p>
<p align="center"><sub><b>Benachrichtigungen</b>, wenn Claude fertig ist oder fragt</sub></p>
</td>
</tr>
</table>

<sub>Alle Screenshots zeigen Demo-Projekte und ein Demo-Konto.</sub>

<br>

## 🚀 Loslegen

stellwerk baust du aus dem Quellcode, das dauert ein paar Minuten. Du brauchst **macOS auf Apple Silicon**,
**Node.js 22+**, **pnpm** und **Claude Code**.

```sh
git clone https://github.com/rocketbase-io/stellwerk.git
cd stellwerk
pnpm install       # baut auch node-pty für Electron
pnpm install:app   # prüft, baut und legt stellwerk.app nach /Applications
```

Danach startet stellwerk wie jede andere App. Neue Versionen holst du mit `git pull` und noch einmal
`pnpm install:app`. Läuft stellwerk dabei schon, wird es nach `⌘Q` ersetzt und startet neu.

<details>
<summary><b>Umstieg von pitstop</b></summary>

<br>

stellwerk hieß früher pitstop. Beim ersten Start übernimmt stellwerk Gruppen, Tabs, Zeiten und Einstellungen von
pitstop und trägt Statusline und Gruppen-Hook in Claudes `settings.json` neu ein. Dafür pitstop vorher beenden (⌘Q)
und danach löschen, sonst trägt es seine eigenen Einträge wieder ein.

</details>

<br>

## ⌨️ Tastenkürzel

| macOS                      | Aktion                                          |
| -------------------------- | ----------------------------------------------- |
| `⌘T` / `⌘W`                | neuer Tab / Tab schließen                       |
| `⌘⇧T`                      | neue Gruppe (Projektordner wählen)              |
| `⌘1` … `⌘9`                | zu Tab springen (`⌘9` = letzter)                |
| `⌘⇧[` / `⌘⇧]` · `Ctrl+Tab` | vorheriger / nächster Tab (im Editor: Datei)    |
| `⌘⇧R` · Doppelklick        | Tab umbenennen                                  |
| `⌘E`                       | Terminal / Editor umschalten                    |
| `⌘⇧G`                      | Git-Sicht                                       |
| `⌘⇧E` / `⌘⇧U`              | Projekt-Sicht / Zeiterfassung aller Projekte    |
| `⌘P` / `⌘⇧F`               | Datei öffnen / im Projekt suchen                |
| `⌘S` / `⌥⌘S` / `⌘J`        | speichern / alle speichern / Terminal-Panel     |
| `⌘⇧P` / `⌘⇧O` / `⌃G`       | Befehlspalette / Symbol / Zeile im Editor       |
| `⌃-` / `⌃⇧-`               | im Editor zurück / vorwärts                     |
| `⇧⌥F` / `⌥⌘K` / `⌘,`       | formatieren / an Claude senden / Einstellungen  |
| `⌘C` / `⌘V` / `⌘A` / `⌘K`  | kopieren / einsetzen / alles markieren / leeren |
| `⌘+` / `⌘-` / `⌘0`         | Schrift größer / kleiner / normal               |
| `⇧↩`                       | Zeilenumbruch in Claude                         |

<sub>Windows/Linux: `Ctrl+Shift+T/W/C/V/A/K/E/P/S/J`, `Ctrl+Shift+G` (neue Gruppe), `Ctrl+Alt+G/E/U`, `Alt+1…9`,
`Ctrl+PageUp/PageDown`, `F2`.</sub>

<br>

## 🔍 Woher die Daten kommen

stellwerk **liest** Claudes lokale Dateien, schreibt aber nie hinein (Ausnahme: zwei Einträge in `settings.json`,
siehe unten). Die Dateien sind nicht dokumentiert und können sich mit Claude-Updates ändern. Deshalb steckt alles
Lesen an einer Stelle (`src/main/claude/`) und verträgt fehlende Felder. Nichts davon verlässt deinen Rechner.

| Was                                   | Quelle                                                      |
| ------------------------------------- | ----------------------------------------------------------- |
| Konto, Plan, Limits                   | `~/.claude.json` (`oauthAccount`, `cachedUsageUtilization`) |
| Limits live                           | eigene Statusline (`rate_limits`, siehe unten)              |
| Session eines Prozesses, Status, Name | `~/.claude/sessions/<pid>.json`                             |
| Tokens, Titel, Nachrichten, Edits     | `~/.claude/projects/*/<sessionId>.jsonl`                    |
| Zeitblöcke                            | dieselben Transcripts, nur von Sessions in stellwerk-Tabs   |

<details>
<summary><b>Limits live: eigene Statusline</b></summary>

<br>

Claudes Cache in `~/.claude.json` wird nur gelegentlich aufgefrischt. Deshalb trägt stellwerk beim Start ein kleines
Skript als `statusLine` in `~/.claude/settings.json` ein. Claude ruft es nach jeder Antwort mit den aktuellen Limits
auf, so sind die Balken immer aktuell. Eine vorhandene Statusline bleibt erhalten und wird weiter aufgerufen.
„Stand vor x min“ unter den Balken zeigt, wie frisch die Werte sind.

Abschalten (stellt den alten Eintrag wieder her): Menü **Shell › Limits live mitlesen**.

</details>

<details>
<summary><b>Sessions einer Gruppe stimmen sich ab: Hook</b></summary>

<br>

stellwerk trägt außerdem einen Hook (`SessionStart`, `UserPromptSubmit`) in `~/.claude/settings.json` ein. Er gibt
jeder Claude-Session in einer Gruppe mit, welche anderen Sessions dort arbeiten (Name, Thema, Ordner, Branch).
Abstimmen sollen sie sich nur bei echtem Konflikt: stellwerk erkennt, wenn zwei Sessions dieselbe noch nicht
committete Datei geändert haben, und nennt dann Datei und Session. Nachrichten, die sich die Sessions schicken,
zeigt die Kopfzeile über dem Terminal; Nachrichten mit „Absprache:“ am Anfang erscheinen dort unter „Absprachen“.

Abschalten: Menü **Shell › Sessions einer Gruppe abstimmen**.

</details>

<details>
<summary><b>Zeiterfassung: Texte von Claude</b></summary>

<br>

Titel und Beschreibung der Arbeitsblöcke lässt stellwerk von Claude schreiben (`claude -p --model haiku`, ohne
Tools und ohne gespeicherte Session). Eigene Einträge und Änderungen liegen in den App-Daten von stellwerk
(`time/time.json`).

Abschalten: Menü **Shell › Zeitblöcke von Claude zusammenfassen**. Dann bleiben die automatischen Texte aus
Prompts und Commits.

</details>

<br>

## 🛠 Entwicklung

```sh
pnpm install      # baut node-pty für Electron
pnpm dev          # App mit Hot Reload, eigene App-Daten
pnpm dev:sync     # wie dev, übernimmt vorher Gruppen, Tabs und Zeiten aus der installierten App
pnpm test         # Vitest (Parser, git, Store, Zeitblöcke, Editor, Farben)
pnpm typecheck && pnpm lint
pnpm install:app  # prüft, baut und ersetzt /Applications/stellwerk.app
pnpm build        # → dist/mac-arm64/stellwerk.app
```

**Stack:** Electron 45 · React 19 · TypeScript · electron-vite · xterm.js 6 · node-pty · Monaco

<details>
<summary><b>Installierte App und Dev-Modus nebeneinander</b></summary>

<br>

`pnpm install:app` prüft (typecheck, test), baut und legt die App nach `/Applications`. Offene Änderungen an
versionierten Dateien brechen den Lauf ab, `--dirty` baut trotzdem. Die Version unter „Über stellwerk“ nennt den
Commit, zum Beispiel `0.1.0-local.g26bfff3`. Läuft stellwerk schon, bleibt es offen. Nach `⌘Q` wird es ersetzt und
startet neu; Fehler dabei stehen in `~/Library/Logs/stellwerk-install.log`.

Der Dev-Modus speichert in `~/Library/Application Support/stellwerk-dev` und trägt oben in der Seitenleiste ein
„DEV“. `pnpm dev:sync` ersetzt diesen Stand durch den der installierten App. Offene Claude-Sessions bleiben dort, in
den Dev-Tabs startet eine normale Shell im selben Ordner. Das Zusammenfassen der Zeitblöcke ist danach im Dev-Modus
aus.

Die Projektdateien sind in beiden dieselben: Speichern im Editor und Git-Aktionen wirken auch aus dem Dev-Modus auf
das echte Projekt. Statusline und Hook in `~/.claude/settings.json` ändert nur die installierte App, der Dev-Modus
nutzt sie mit.

</details>

<details>
<summary><b>Stile anpassen</b></summary>

<br>

Die Stile stehen in `LOOK_STYLES` (`src/shared/types.ts`): Familie, Name und die Hintergründe für Fenster und
Terminal. Das Aussehen steckt in `src/renderer/src/theme.css`: `data-look` trägt die Familie (`terminal`/`app`),
`data-variant` den einzelnen Stil. Farben gibt es nur als Variablen. Status-Farben müssen ihren Farbton behalten,
das prüft `test/accent.test.ts`.

</details>

<details>
<summary><b>Releases &amp; CI</b></summary>

<br>

Der Workflow [`.github/workflows/release.yml`](.github/workflows/release.yml) prüft (typecheck, lint, test), baut
die DMG auf einem macOS-Runner und veröffentlicht sie als GitHub-Release. Gebaut wird nur per Hand:
_Actions › Release › Run workflow_, Branch und Kanal wählen.

- **`develop-latest`** (meist vom Branch `develop`) → Vorabversion `develop-latest`, wird bei jedem Lauf ersetzt.
- **`latest`** (nur vom Branch `main`) → neue Version `vX.Y.Z`. Ohne Eingabe zählt die Patch-Nummer hoch.

</details>

<details>
<summary><b>Dev-Hooks für automatisierte Tests</b></summary>

<br>

Mit `STELLWERK_DEV_DIR=<ordner>` gestartet, reagiert die App auf Signale:

- `SIGUSR2` speichert Screenshots aller Fenster.
- `SIGUSR1` liest `<ordner>/input.txt` und schreibt den Inhalt in den aktiven Tab.
  `js:…` führt JavaScript im Renderer aus, `cmd:notify` zeigt Test-Benachrichtigungen, `quit:` beendet.

`STELLWERK_USER_DATA=<ordner>` startet mit eigenen App-Daten (Tabs, Gruppen, Einstellungen), zusammen mit
`CLAUDE_CONFIG_DIR=<ordner>` bleibt auch Claudes `settings.json` unangetastet. Für Screenshots in doppelter
Auflösung: `pnpm exec electron-vite dev -- --force-device-scale-factor=2`.

Siehe `src/main/devHooks.ts`.

</details>

<details>
<summary><b>Plattformen</b></summary>

<br>

Entwickelt und getestet auf macOS (Apple Silicon). Linux und Windows sind vorbereitet (`pnpm build:linux`,
`pnpm build:win`), aber ungetestet. Unter Windows fehlt die Erkennung von Ordner und Tool, weil sie `ps` und `lsof`
nutzt.

</details>

<br>

<div align="center">

<img src="resources/icon.png" width="40" alt="">

<sub><b>stellwerk</b> · gebaut mit Claude Code, für Claude Code.</sub>

</div>
