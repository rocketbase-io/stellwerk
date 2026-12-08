# pitstop

Vertikales Terminal, speziell für Claude Code. Tabs links, Terminal rechts – und die Sidebar weiß,
was in jedem Tab passiert.

![Icon](resources/icon.png)

## Was es kann

- **Normales Terminal mit vertikalen Tabs** – Login-Shell pro Tab, xterm.js mit WebGL, 256 Farben/Truecolor,
  Links anklickbar. Tabs per Drag & Drop sortieren, Doppelklick zum Umbenennen, Breite der Sidebar ziehbar.
- **Erkennt KI-CLIs** im Prozessbaum: Claude Code, Codex, Gemini CLI, Aider, opencode (Icon pro Tab).
- **Pro Tab:** Ordner, git-Branch, Worktree-Name, bei Claude Session-Name, Status und Tokens
  (`ctx` = wie voll der Kontext ist, `out` = erzeugte Tokens; Tooltip zeigt die Summe).
- **Sessions überleben Neustarts:** Beim Beenden merkt sich pitstop die Claude-Session jedes Tabs und setzt sie
  beim nächsten Start mit `claude --resume <id>` fort – mit dem eigenen Namen (`--name`).
- **Wiederaufnehmen:** Beendete oder geschlossene Claude-Sessions landen in der Sidebar; Klick öffnet sie wieder.
- **Benachrichtigungen:** kleiner Toast oben rechts – **grün** wenn Claude fertig ist, **blau** wenn es eine
  Freigabe oder Antwort braucht. Klick springt direkt in die Session. Erscheint nur, wenn du den Tab gerade
  nicht ansiehst. Dock-Badge zählt wartende Sessions. Abschaltbar unter _Shell → Benachrichtigungen_.
- **Claude-Konto unten in der Sidebar:** angemeldeter Nutzer, Plan, 5h- und Wochenlimit als Balken mit Reset-Zeit.
- **Shift+Enter** = Zeilenumbruch in Claude.

## Tastenkürzel (macOS)

|                         |                                                 |
| ----------------------- | ----------------------------------------------- |
| ⌘T / ⌘W                 | neuer Tab / Tab schließen                       |
| ⌘1…⌘9                   | zu Tab springen (⌘9 = letzter)                  |
| ⌘⇧[ / ⌘⇧] oder Ctrl+Tab | vorheriger / nächster Tab                       |
| ⌘⇧R oder Doppelklick    | Tab umbenennen                                  |
| ⌘C / ⌘V / ⌘A / ⌘K       | kopieren / einsetzen / alles markieren / leeren |
| ⌘+ / ⌘- / ⌘0            | Schrift größer / kleiner / normal               |

Unter Windows/Linux: Ctrl+Shift+T/W/C/V/A/K, Alt+1…9, Ctrl+PageUp/PageDown, F2.

## Entwicklung

```sh
pnpm install      # baut node-pty für Electron
pnpm dev          # App mit Hot Reload
pnpm test         # Vitest (Parser, git, Store, Formatierung)
pnpm typecheck && pnpm lint
pnpm build        # → dist/mac-arm64/pitstop.app (unsigniert)
```

Stack: Electron 45, React 19, TypeScript, electron-vite, xterm.js 6, node-pty.

### Woher die Daten kommen

pitstop liest Claudes lokale Dateien nur (nie schreibend). Sie sind **nicht dokumentiert** und können sich
mit Claude-Updates ändern – alles Lesen steckt daher in `src/main/claude/` und ist tolerant gegen fehlende Felder.

| Was                                   | Quelle                                                      |
| ------------------------------------- | ----------------------------------------------------------- |
| Konto, Plan, Limits                   | `~/.claude.json` (`oauthAccount`, `cachedUsageUtilization`) |
| Session eines Prozesses, Status, Name | `~/.claude/sessions/<pid>.json`                             |
| Tokens, Titel                         | `~/.claude/projects/*/<sessionId>.jsonl`                    |

Die Limits sind Claudes Cache, den Claude nur gelegentlich auffrischt (auch wenn Sessions laufen) – „Stand vor x min“ zeigt, wie aktuell sie sind.

### Dev-Hooks

Mit `PITSTOP_DEV_DIR=<ordner>` gestartet, reagiert die App auf Signale (für automatisierte Tests):
`SIGUSR2` speichert Screenshots aller Fenster, `SIGUSR1` liest `<ordner>/input.txt` und schreibt den Inhalt in
den aktiven Tab (`js:…` führt JavaScript im Renderer aus, `cmd:notify` zeigt Test-Benachrichtigungen,
`quit:` beendet). Siehe `src/main/devHooks.ts`.

## Plattformen

Entwickelt und getestet auf macOS (Apple Silicon). Linux und Windows sind vorbereitet
(`pnpm build:linux`, `pnpm build:win`), aber ungetestet; unter Windows fehlt die Erkennung von
Ordner/Tool (nutzt `ps`/`lsof`).
