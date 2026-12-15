# stellwerk — vertikales Terminal, speziell für Claude (v1)

> **Stand 05.12.2026:** Schritte 0–7 umgesetzt und getestet (siehe README). Zusätzlich zu v1 umgesetzt:
> Benachrichtigungen (grün = fertig, blau = Nachfrage, Klick springt zur Session), Dock-Badge,
> Tastenkürzel/Builds für Windows und Linux vorbereitet. Weiterhin offen: siehe „Nicht in v1“.

## Context

Philipp probiert cmux aus und will ein eigenes, auf Claude zugeschnittenes Terminal: Tabs links
vertikal, cooler Terminal-Look, unten in der Sidebar das Claude-Abo (wer ist angemeldet,
5h- und Wochenlimit als Balken), pro Tab Tokens, git-Branch/Worktree, und Claude-Sessions, die
beim Neustart der App automatisch per `claude --resume` wiederkommen und eigene Namen tragen.
Ohne Claude/git ist es ein ganz normales Terminal mit Tabs; Codex & Co. werden erkannt (Icon).

Neues Projekt, unabhängig von rcktbs-content: **`~/workspace/projects/stellwerk`** (existiert noch nicht; Arbeitsname, später umbenennbar).
Eigenes git-Repo (`git init`), lokale Commits pro Schritt.
Stack: **Electron + React + TypeScript**, pnpm, electron-vite. Maschine: Apple M1 (arm64), Node 24, pnpm 10.

## Datenquellen (lokal geprüft, Claude Code 2.1.337)

| Was | Quelle |
|---|---|
| Wer ist angemeldet | `~/.claude.json` → `oauthAccount` (`displayName`, `emailAddress`, `organizationName`, `organizationType` z.B. `claude_max`) |
| 5h-/Wochenlimit | `~/.claude.json` → `cachedUsageUtilization.utilization.{five_hour,seven_day}.{utilization_precise,resets_at}` + `fetchedAtMs` (Cache; Claude aktualisiert ihn, solange es läuft → „Stand vor x min“ anzeigen) |
| Laufende Session eines Prozesses | `~/.claude/sessions/<pid>.json` → `sessionId`, `name`, `status` (`busy`/…), `cwd` |
| Tokens pro Session | `~/.claude/projects/*/<sessionId>.jsonl` → `message.usage` (`input_tokens`, `cache_creation_input_tokens`, `cache_read_input_tokens`, `output_tokens`); deduplizieren über `message.id`; Titel aus `ai-title`-Zeilen |
| Session starten / fortsetzen | `claude --resume <id>`; `-n/--name <name>` setzt Anzeigenamen |

Die ersten drei sind **nicht dokumentierte interne Dateien** → alles Lesen davon in genau einem
Adapter-Modul (`main/claude/`), tolerant parsen (fehlende Felder = „unbekannt“, nie Absturz).

## Architektur

```
stellwerk/
  src/main/            Electron-Hauptprozess (Node)
    index.ts           Fenster, Menü, Shortcuts, App-Lebenszyklus
    pty/PtyManager.ts  ein node-pty pro Tab ($SHELL -l, cwd), resize, write, exit
    inspect/
      ProcessTree.ts   Kindprozesse eines pty (ps -A -o pid,ppid,comm,args), Poll alle 1,5 s
      detectTool.ts    claude | codex | gemini | aider | opencode | none (nach comm/args)
      cwd.ts           cwd des Vordergrundprozesses (lsof -a -p <pid> -d cwd -Fn)
      git.ts           Branch (rev-parse --abbrev-ref HEAD), Worktree = git-dir ≠ git-common-dir → Name
    claude/
      account.ts       ~/.claude.json lesen + fs.watch → Account + Limits
      sessions.ts      pid → sessions/<pid>.json → sessionId/name/status
      transcript.ts    jsonl finden, inkrementell lesen (Offset merken), Tokens summieren, ai-title
      history.ts       letzte Sessions für „Wiederaufnehmen“ (eigene Historie + jsonl-Titel)
    store.ts           JSON in app.getPath('userData'): Tabs, Namen, Fensterposition
  src/preload/index.ts typisierte IPC-Brücke (contextIsolation an, kein nodeIntegration)
  src/renderer/        React
    App.tsx            Layout: Sidebar links | Terminal rechts
    sidebar/TabList.tsx, TabItem.tsx      Tab-Liste (Status-Punkt, Tool-Icon, Name, Branch/Worktree, Tokens)
    sidebar/ResumeList.tsx               „Wiederaufnehmen“ (benannte/letzte Sessions)
    sidebar/AccountPanel.tsx             Konto + Limit-Balken
    terminal/TerminalView.tsx            xterm.js (+ fit, webgl, web-links), ein Terminal pro Tab, versteckt statt zerstört
    theme.css                            Terminal-Look
  src/shared/types.ts  TabState, ClaudeInfo, AccountInfo, IPC-Kanäle
```

**Tab-Zustand** (Main → Renderer per Event bei Änderung): `id, title, customName?, cwd, tool,
git {branch, worktree?}, claude? {sessionId, name, status, tokens {total, output, context}}`.
`context` = Input+Cache des letzten Assistant-Turns (≈ wie voll der Kontext ist).

## Verhalten

- **Normales Terminal:** neuer Tab öffnet `$SHELL -l` im cwd des aktiven Tabs (sonst `~`).
  Cmd+T neu, Cmd+W schließen, Cmd+1…9 springen, Cmd+Shift+[ / ] wechseln, Doppelklick = umbenennen.
- **Erkennung:** Poller findet im Prozessbaum des Tabs ein bekanntes KI-CLI → Icon + Status.
  Bei Claude zusätzlich `sessions/<pid>.json` → sessionId; wechselt der Nutzer per `/resume`
  intern die Session, folgt der Tab automatisch.
- **Session merken:** jede erkannte sessionId wird im Store am Tab gespeichert (letzte gewinnt).
- **Neustart:** Tabs in gleicher Reihenfolge und cwd wiederherstellen; Tabs mit gemerkter
  Session bekommen nach Shell-Start `claude --resume <id>` in die Shell geschrieben → nach
  Beenden von Claude landet man wieder in der Shell (wie cmux).
- **Namen:** Session in der Sidebar umbenennen → Name im Store (Quelle der Wahrheit für stellwerk);
  Anzeige: eigener Name > Claude-`name` > `ai-title` > Ordnername. Beim Resume zusätzlich `--name "<name>"`
  mitgeben, damit Claude ihn auch im eigenen `/resume` zeigt.
- **Wiederaufnehmen (Sidebar unten):** Liste der zuletzt geschlossenen/benannten Sessions
  (Name, Ordner, Branch, „vor 2 h“); Klick → neuer Tab im cwd mit `claude --resume <id>`.
- **Konto-Panel:** Name/E-Mail + Plan; zwei Balken 5h und Woche mit %, „Reset in 2 h 14 min“,
  Farbe grün → gelb (>70 %) → rot (>90 %); Stand-Hinweis aus `fetchedAtMs`.

## Look

Dunkel, monospace überall (JetBrains Mono, Fallback SF Mono), dezentes Phosphor-Grün als
Akzent + Bernstein für Warnungen, schmale Sidebar (~260 px, ziehbar), Balken im Block-Stil
(`████████░░░░  62 %`), Status-Punkt pro Tab (läuft = pulsierend, wartet/idle = ruhig),
Titelleiste versteckt (`titleBarStyle: 'hiddenInset'`), xterm-Theme passend zur Sidebar.

## Umsetzungsreihenfolge

0. **In dieser Session nur:** `~/workspace/projects/stellwerk` anlegen, `git init`, diesen Plan als
   `PLAN.md` ablegen. Alles Weitere in einer **neuen Session dort** (`cd ~/workspace/projects/stellwerk && claude`,
   „setz PLAN.md um“), damit Arbeitsordner, CLAUDE.md und Memory zum Projekt passen.
1. Gerüst: electron-vite React-TS, pnpm, `@electron/rebuild` für node-pty, ESLint/Prettier, Vitest.
2. Terminal + Tabs: PtyManager, TerminalView, Sidebar-TabList, Shortcuts, Umbenennen.
3. Persistenz: Store, Wiederherstellen von Tabs/cwd/Fenster.
4. Erkennung: ProcessTree, detectTool, cwd, git (Branch/Worktree).
5. Claude: sessions.ts, transcript.ts (Tokens), Resume beim Start, Namen.
6. Konto-Panel mit Limit-Balken, ResumeList.
7. Feinschliff Look; `pnpm build` → .app (unsigniert, lokal).

Nicht in v1: Worktrees anlegen, Benachrichtigungen, Diff-Ansicht, Splits, Live-Abruf der Limits
über die API, Codex-Resume, Handy/Cloud (Remote Control, Web-Dashboard, Push) — bewusst später.

## Verifikation

- **Vitest** für die Parser mit Fixtures: Prozessbaum → Tool, jsonl → Tokens (inkl. doppelter
  `message.id`), `~/.claude.json`-Ausschnitt → Account/Limits (auch mit fehlenden Feldern),
  git in Temp-Repos (normal, Worktree, kein Repo).
- **Manuell mit `pnpm dev`:**
  1. Zwei Tabs ohne Claude → normales Terminal, `vim`/`htop` rendern sauber, Resize passt.
  2. Tab in `~/workspace/rocketbase/rcktbs-content` → Branch `develop`; `claude` starten →
     Claude-Icon, Status wechselt bei Arbeit, Tokens steigen.
  3. Tab in einem Worktree (`git worktree add`) → Worktree-Badge mit Namen.
  4. `codex` starten (falls installiert) → Codex-Icon.
  5. Session umbenennen, App beenden (Cmd+Q), neu öffnen → gleiche Tabs, Claude läuft mit
     derselben sessionId weiter, Name sichtbar.
  6. Tab mit Claude schließen → erscheint unter „Wiederaufnehmen“; Klick setzt sie fort.
  7. Konto-Panel zeigt Namen, Plan, beide Balken mit Reset-Zeit.
