<div align="center">

<img src="resources/icon.png" width="112" alt="stellwerk Icon">

# stellwerk

**Das Terminal für Claude Code.**<br>
Vertikale Tabs, die wissen, was in jedem Tab passiert: Session, Branch, Tokens, Limits.<br>
Dazu Projektgruppen, ein Editor und Zeiterfassung, alles in einem Fenster.<br>
<a href="https://stellwerkide.app">stellwerkide.app</a>

<br>

[![Download für macOS](<https://img.shields.io/badge/Download-macOS%20(Apple%20Silicon)-7dff9b?style=for-the-badge&logo=apple&logoColor=0b0e0c&labelColor=0b0e0c>)](https://github.com/rocketbase-io/stellwerkide/releases/latest/download/stellwerk-macos-arm64.dmg)
&nbsp;
[![develop-latest](https://img.shields.io/badge/develop-latest%20build-6cb6ff?style=for-the-badge&logo=githubactions&logoColor=0b0e0c&labelColor=0b0e0c)](https://github.com/rocketbase-io/stellwerkide/releases/download/develop-latest/stellwerk-develop-macos-arm64.dmg)

<sub>
<a href="https://github.com/rocketbase-io/stellwerkide/releases">Alle Versionen</a> ·
<a href="#installation">Installation</a> ·
<a href="#entwicklung">Entwicklung</a>
</sub>

<br><br>

![Electron](https://img.shields.io/badge/Electron-45-47848f?style=flat-square&logo=electron&logoColor=white)
![React](https://img.shields.io/badge/React-19-61dafb?style=flat-square&logo=react&logoColor=white)
![TypeScript](https://img.shields.io/badge/TypeScript-6-3178c6?style=flat-square&logo=typescript&logoColor=white)
![xterm.js](https://img.shields.io/badge/xterm.js-6-0b0e0c?style=flat-square)
![Plattform](https://img.shields.io/badge/macOS-Apple%20Silicon-cdd6c9?style=flat-square&logo=apple&logoColor=white)

<br>

<img src="docs/screenshots/terminal.png" alt="stellwerk: Projektgruppen mit Claude-Sessions, Status, Branch, Tokens und Limits" width="100%">

</div>

<br>

## Was stellwerk kann

<table>
<tr>
<td width="50%" valign="top">

### ✳ Claude im Blick

Jeder Tab zeigt, ob Claude **arbeitet**, **fertig** ist oder **auf dich wartet**, dazu Session-Name,
Branch und Kontextgröße. Die Gruppenköpfe zählen mit, wie viele Sessions gerade arbeiten oder warten.

</td>
<td width="50%" valign="top">

### ▤ Projektgruppen

Tabs lassen sich zu **Gruppen** bündeln, eine pro Projektordner. Gruppen sortierst du per Drag & Drop,
eingeklappt zeigen sie, wie viele Sessions arbeiten oder warten. Freie Terminals ohne Gruppe (`+` oben)
stehen immer ganz oben.

</td>
</tr>
<tr>
<td valign="top">

### ⇄ Sessions stimmen sich ab

Claude-Sessions einer Gruppe wissen voneinander. Ändern zwei Sessions dieselbe offene Datei, meldet
stellwerk den **Konflikt**. Nachrichten zwischen Sessions und getroffene **Absprachen** stehen in der Kopfzeile.

</td>
<td valign="top">

### { } Editor je Projekt

`⌘E` schaltet zwischen Terminal und **Editor** um: Monaco mit Dateibaum und Git-Markierungen, Diff gegen
`HEAD`, Schnellsuche `⌘P`, Projektsuche `⌘⇧F`, Scripts aus `package.json` und ein Terminal-Panel darunter.

</td>
</tr>
<tr>
<td valign="top">

### ◷ Zeiterfassung

Aus den Claude-Sessions entstehen **Arbeitsblöcke** im Wochenkalender, getrennt nach Planung und
Umsetzung, mit Thema (Ticket oder Branch) und Commits. Eigene Einträge zieht man mit der Maus auf.
Ein **Report** zeigt Verlauf, Themen und Arbeitsrhythmus, je Projekt oder über alle.

</td>
<td valign="top">

### 🔔 Benachrichtigungen

Kleine Toasts oben rechts: <img src="https://img.shields.io/badge/-fertig-7dff9b?style=flat-square" height="16" alt="grün">
wenn Claude fertig ist, <img src="https://img.shields.io/badge/-Nachfrage-6cb6ff?style=flat-square" height="16" alt="blau">
wenn es eine Freigabe braucht. Ein Klick springt direkt in die Session.

</td>
</tr>
<tr>
<td valign="top">

### ↻ Sessions überleben Neustarts

Beim Beenden merkt sich stellwerk die Claude-Session jedes Tabs und setzt sie beim nächsten Start mit
`claude --resume` fort. Geschlossene Sessions liegen unten in der Schublade **Wiederaufnehmen**, mit Suche.

</td>
<td valign="top">

### ▮ Limits auf einen Blick

Unten in der Seitenleiste: Konto, Plan, **5h-** und **Wochenlimit** als Balken mit Reset-Zeit, live nach
jeder Claude-Antwort aktualisiert. Grün, gelb, rot, je nach Auslastung.

</td>
</tr>
<tr>
<td valign="top">

### ⤓ Bilder per Drag & Drop

Dateien ins Terminal ziehen fügt ihre Pfade ein, so wie in iTerm. Claude Code hängt Bilder dann
direkt an den Prompt an, Kopieren und Einfügen ist nicht mehr nötig.

</td>
<td valign="top">

### ◆ Nicht nur Claude

Erkennt auch **Codex**, **Gemini CLI**, **Aider** und **opencode**. Ohne KI-Tool ist stellwerk einfach ein
schnelles Terminal mit WebGL, Truecolor und klickbaren Links.

</td>
</tr>
</table>

## Screenshots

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

## Installation

1. **[DMG herunterladen](https://github.com/rocketbase-io/stellwerkide/releases/latest/download/stellwerk-macos-arm64.dmg)**
   und stellwerk in den Programme-Ordner ziehen.
2. stellwerk ist nicht von Apple notarisiert. Beim ersten Start blockiert macOS die App deshalb.
   So erlaubst du sie einmalig:
   - **Systemeinstellungen → Datenschutz & Sicherheit →** bei stellwerk auf **„Trotzdem öffnen“** klicken, oder
   - im Terminal:
     ```sh
     xattr -dr com.apple.quarantine /Applications/stellwerk.app
     ```

> [!TIP]
> Claude Code muss nicht zusätzlich eingerichtet werden. stellwerk liest, was Claude ohnehin lokal speichert.

### Umstieg von pitstop

stellwerk hieß früher pitstop. Beim ersten Start übernimmt stellwerk Gruppen, Tabs, Zeiten und Einstellungen von
pitstop und trägt Statusline und Gruppen-Hook in Claudes `settings.json` neu ein. Dafür pitstop vorher beenden
(⌘Q) und danach löschen, sonst trägt es seine eigenen Einträge wieder ein.

### Download-Kanäle

| Kanal              | Wann gebaut                                    | Download                                                                                                                                                |
| ------------------ | ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Latest**         | per Hand vom Branch `main`                     | [`stellwerk-macos-arm64.dmg`](https://github.com/rocketbase-io/stellwerkide/releases/latest/download/stellwerk-macos-arm64.dmg)                         |
| **develop-latest** | per Hand, meist vom Branch `develop`           | [`stellwerk-develop-macos-arm64.dmg`](https://github.com/rocketbase-io/stellwerkide/releases/download/develop-latest/stellwerk-develop-macos-arm64.dmg) |
| **Versionen**      | jeder Latest-Build bleibt als Version erhalten | [Releases](https://github.com/rocketbase-io/stellwerkide/releases), z. B. `stellwerk-0.1.0-macos-arm64.dmg`                                             |

## Tastenkürzel

| macOS                      | Aktion                                          |
| -------------------------- | ----------------------------------------------- |
| `⌘T` / `⌘W`                | neuer Tab / Tab schließen                       |
| `⌘⇧T`                      | neue Gruppe (Projektordner wählen)              |
| `⌘1` … `⌘9`                | zu Tab springen (`⌘9` = letzter)                |
| `⌘⇧[` / `⌘⇧]` · `Ctrl+Tab` | vorheriger / nächster Tab                       |
| `⌘⇧R` · Doppelklick        | Tab umbenennen                                  |
| `⌘E`                       | Terminal / Editor umschalten                    |
| `⌘P` / `⌘⇧F`               | Datei öffnen / im Projekt suchen                |
| `⌘S` / `⌘J`                | speichern / Terminal-Panel im Editor            |
| `⌘C` / `⌘V` / `⌘A` / `⌘K`  | kopieren / einsetzen / alles markieren / leeren |
| `⌘+` / `⌘-` / `⌘0`         | Schrift größer / kleiner / normal               |
| `⇧↩`                       | Zeilenumbruch in Claude                         |

<sub>Windows/Linux: `Ctrl+Shift+T/W/C/V/A/K/E/P/S/J`, `Ctrl+Shift+G` (neue Gruppe), `Alt+1…9`, `Ctrl+PageUp/PageDown`, `F2`.</sub>

## Woher die Daten kommen

stellwerk **liest** Claudes lokale Dateien, schreibt aber nie hinein (Ausnahme: zwei Einträge in `settings.json`, siehe unten). Die Dateien sind nicht dokumentiert und
können sich mit Claude-Updates ändern. Deshalb steckt alles Lesen an einer Stelle (`src/main/claude/`)
und verträgt fehlende Felder.

| Was                                   | Quelle                                                      |
| ------------------------------------- | ----------------------------------------------------------- |
| Konto, Plan, Limits                   | `~/.claude.json` (`oauthAccount`, `cachedUsageUtilization`) |
| Limits live                           | eigene Statusline (`rate_limits`, siehe unten)              |
| Session eines Prozesses, Status, Name | `~/.claude/sessions/<pid>.json`                             |
| Tokens, Titel, Nachrichten, Edits     | `~/.claude/projects/*/<sessionId>.jsonl`                    |
| Zeitblöcke                            | dieselben Transcripts, nur von Sessions in stellwerk-Tabs   |

> [!NOTE]
> Claudes Cache in `~/.claude.json` wird nur gelegentlich aufgefrischt. Deshalb trägt stellwerk beim Start
> ein kleines Skript als `statusLine` in `~/.claude/settings.json` ein. Claude ruft es nach jeder Antwort
> mit den aktuellen Limits auf, so sind die Balken nach jeder Antwort aktuell. Eine vorhandene Statusline
> bleibt erhalten und wird weiter aufgerufen. Abschalten (stellt den alten Eintrag wieder her):
> Menü **Shell → Limits live mitlesen**. „Stand vor x min“ unter den Balken zeigt, wie aktuell die Werte sind.

> [!NOTE]
> **Sessions einer Gruppe stimmen sich ab.** stellwerk trägt außerdem einen Hook (`SessionStart`, `UserPromptSubmit`)
> in `~/.claude/settings.json` ein. Er gibt jeder Claude-Session in einer Tab-Gruppe mit, welche anderen Sessions
> dort arbeiten (Name, Thema, Ordner, Branch). Abstimmen sollen sie sich nur bei echtem Konflikt: stellwerk erkennt,
> wenn zwei Sessions dieselbe noch nicht committete Datei geändert haben, und nennt dann Datei und Session. Nachrichten, die
> die Sessions einander schicken, zeigt die Kopfzeile über dem Terminal; Nachrichten mit „Absprache:“ am Anfang
> erscheinen dort unter „Absprachen“. Abschalten: Menü **Shell → Sessions einer Gruppe abstimmen**.

> [!NOTE]
> **Zeiterfassung.** Titel und Beschreibung der Arbeitsblöcke lässt stellwerk von Claude schreiben
> (`claude -p --model haiku`, ohne Tools und ohne gespeicherte Session). Abschalten: Menü
> **Shell → Zeitblöcke von Claude zusammenfassen**, dann bleiben die automatischen Texte aus Prompts und Commits.
> Eigene Einträge und Änderungen liegen in den App-Daten von stellwerk (`time/time.json`).

## Entwicklung

```sh
pnpm install      # baut node-pty für Electron
pnpm dev          # App mit Hot Reload, eigene App-Daten
pnpm dev:sync     # wie dev, übernimmt vorher Gruppen, Tabs und Zeiten aus der installierten App
pnpm test         # Vitest (Parser, git, Store, Zeitblöcke, Editor)
pnpm typecheck && pnpm lint
pnpm install:app  # baut und ersetzt /Applications/stellwerk.app
pnpm build        # → dist/mac-arm64/stellwerk.app
pnpm build:dmg    # → dist/stellwerk-<version>-arm64.dmg
```

### Installierte App und Dev-Modus nebeneinander

`pnpm install:app` prüft (typecheck, test), baut und legt die App nach `/Applications`. Offene Änderungen an
versionierten Dateien brechen den Lauf ab, `--dirty` baut trotzdem. Die Version unter „Über stellwerk“ nennt den
Commit, zum Beispiel `0.1.0-local.g26bfff3`. Läuft stellwerk schon, bleibt es offen. Nach `⌘Q` wird es ersetzt und
startet neu; Fehler dabei stehen in `~/Library/Logs/stellwerk-install.log`.

Der Dev-Modus speichert in `~/Library/Application Support/stellwerk-dev` und trägt oben in der Seitenleiste ein „DEV“.
`pnpm dev:sync` ersetzt diesen Stand durch den der installierten App. Offene Claude-Sessions bleiben dort, in den
Dev-Tabs startet eine normale Shell im selben Ordner. Das Zusammenfassen der Zeitblöcke ist danach im Dev-Modus aus.

Die Projektdateien sind in beiden dieselben: Speichern im Editor und Git-Aktionen wirken auch aus dem Dev-Modus auf
das echte Projekt. Statusline und Hook in `~/.claude/settings.json` ändert nur die installierte App, der Dev-Modus
nutzt sie mit.

**Stack:** Electron 45 · React 19 · TypeScript · electron-vite · xterm.js 6 · node-pty · Monaco

<details>
<summary><b>Releases &amp; CI</b></summary>

<br>

Der Workflow [`.github/workflows/release.yml`](.github/workflows/release.yml) prüft (typecheck, lint, test),
baut die DMG auf einem macOS-Runner und veröffentlicht sie als GitHub-Release.

Gebaut wird nur per Hand: _Actions → Release → Run workflow_, Branch und Kanal wählen. Vorausgewählt ist
der Runner `macos-15-intel`. Er baut trotzdem eine reine Apple-Silicon-DMG (arm64, inklusive node-pty),
GitHub bietet ihn noch bis Herbst 2027 an. `macos-15` und `macos-latest` (Apple Silicon) stehen zur Auswahl.

- **`develop-latest`** (meist vom Branch `develop`) → Vorabversion `develop-latest`, wird bei jedem Lauf ersetzt.
- **`latest`** (nur vom Branch `main`) → neue Version `vX.Y.Z`, als **Latest** markiert. Optional eine
  Versionsnummer eingeben (z. B. `1.0.0`). Ohne Eingabe zählt die Patch-Nummer automatisch hoch. Steht in
  `package.json` eine höhere Version, wird diese genommen.

Jeder Lauf hängt die DMG zusätzlich als Build-Artefakt an (30 Tage).

</details>

<details>
<summary><b>Dev-Hooks für automatisierte Tests</b></summary>

<br>

Mit `STELLWERK_DEV_DIR=<ordner>` gestartet, reagiert die App auf Signale:

- `SIGUSR2` speichert Screenshots aller Fenster.
- `SIGUSR1` liest `<ordner>/input.txt` und schreibt den Inhalt in den aktiven Tab.
  `js:…` führt JavaScript im Renderer aus, `cmd:notify` zeigt Test-Benachrichtigungen, `quit:` beendet.

`STELLWERK_USER_DATA=<ordner>` startet mit eigenen App-Daten (Tabs, Gruppen, Einstellungen), zusammen mit
`CLAUDE_CONFIG_DIR=<ordner>` bleibt auch Claudes `settings.json` unangetastet.

Siehe `src/main/devHooks.ts`.

</details>

<details>
<summary><b>Plattformen</b></summary>

<br>

Entwickelt und getestet auf macOS (Apple Silicon). Linux und Windows sind vorbereitet
(`pnpm build:linux`, `pnpm build:win`), aber ungetestet. Unter Windows fehlt die Erkennung von
Ordner und Tool, weil sie `ps` und `lsof` nutzt.

</details>

<br>

<div align="center">
<sub>Gebaut mit Claude Code, für Claude Code.</sub>
</div>
