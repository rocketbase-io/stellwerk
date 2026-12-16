// Gemeinsame Typen für Main, Preload und Renderer.

export type ToolKind = 'claude' | 'codex' | 'gemini' | 'aider' | 'opencode' | 'none'

export interface GitInfo {
  branch: string | null
  /** Name des Worktrees, falls der Ordner in einem verknüpften Worktree liegt. */
  worktree: string | null
}

export interface TokenStats {
  /** Alle Tokens der Session (Input + Cache-Erstellung + Cache-Lesen + Output). */
  total: number
  output: number
  /** Input + Cache des letzten Assistant-Turns ≈ wie voll der Kontext ist. */
  context: number
}

export interface ClaudeInfo {
  sessionId: string
  /** Anzeigename aus Claude (`/rename`, `--name` oder automatisch). */
  name: string | null
  /** true, wenn der Name automatisch vergeben wurde. */
  nameIsAuto: boolean
  /** Automatischer Titel aus dem Transcript (`ai-title`). */
  title: string | null
  /** `busy`, `idle`, `waiting`, `blocked` – unverändert aus Claude übernommen. */
  status: string
  /** Bei `waiting`: worauf Claude wartet, z. B. `permission prompt`. */
  waitingFor: string | null
  tokens: TokenStats | null
  /** Nachrichten mit anderen Claude-Sessions (neueste zuletzt, begrenzt). */
  messages: PeerMessage[]
}

/** Nachricht zwischen zwei Claude-Sessions (aus dem Transcript). */
export interface PeerMessage {
  at: number
  /** `out`: diese Session hat gesendet, `in`: empfangen. */
  direction: 'out' | 'in'
  /** Name der anderen Session. */
  peer: string
  text: string
  /** Beginnt mit „Absprache:“ – vereinbarte Entscheidung. */
  agreement: boolean
}

/** Gruppe von Tabs, gedacht als Projekt: neue Terminals der Gruppe starten im Projektordner. */
export interface TabGroup {
  id: string
  name: string
  /** Projektordner. */
  cwd: string
  collapsed: boolean
  /** Beschreibung aus den Projekt-Einstellungen. */
  description: string
  /** Eigene Untergruppen in Anzeigereihenfolge (Tabs ohne Untergruppe stehen davor). */
  sections: TabSection[]
}

/** Vom Nutzer angelegte, benannte Untergruppe innerhalb einer Gruppe. */
export interface TabSection {
  id: string
  name: string
  collapsed: boolean
}

export interface TabState {
  id: string
  groupId: string | null
  /** Untergruppe innerhalb der Gruppe; null = direkt in der Gruppe. */
  sectionId: string | null
  /** Vom Nutzer vergebener Name (für den Tab bzw. die Claude-Session). */
  customName: string | null
  cwd: string
  /** Vordergrundprozess laut pty, z. B. `zsh`, `vim`. */
  process: string
  tool: ToolKind
  git: GitInfo | null
  claude: ClaudeInfo | null
  /** Gemerkte Session, die beim Start fortgesetzt wird (noch nicht erkannt). */
  pendingResume: string | null
  /** Ereignis im Hintergrund, das der Nutzer noch nicht gesehen hat. */
  unseen: ToastKind | null
  /** Dateien, die auch andere Claude-Sessions der Gruppe geändert haben und die noch offen sind. */
  conflicts: FileConflict[]
  /** Zuletzt von dieser Claude-Session geänderte Dateien (absolut, neueste zuerst, begrenzt). */
  edits: FileEdit[]
}

/** Von einer Claude-Session geänderte Datei (Edit/Write …) mit Zeitpunkt. */
export interface FileEdit {
  file: string
  at: number
}

/** Noch nicht committete Datei, die mehrere Sessions einer Gruppe geändert haben. */
export interface FileConflict {
  /** Absoluter Pfad. */
  file: string
  /** Tabs der anderen Sessions. */
  peerTabIds: string[]
  /** Deren Namen (zum Anschreiben per SendMessage). */
  peers: string[]
}

export type ToastKind = 'done' | 'question'

export interface Toast {
  id: string
  kind: ToastKind
  tabId: string
  title: string
  detail: string
  where: string
}

export interface AppState {
  /** Tabs in Anzeigereihenfolge: erst ohne Gruppe, dann gruppenweise in Reihenfolge von `groups`. */
  tabs: TabState[]
  groups: TabGroup[]
  activeTabId: string | null
}

export interface LimitInfo {
  /** Auslastung 0–100 oder null, wenn unbekannt. */
  utilization: number | null
  /** Zeitpunkt des Resets in ms seit Epoch. */
  resetsAt: number | null
}

export interface AccountInfo {
  loggedIn: boolean
  displayName: string | null
  email: string | null
  organizationName: string | null
  /** Rohwert, z. B. `claude_max`, `claude_pro`. */
  plan: string | null
  fiveHour: LimitInfo | null
  sevenDay: LimitInfo | null
  /** Wann Claude die Limits zuletzt abgerufen hat (ms). */
  fetchedAt: number | null
}

export interface ResumeEntry {
  sessionId: string
  name: string | null
  title: string | null
  cwd: string
  branch: string | null
  closedAt: number
}

/**
 * Stile der Oberfläche in zwei Familien: Terminal (Monospace) und Anwendung (Systemschrift).
 * `bg` = Fensterhintergrund (wie `--bg` in theme.css), `surface` = Fläche von Terminal und Editor
 * (wie `--surface`; null = eigene Farben des Terminal-Themes). `terminal` und `app` sind die alten Werte.
 */
/** Größe, mit der jede Shell startet. xterm beginnt mit derselben, bis es sich einpasst – sonst bricht xterm die
 *  ersten Zeilen anders um als die Shell sie füllt (zsh zeigt dann sein `%` für eine unvollständige Zeile). */
export const INITIAL_PTY_SIZE = { cols: 100, rows: 30 } as const

export interface LookStyleDef {
  family: 'terminal' | 'app'
  label: string
  bg: { dark: string; light: string }
  surface: { dark: string; light: string } | null
  /** Hausfarbe des Stils (statt Cyan beim Akzent „Stellwerk“). */
  houseAccent?: string
  /** Farbtöne (OKLCH, Grad) der Status, wenn sie vom Standard (`STATUS_HUES` in accent.ts) abweichen. */
  statusHues?: Record<string, number>
}
export const lookDef = (s: LookStyle): LookStyleDef => LOOK_STYLES[s] ?? LOOK_STYLES.terminal
export const LOOK_STYLES = {
  terminal: {
    family: 'terminal',
    label: 'Retro',
    bg: { dark: '#0b0e0c', light: '#f8f9f6' },
    surface: null,
  },
  'terminal-modern': {
    family: 'terminal',
    label: 'Modern',
    bg: { dark: '#16171d', light: '#fbfbfc' },
    surface: { dark: '#16171d', light: '#fbfbfc' },
  },
  'terminal-blocks': {
    family: 'terminal',
    label: 'Blöcke',
    bg: { dark: '#101117', light: '#eef0f4' },
    surface: { dark: '#181a22', light: '#ffffff' },
  },
  /** Classic: IDE-Aufbau in Farben und Schrift des Erscheinungsbilds (Standard für neue Installationen). */
  'app-classic': {
    family: 'app',
    label: 'Classic',
    bg: { dark: '#18203a', light: '#ffffff' },
    surface: { dark: '#18203a', light: '#ffffff' },
    /** Gleisblau – das Preset `stellwerk` nimmt in diesem Stil diese Farbe. */
    houseAccent: '#3f79d6',
    /** Farbtöne der Status in diesem Stil (Grün, Gelb = wartet, Koralle = ausstehend, Rot). */
    statusHues: { green: 148, wait: 78, amber: 42, red: 26 },
  },
  app: {
    family: 'app',
    label: 'IDE',
    bg: { dark: '#1f1f1f', light: '#ffffff' },
    surface: { dark: '#1f1f1f', light: '#ffffff' },
  },
  'app-web': {
    family: 'app',
    label: 'Web-App',
    bg: { dark: '#101012', light: '#f4f4f6' },
    surface: { dark: '#18181b', light: '#ffffff' },
  },
  'app-native': {
    family: 'app',
    label: 'macOS',
    bg: { dark: '#1e1e1e', light: '#ffffff' },
    surface: { dark: '#1e1e1e', light: '#ffffff' },
  },
} as const satisfies Record<string, LookStyleDef>
export type LookStyle = keyof typeof LOOK_STYLES
export type LookFamily = (typeof LOOK_STYLES)[LookStyle]['family']
export const isLookStyle = (v: unknown): v is LookStyle =>
  typeof v === 'string' && Object.hasOwn(LOOK_STYLES, v)
/** Feste Akzentfarben (Grundton; appearance.ts mischt sie je Hell/Dunkel auf ≥ 3:1 Kontrast). Grün lebt in theme.css.
 *  Nur Farbtöne, die sich von den Status-Farben abheben (`statusClash` in accent.ts, geprüft in accent.test.ts):
 *  kein Blau (wartet), Gelb/Orange (ausstehend, Konflikt), Rot (Limit kritisch), Mint (läuft) – in Classic gelten
 *  `statusHues`, dort ist Blau frei. Ein gespeicherter
 *  Wert, den es nicht mehr gibt, fällt beim Laden auf Grün zurück (`isAccentChoice`). */
export const ACCENT_PRESETS = {
  /** Hausfarbe (Cyan wie auf stellwerkide.app, dort ist Blau die Marke – Blau heißt hier aber „wartet“). Standard. */
  stellwerk: { label: 'Stellwerk', color: '#22c3d6' },
  purple: { label: 'Violett', color: '#bf5af2' },
  pink: { label: 'Pink', color: '#ff5ac8' },
  graphite: { label: 'Graphit', color: '#98989d' },
} as const
export type AccentPreset = keyof typeof ACCENT_PRESETS
/** Akzentfarbe der Bedienelemente; Status-Farben bleiben davon unberührt. */
export type AccentChoice = 'green' | 'system' | AccentPreset
export const isAccentChoice = (v: unknown): v is AccentChoice =>
  v === 'green' || v === 'system' || (typeof v === 'string' && Object.hasOwn(ACCENT_PRESETS, v))

export interface LookSettings {
  style: LookStyle
  accent: AccentChoice
  /** Akzentfarbe des Systems als `#rrggbb` (leer, wenn das System keine liefert). */
  systemAccent: string
  /** Sprache der Oberfläche (aufgelöst, z. B. `de`); ein Wechsel lädt die Fenster neu. */
  lang: string
}

export interface InitialState {
  app: AppState
  look: LookSettings
  /** false = erster Start: Auswahl Classic hell/dunkel zeigen. */
  lookChosen: boolean
  account: AccountInfo
  history: ResumeEntry[]
  sidebarWidth: number
  home: string
  notifications: boolean
  /** Bisherige Ausgabe je Tab (für Neuladen des Renderers). */
  replay: Record<string, string>
}

/** Befehle aus dem Anwendungsmenü an den Renderer. */
export type MenuCommand =
  | { type: 'select-index'; index: number }
  | { type: 'select-next' }
  | { type: 'select-prev' }
  | { type: 'rename-active' }
  | { type: 'rename-tab'; id: string }
  | { type: 'rename-group'; id: string }
  | { type: 'rename-section'; id: string }
  | { type: 'copy' }
  | { type: 'select-all' }
  | { type: 'clear' }
  | { type: 'font-size'; delta: number }
  | { type: 'close' }
  | { type: 'toggle-view' }
  | { type: 'save' }
  | { type: 'quick-open' }
  | { type: 'search' }
  | { type: 'toggle-panel' }
  | { type: 'open-project'; id: string | null }
  | { type: 'open-times' }
  | { type: 'toggle-git' }
  | { type: 'undo' }
  | { type: 'redo' }
  | { type: 'cut' }
  | { type: 'save-all' }
  | { type: 'command-palette' }
  | { type: 'go-back' }
  | { type: 'go-forward' }
  | { type: 'format' }
  | { type: 'send-to-claude' }
  | { type: 'editor-settings' }
  | { type: 'goto-symbol' }
  | { type: 'goto-line' }

export interface CreateTabOptions {
  cwd?: string
  resumeSessionId?: string
  /** Zielgruppe; null = ohne Gruppe, weggelassen = Gruppe des aktiven Tabs. */
  groupId?: string | null
  /** Untergruppe in der Zielgruppe (nur zusammen mit `groupId`). */
  sectionId?: string | null
  /** Befehl, der nach dem Start der Shell ausgeführt wird (z. B. ein Script). */
  command?: string
  /** Name des Tabs. */
  name?: string
  /** false = aktiver Tab bleibt aktiv (Standard true). */
  activate?: boolean
}

// ---------- Editor-Sicht ----------

/** Git-Markierung einer Datei: M geändert, A hinzugefügt, D gelöscht, U neu (untracked), R umbenannt, C Konflikt. */
export type GitMark = 'M' | 'A' | 'D' | 'U' | 'R' | 'C'

export type FileReadResult =
  | {
      kind: 'text'
      /** Ohne BOM. */
      content: string
      mtime: number
      /** `contentHash(content)` – Grundlage für die Prüfung beim Speichern. */
      hash: string
      bom: boolean
      /** latin1 = kein gültiges UTF-8 → nur lesend geöffnet. */
      encoding: 'utf8' | 'latin1'
    }
  | { kind: 'binary'; size: number }
  | { kind: 'too-large'; size: number }
  | { kind: 'missing' }

export interface SearchOptions {
  query: string
  caseSensitive: boolean
  wholeWord: boolean
  regex: boolean
}

export interface SearchHit {
  /** Relativ zum Projektordner. */
  file: string
  /** 1-basiert. */
  line: number
  /** Zeilentext (gekürzt), Treffer in [start, end) als Zeichenindex. */
  text: string
  start: number
  end: number
}

export interface SearchResult {
  hits: SearchHit[]
  truncated: boolean
  error: string | null
}

export type PackageManager = 'pnpm' | 'npm' | 'yarn' | 'bun'

export interface ProjectScripts {
  manager: PackageManager
  scripts: { name: string; command: string }[]
}

export interface FileWriteOptions {
  /** Hash des Stands, auf dem die Änderung beruht; null = ohne Prüfung schreiben (neue Datei, bewusst überschreiben). */
  expectedHash: string | null
  bom: boolean
}

export type FileWriteResult =
  | { ok: true; mtime: number; hash: string }
  /** Auf der Platte liegt inzwischen ein anderer Stand – nichts geschrieben. */
  | { ok: false; reason: 'conflict' }

/** Einstellungen aus `.editorconfig` für eine Datei. */
export interface EditorConfig {
  indentStyle?: 'tab' | 'space'
  indentSize?: number
  tabWidth?: number
  endOfLine?: 'lf' | 'crlf'
  insertFinalNewline?: boolean
  trimTrailingWhitespace?: boolean
  charset?: string
}

/** Eintrag eines nativen Kontextmenüs, das der Renderer anfragt (`popupMenu`). */
export type PopupItem =
  { id: string; label: string; accelerator?: string; enabled?: boolean } | { separator: true }

/** Dateien im Projektordner haben sich geändert (relativ, gebündelt). */
export interface FilesChanged {
  groupId: string
  paths: string[]
  /** Dateien kamen hinzu oder fielen weg → Liste neu laden. */
  listChanged: boolean
  /** Git-Index/HEAD oder Arbeitsdateien geändert → Git-Status neu laden. */
  gitChanged: boolean
}

// ---------- Zeiterfassung ----------

/** `build` = Umsetzung (Agent arbeitet), `plan` = Plan-Modus, `manual` = von Hand eingetragen. */
export type TimeKind = 'build' | 'plan' | 'manual'

export interface TimeCommit {
  hash: string
  subject: string
  at: number
}

/** Arbeitsblock: zusammenhängende Arbeit einer Session (Pausen < 15 Min. zählen mit). */
export interface TimeBlock {
  /** `<sessionId>:<uuid des ersten Prompts>` – bleibt gleich, wenn der Block wächst; manuell `m:<uuid>`. */
  id: string
  groupId: string
  sessionId: string | null
  kind: TimeKind
  /** Ticket (z. B. `CODE-15`), sonst Branch; null wenn unbekannt. */
  topic: string | null
  start: number
  end: number
  /** Summe der Zeit, in der Claude gearbeitet hat (Prompt bis letzte Antwort je Turn). */
  agentMs: number
  title: string
  description: string
  /** Herkunft von Titel/Beschreibung. */
  source: 'auto' | 'claude' | 'manual'
  commits: TimeCommit[]
  /** Anzahl geänderter Dateien. */
  files: number
  prompts: number
  /** Letzte Aktivität vor weniger als 15 Min. – der Block kann noch wachsen. */
  open: boolean
  /** Nur im Renderer: gebündelte Blöcke paralleler Sessions eines Projekts. */
  members?: TimeBlock[]
}

export interface TimeQuery {
  from: number
  to: number
  /** Weggelassen = alle Projekte. */
  groupId?: string
}

export interface TimeBlockEdit {
  title?: string
  description?: string
  topic?: string | null
  /** Manuelle Einträge: Zeitraum ändern. */
  start?: number
  end?: number
  /** true = eigene Texte verwerfen und neu von Claude zusammenfassen lassen. */
  reset?: boolean
}

export interface ManualEntryInput {
  groupId: string
  start: number
  end: number
  title: string
  description: string
  topic: string | null
}

// ---------- Git-Ansicht ----------

/** M geändert, A neu, D gelöscht, R umbenannt, C kopiert, T Typ, U nicht verfolgt, ! Konflikt. */
export type GitChangeKind = 'M' | 'A' | 'D' | 'R' | 'C' | 'T' | 'U' | '!'
export type GitChangeArea = 'staged' | 'unstaged' | 'untracked' | 'conflict' | 'commit'

export interface GitChange {
  /** Relativ zum Arbeitsordner. */
  path: string
  /** Alter Pfad bei Umbenennung. */
  origPath: string | null
  kind: GitChangeKind
  area: GitChangeArea
}

/** Arbeitsordner: Haupt-Repo, verknüpfter Worktree oder eigener Klon (Ordner eines Tabs der Gruppe). */
export interface GitWorkdir {
  path: string
  name: string
  kind: 'main' | 'worktree' | 'clone'
  branch: string | null
  head: string | null
  upstream: string | null
  ahead: number
  behind: number
  /** Offene Änderungen (Dateien, gestaged oder nicht, inkl. neuer). */
  changes: number
  conflicts: number
  /** Merge läuft (MERGE_HEAD vorhanden). */
  merging: boolean
  locked: boolean
  prunable: boolean
  /** Fehlertext, falls der Ordner nicht lesbar ist (z. B. gelöscht). */
  error: string | null
}

export interface GitBranch {
  name: string
  hash: string
  upstream: string | null
  ahead: number
  behind: number
  /** Upstream wurde gelöscht. */
  gone: boolean
  /** In diesem Worktree ausgecheckt. */
  worktree: string | null
  date: number
  subject: string
  /** Ohne Upstream: Commits, die auf keinem Remote liegen. */
  unpushed: number | null
}

export interface GitRemoteBranch {
  name: string
  remote: string
  hash: string
  date: number
  subject: string
}

export interface GitOverview {
  /** Wurzel des Repos im Projektordner; null, wenn der Ordner kein git-Repo ist. */
  repo: string | null
  workdirs: GitWorkdir[]
  branches: GitBranch[]
  remoteBranches: GitRemoteBranch[]
  remotes: string[]
}

export interface GitCommit {
  hash: string
  short: string
  author: string
  date: number
  parents: string[]
  /** Branches/Tags, die auf den Commit zeigen. */
  refs: string[]
  subject: string
  /** Liegt auf einem Remote. */
  pushed: boolean
}

export type GitDiffSpec =
  | {
      source: 'change'
      wd: string
      path: string
      origPath: string | null
      area: GitChangeArea
      kind: GitChangeKind
    }
  | { source: 'commit'; wd: string; hash: string; path: string; origPath: string | null; kind: GitChangeKind }

export interface GitDiff {
  original: string
  modified: string
  /** Bei Konflikten: Bezeichnung der beiden Seiten. */
  originalLabel: string
  modifiedLabel: string
  binary: boolean
  tooLarge: boolean
}

export interface GitChanges {
  changes: GitChange[]
  merging: boolean
  /** Kurzname des Branches, der gerade hereingemergt wird. */
  mergeSource: string | null
}

export interface GitMergePreview {
  /** Commits, die hereinkommen (neueste zuerst). */
  commits: GitCommit[]
  /** Dateien mit Konflikt (ohne etwas anzufassen ermittelt). */
  conflicts: string[]
  fastForward: boolean
  upToDate: boolean
}

export type GitAction =
  | { type: 'stage'; wd: string; paths: string[] }
  | { type: 'unstage'; wd: string; paths: string[] }
  | { type: 'discard'; wd: string; paths: string[] }
  | { type: 'commit'; wd: string; message: string }
  | { type: 'push'; wd: string }
  | { type: 'pull'; wd: string }
  | { type: 'fetch' }
  | { type: 'push-branch'; branch: string }
  | { type: 'create-branch'; wd: string; name: string; from: string; checkout: boolean }
  | { type: 'switch'; wd: string; branch: string }
  | { type: 'delete-branch'; branch: string }
  | { type: 'add-worktree'; branch: string; from: string; newBranch: boolean }
  | { type: 'remove-worktree'; wd: string }
  | { type: 'merge'; wd: string; source: string; ff: boolean }
  | { type: 'merge-abort'; wd: string }
  | { type: 'merge-continue'; wd: string }
  | { type: 'resolve'; wd: string; path: string; side: 'ours' | 'theirs' | 'mark' }
  | { type: 'open-terminal'; wd: string }

export interface GitResult {
  ok: boolean
  /** Meldung von git (bei Fehlern), sonst kurze Bestätigung. */
  message: string
  /** Vom Nutzer in einer Rückfrage abgebrochen. */
  cancelled?: boolean
}

export interface StellwerkApi {
  getInitialState(): Promise<InitialState>
  onAppState(cb: (state: AppState) => void): () => void
  onAccount(cb: (account: AccountInfo) => void): () => void
  onHistory(cb: (history: ResumeEntry[]) => void): () => void
  onMenu(cb: (cmd: MenuCommand) => void): () => void

  ptyWrite(id: string, data: string): void
  ptyResize(id: string, cols: number, rows: number): void
  onPtyData(cb: (id: string, data: string) => void): () => void

  createTab(opts?: CreateTabOptions): Promise<string>
  closeTab(id: string): void
  renameTab(id: string, name: string | null): void
  setActiveTab(id: string): void
  /** Verschiebt den Tab an Position `toIndex` (Anzeigereihenfolge) in die Gruppe `groupId`. */
  moveTab(id: string, toIndex: number, groupId: string | null, sectionId?: string | null): void
  toggleSection(groupId: string, sectionId: string): void
  renameSection(groupId: string, sectionId: string, name: string): void
  showSectionMenu(groupId: string, sectionId: string): void
  /** Neue Gruppe: Projektordner wählen, darin ein erstes Terminal starten. */
  createGroup(): void
  renameGroup(id: string, name: string): void
  /** Projekt-Einstellungen speichern. */
  updateGroup(id: string, patch: { name?: string; description?: string }): void
  toggleGroup(id: string): void
  /** Verschiebt die Gruppe vor die Gruppe an Position `toIndex` (Anzeigereihenfolge; = Anzahl → ans Ende). */
  moveGroup(id: string, toIndex: number): void
  /** Native Kontextmenüs. */
  showTabMenu(id: string): void
  showGroupMenu(id: string): void
  setSidebarWidth(width: number): void
  removeHistory(sessionId: string): void
  openExternal(url: string): void
  /** Lokaler Pfad einer hereingezogenen Datei ('' wenn keiner, z. B. Bild aus dem Browser). */
  pathForFile(file: File): string

  // Editor-Sicht (Pfade relativ zum Projektordner der Gruppe)
  filesList(groupId: string): Promise<string[]>
  filesRead(groupId: string, rel: string): Promise<FileReadResult>
  filesWrite(groupId: string, rel: string, content: string, opts: FileWriteOptions): Promise<FileWriteResult>
  /** Neue leere Datei bzw. neuen Ordner anlegen (wirft, wenn es den Pfad schon gibt). */
  filesCreate(groupId: string, rel: string, kind: 'file' | 'dir'): Promise<void>
  /** Umbenennen/Verschieben innerhalb des Projekts (wirft, wenn das Ziel existiert). */
  filesRename(groupId: string, from: string, to: string): Promise<void>
  /** In den Papierkorb. */
  filesTrash(groupId: string, rel: string): Promise<void>
  /** Mit dem Prettier des Projekts formatieren; null = kein Prettier im Projekt bzw. Datei ignoriert. */
  filesFormat(groupId: string, rel: string, content: string): Promise<string | null>
  filesEditorConfig(groupId: string, rel: string): Promise<EditorConfig>
  /** Natives Kontextmenü zeigen; liefert die id des gewählten Eintrags (null = abgebrochen). */
  popupMenu(items: PopupItem[]): Promise<string | null>
  filesWatch(groupId: string): void
  filesUnwatch(groupId: string): void
  onFilesChanged(cb: (e: FilesChanged) => void): () => void
  filesSearch(groupId: string, opts: SearchOptions): Promise<SearchResult>
  gitStatus(groupId: string): Promise<Record<string, GitMark>>
  /** Inhalt der Datei in HEAD; null, wenn sie dort nicht existiert. */
  gitHead(groupId: string, rel: string): Promise<string | null>
  projectScripts(groupId: string): Promise<ProjectScripts | null>
  /** Startet ein package.json-Script als neuen Tab der Gruppe; liefert die Tab-ID. */
  runScript(groupId: string, name: string): Promise<string | null>
  revealFile(groupId: string, rel: string): void
  /** Ungespeicherte Dateien je Gruppe (für Rückfragen beim Schließen, Beenden, Gruppe auflösen). */
  setUnsaved(counts: Record<string, number>): void
  /** Main bittet, ungespeicherte Dateien zu speichern (groupId null = alle); Antwort über `saveAllDone`. */
  onSaveAll(cb: (req: { id: number; groupId: string | null }) => void): () => void
  saveAllDone(id: number, ok: boolean): void

  // Git-Ansicht (wd = absoluter Pfad eines Arbeitsordners aus gitOverview)
  gitOverview(groupId: string): Promise<GitOverview>
  gitChanges(groupId: string, wd: string): Promise<GitChanges>
  /** Commits von `ref` (Branch-Name oder HEAD des Arbeitsordners). */
  gitLog(groupId: string, wd: string, ref: string, skip: number): Promise<GitCommit[]>
  gitCommitFiles(groupId: string, wd: string, hash: string): Promise<GitChange[]>
  gitDiff(groupId: string, spec: GitDiffSpec): Promise<GitDiff>
  gitMergePreview(groupId: string, wd: string, source: string): Promise<GitMergePreview>
  gitAction(groupId: string, action: GitAction): Promise<GitResult>

  // Zeiterfassung
  timeBlocks(q: TimeQuery): Promise<TimeBlock[]>
  timeEdit(id: string, edit: TimeBlockEdit): Promise<void>
  timeAddManual(entry: ManualEntryInput): Promise<string>
  timeRemoveManual(id: string): Promise<void>
  /** Neue Aktivität oder Texte – sichtbare Zeiträume neu laden. */
  onTimeChanged(cb: () => void): () => void

  /** Stil oder Akzentfarbe geändert (Hauptfenster und Toasts). */
  onLook(cb: (look: LookSettings) => void): () => void
  /** Nur Toast-Fenster: aktuellen Stil holen. */
  getLook(): Promise<LookSettings>
  /** Erster Start: Erscheinungsbild wählen (sofort sichtbar); `done` schließt die Auswahl dauerhaft. */
  chooseLook(appearance: 'light' | 'dark', done: boolean): void
  /** Vollbild an/aus (macOS blendet dann die Fensterknöpfe aus, der Platz dafür entfällt). */
  onFullScreen(cb: (on: boolean) => void): () => void

  // Toast-Fenster
  onToasts(cb: (toasts: Toast[]) => void): () => void
  toastClick(id: string): void
  toastDismiss(id: string): void
  toastReady(): void
}

export const IPC = {
  getInitialState: 'state:initial',
  appState: 'state:app',
  account: 'state:account',
  history: 'state:history',
  menu: 'menu:command',
  ptyWrite: 'pty:write',
  ptyResize: 'pty:resize',
  ptyData: 'pty:data',
  createTab: 'tab:create',
  closeTab: 'tab:close',
  renameTab: 'tab:rename',
  setActiveTab: 'tab:active',
  moveTab: 'tab:move',
  toggleSection: 'section:toggle',
  renameSection: 'section:rename',
  sectionMenu: 'menu:section',
  createGroup: 'group:create',
  renameGroup: 'group:rename',
  updateGroup: 'group:update',
  toggleGroup: 'group:toggle',
  moveGroup: 'group:move',
  tabMenu: 'menu:tab',
  groupMenu: 'menu:group',
  setSidebarWidth: 'ui:sidebar-width',
  removeHistory: 'history:remove',
  openExternal: 'shell:open-external',
  filesList: 'files:list',
  filesRead: 'files:read',
  filesWrite: 'files:write',
  filesCreate: 'files:create',
  filesRename: 'files:rename',
  filesTrash: 'files:trash',
  filesFormat: 'files:format',
  filesEditorConfig: 'files:editorconfig',
  popupMenu: 'menu:popup',
  saveAll: 'files:save-all',
  saveAllDone: 'files:save-all-done',
  filesWatch: 'files:watch',
  filesUnwatch: 'files:unwatch',
  filesChanged: 'files:changed',
  filesSearch: 'files:search',
  gitStatus: 'files:git-status',
  gitHead: 'files:git-head',
  projectScripts: 'files:scripts',
  runScript: 'files:run-script',
  revealFile: 'files:reveal',
  setUnsaved: 'files:unsaved',
  gitOverview: 'git:overview',
  gitChanges: 'git:changes',
  gitLog: 'git:log',
  gitCommitFiles: 'git:commit-files',
  gitDiff: 'git:diff',
  gitMergePreview: 'git:merge-preview',
  gitAction: 'git:action',
  timeBlocks: 'time:blocks',
  timeEdit: 'time:edit',
  timeAddManual: 'time:add-manual',
  timeRemoveManual: 'time:remove-manual',
  timeChanged: 'time:changed',
  toasts: 'toast:list',
  toastClick: 'toast:click',
  toastDismiss: 'toast:dismiss',
  toastReady: 'toast:ready',
  look: 'ui:look',
  getLook: 'ui:get-look',
  chooseLook: 'ui:choose-look',
  fullScreen: 'ui:full-screen',
} as const
