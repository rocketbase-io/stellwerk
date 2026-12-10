<div align="center">

<img src="resources/icon.png" width="112" alt="pitstop Icon">

# pitstop

**Das Terminal für Claude Code.**<br>
Vertikale Tabs, die wissen, was in jedem Tab passiert: Session, Branch, Tokens, Limits.

<br>

[![Download für macOS](<https://img.shields.io/badge/Download-macOS%20(Apple%20Silicon)-7dff9b?style=for-the-badge&logo=apple&logoColor=0b0e0c&labelColor=0b0e0c>)](https://github.com/phiaal/pitstop/releases/latest/download/pitstop-macos-arm64.dmg)
&nbsp;
[![develop-latest](https://img.shields.io/badge/develop-latest%20build-6cb6ff?style=for-the-badge&logo=githubactions&logoColor=0b0e0c&labelColor=0b0e0c)](https://github.com/phiaal/pitstop/releases/download/develop-latest/pitstop-develop-macos-arm64.dmg)

<sub>
<a href="https://github.com/phiaal/pitstop/releases">Alle Versionen</a> ·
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

<img src="docs/hero.svg" alt="pitstop: vertikale Tabs mit Claude-Sessions, Limits und Benachrichtigungen" width="100%">

</div>

<br>

## Was pitstop kann

<table>
<tr>
<td width="50%" valign="top">

### ✳ Claude im Blick

Jeder Tab zeigt, ob Claude **arbeitet**, **fertig** ist oder **auf dich wartet**, dazu Session-Name,
Kontextgröße (`ctx`) und erzeugte Tokens (`out`).

</td>
<td width="50%" valign="top">

### ⎇ Git pro Tab

Ordner, **Branch** und **Worktree-Name** stehen direkt am Tab und aktualisieren sich, sobald du
`cd` oder `git switch` tippst.

</td>
</tr>
<tr>
<td valign="top">

### ↻ Sessions überleben Neustarts

Beim Beenden merkt sich pitstop die Claude-Session jedes Tabs und setzt sie beim nächsten Start mit
`claude --resume` fort, inklusive eigenem Namen. Geschlossene Sessions landen unter **Wiederaufnehmen**.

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

### ▮ Limits auf einen Blick

Unten in der Sidebar: angemeldetes Konto, Plan, **5h-** und **Wochenlimit** als Balken mit Reset-Zeit.
Grün, gelb, rot, je nach Auslastung.

</td>
<td valign="top">

### ◆ Nicht nur Claude

Erkennt auch **Codex**, **Gemini CLI**, **Aider** und **opencode**. Ohne KI-Tool ist pitstop einfach ein
schnelles Terminal mit WebGL, Truecolor und klickbaren Links.

</td>
</tr>
</table>

## Installation

1. **[DMG herunterladen](https://github.com/phiaal/pitstop/releases/latest/download/pitstop-macos-arm64.dmg)**
   und pitstop in den Programme-Ordner ziehen.
2. pitstop ist nicht von Apple notarisiert. Beim ersten Start blockiert macOS die App deshalb.
   So erlaubst du sie einmalig:
   - **Systemeinstellungen → Datenschutz & Sicherheit →** bei pitstop auf **„Trotzdem öffnen“** klicken, oder
   - im Terminal:
     ```sh
     xattr -dr com.apple.quarantine /Applications/pitstop.app
     ```

> [!TIP]
> Claude Code muss nicht zusätzlich eingerichtet werden. pitstop liest, was Claude ohnehin lokal speichert.

### Download-Kanäle

| Kanal              | Wann gebaut                                    | Download                                                                                                                                |
| ------------------ | ---------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| **Latest**         | per Hand vom Branch `main`                     | [`pitstop-macos-arm64.dmg`](https://github.com/phiaal/pitstop/releases/latest/download/pitstop-macos-arm64.dmg)                         |
| **develop-latest** | per Hand, meist vom Branch `develop`           | [`pitstop-develop-macos-arm64.dmg`](https://github.com/phiaal/pitstop/releases/download/develop-latest/pitstop-develop-macos-arm64.dmg) |
| **Versionen**      | jeder Latest-Build bleibt als Version erhalten | [Releases](https://github.com/phiaal/pitstop/releases), z. B. `pitstop-0.1.0-macos-arm64.dmg`                                           |

## Tastenkürzel

| macOS                      | Aktion                                          |
| -------------------------- | ----------------------------------------------- |
| `⌘T` / `⌘W`                | neuer Tab / Tab schließen                       |
| `⌘1` … `⌘9`                | zu Tab springen (`⌘9` = letzter)                |
| `⌘⇧[` / `⌘⇧]` · `Ctrl+Tab` | vorheriger / nächster Tab                       |
| `⌘⇧R` · Doppelklick        | Tab umbenennen                                  |
| `⌘C` / `⌘V` / `⌘A` / `⌘K`  | kopieren / einsetzen / alles markieren / leeren |
| `⌘+` / `⌘-` / `⌘0`         | Schrift größer / kleiner / normal               |
| `⇧↩`                       | Zeilenumbruch in Claude                         |

<sub>Windows/Linux: `Ctrl+Shift+T/W/C/V/A/K`, `Alt+1…9`, `Ctrl+PageUp/PageDown`, `F2`.</sub>

## Woher die Daten kommen

pitstop **liest** Claudes lokale Dateien, schreibt aber nie hinein. Die Dateien sind nicht dokumentiert und
können sich mit Claude-Updates ändern. Deshalb steckt alles Lesen an einer Stelle (`src/main/claude/`)
und verträgt fehlende Felder.

| Was                                   | Quelle                                                      |
| ------------------------------------- | ----------------------------------------------------------- |
| Konto, Plan, Limits                   | `~/.claude.json` (`oauthAccount`, `cachedUsageUtilization`) |
| Limits live                           | eigene Statusline (`rate_limits`, siehe unten)              |
| Session eines Prozesses, Status, Name | `~/.claude/sessions/<pid>.json`                             |
| Tokens, Titel                         | `~/.claude/projects/*/<sessionId>.jsonl`                    |

> [!NOTE]
> Claudes Cache in `~/.claude.json` wird nur gelegentlich aufgefrischt. Deshalb trägt pitstop beim Start
> ein kleines Skript als `statusLine` in `~/.claude/settings.json` ein. Claude ruft es nach jeder Antwort
> mit den aktuellen Limits auf, so sind die Balken nach jeder Antwort aktuell. Eine vorhandene Statusline
> bleibt erhalten und wird weiter aufgerufen. Abschalten (stellt den alten Eintrag wieder her):
> Menü **Shell → Limits live mitlesen**. „Stand vor x min“ unter den Balken zeigt, wie aktuell die Werte sind.

> [!NOTE]
> **Sessions einer Gruppe stimmen sich ab.** pitstop trägt außerdem einen Hook (`SessionStart`, `UserPromptSubmit`)
> in `~/.claude/settings.json` ein. Er gibt jeder Claude-Session in einer Tab-Gruppe mit, welche anderen Sessions
> dort arbeiten (Name, Thema, Ordner, Branch). Abstimmen sollen sie sich nur bei echtem Konflikt: pitstop erkennt,
> wenn zwei Sessions dieselbe noch nicht committete Datei geändert haben, und nennt dann Datei und Session. Nachrichten, die
> die Sessions einander schicken, zeigt die Kopfzeile über dem Terminal; Nachrichten mit „Absprache:“ am Anfang
> erscheinen dort unter „Vereinbart“. Abschalten: Menü **Shell → Sessions einer Gruppe abstimmen**.

## Entwicklung

```sh
pnpm install      # baut node-pty für Electron
pnpm dev          # App mit Hot Reload
pnpm test         # Vitest (Parser, git, Store, Formatierung)
pnpm typecheck && pnpm lint
pnpm build        # → dist/mac-arm64/pitstop.app
pnpm build:dmg    # → dist/pitstop-<version>-arm64.dmg
```

**Stack:** Electron 45 · React 19 · TypeScript · electron-vite · xterm.js 6 · node-pty

<details>
<summary><b>Releases &amp; CI</b></summary>

<br>

Der Workflow [`.github/workflows/release.yml`](.github/workflows/release.yml) prüft (typecheck, lint, test),
baut die DMG auf einem macOS-Runner und veröffentlicht sie als GitHub-Release.

Gebaut wird nur per Hand: _Actions → Release → Run workflow_, Branch und Kanal wählen.

- **`develop-latest`** (meist vom Branch `develop`) → Vorabversion `develop-latest`, wird bei jedem Lauf ersetzt.
- **`latest`** (nur vom Branch `main`) → neue Version `vX.Y.Z`, als **Latest** markiert. Optional eine
  Versionsnummer eingeben (z. B. `1.0.0`). Ohne Eingabe zählt die Patch-Nummer automatisch hoch. Steht in
  `package.json` eine höhere Version, wird diese genommen.

Jeder Lauf hängt die DMG zusätzlich als Build-Artefakt an (30 Tage).

</details>

<details>
<summary><b>Dev-Hooks für automatisierte Tests</b></summary>

<br>

Mit `PITSTOP_DEV_DIR=<ordner>` gestartet, reagiert die App auf Signale:

- `SIGUSR2` speichert Screenshots aller Fenster.
- `SIGUSR1` liest `<ordner>/input.txt` und schreibt den Inhalt in den aktiven Tab.
  `js:…` führt JavaScript im Renderer aus, `cmd:notify` zeigt Test-Benachrichtigungen, `quit:` beendet.

`PITSTOP_USER_DATA=<ordner>` startet mit eigenen App-Daten (Tabs, Gruppen, Einstellungen), zusammen mit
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
