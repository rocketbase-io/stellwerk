// Gemeinsame Typen für Main, Preload und Renderer.

import type { BrowseListing, BrowseStart, DialogRequest } from './dialogs'
import type { HostRef, HostState } from './host'
import type { ActionRequest, LoadRequest, ViewModel } from './plugin-api'
import type { PreviewState, RunAction, RunProfile, RunState, RunSuggestion } from './run'
import type { ProjectBarSettings } from './projectBar'
import type { SyncLocal, SyncResult, SyncState, SyncTakeResult } from './sync'
import type { RemoteMode, RemoteState, TakeOverPlan, TakeOverResult, TermSize } from './remote'
import type { PluginLspKey, PluginsState, PluginViewKey, UrlViewState, ViewBounds } from './plugins'
import type { ThemeDef } from './theme'
import type { UpdateState } from './update'

export type ToolKind = 'claude' | 'codex' | 'gemini' | 'aider' | 'opencode' | 'none'

export interface GitInfo {
  branch: string | null
  /** Name des Worktrees, falls der Ordner in einem verknüpften Worktree liegt. */
  worktree: string | null
  /** Commits gegenüber dem Upstream nach dem letzten Abruf; 0 ohne Upstream. */
  ahead: number
  behind: number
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
  /** Projektfarbe (`PROJECT_COLORS` in `shared/project.ts`), beim Anlegen automatisch vergeben. */
  color: string
  /** Gewähltes Symbol; fehlt das Logo bzw. Emoji, gilt das Kürzel. */
  mark: ProjectMarkKind
  /** Emoji für `mark: 'emoji'`; '' = keins. */
  emoji: string
  /** Eigenes Kürzel; '' = aus dem Namen. */
  initials: string
  /** Selbst gewählte Bilddatei für `mark: 'logo'` (relativ zum Projektordner); '' = automatisch suchen. */
  logo: string
  /** Symbol als Wasserzeichen im Terminal zeigen. */
  watermark: boolean
  /** Startprofile (`shared/run.ts`). */
  runs: RunProfile[]
  /** Rechner, auf dem das Projekt liegt (`shared/host.ts`); fehlt = dieser. Steht nach dem Anlegen fest. */
  host?: HostRef
  /** Dev Container: Ordner auf diesem Rechner, aus dessen `devcontainer.json` der Container von `host` entsteht. */
  devcontainer?: string
}

/** Unterreiter der Projekt-Sicht. */
export type ProjectTab = 'calendar' | 'report' | 'settings'

/** Symbol eines Projekts: Logo aus dem Ordner (`main/projectLogo.ts`), eigenes Emoji oder Kürzel. */
export type ProjectMarkKind = 'logo' | 'emoji' | 'initials'
export const PROJECT_MARK_KINDS: readonly ProjectMarkKind[] = ['logo', 'emoji', 'initials']
export const isProjectMarkKind = (v: unknown): v is ProjectMarkKind =>
  typeof v === 'string' && (PROJECT_MARK_KINDS as readonly string[]).includes(v)

/** Änderbare Angaben einer Gruppe (Projekt › Einstellungen). */
export type GroupPatch = Partial<
  Pick<
    TabGroup,
    'name' | 'description' | 'color' | 'mark' | 'emoji' | 'initials' | 'logo' | 'watermark' | 'runs'
  >
>

/** Gefundenes Logo eines Projekts: Pfad relativ zum Projektordner und Bild als data-URL. */
export interface ProjectLogo {
  path: string
  src: string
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
  /** Am Tab angeheftete Links (Zeile unter den Reitern), in Anheft-Reihenfolge. */
  pins: PinnedLink[]
}

/** Am Tab angehefteter Link (z. B. ein Claude-Artefakt). */
export interface PinnedLink {
  url: string
  title: string
}

/** Zustand des eingebauten Browsers eines Tabs (`main/browser/BrowserViews.ts`). */
export interface BrowserState {
  tabId: string
  url: string
  /** Zuletzt bewusst geöffnete Adresse (Link, Pin) – vor Umleitungen etwa auf eine Anmeldung. */
  requested: string
  title: string
  loading: boolean
  canGoBack: boolean
  canGoForward: boolean
  error: string | null
}

export type BrowserAction = 'back' | 'forward' | 'reload' | 'external'

/**
 * Eingabe im Adressfeld → Adresse: mit Schema übernehmen, `localhost`/IP mit Port als http, sonst Domain als https;
 * alles andere (Leerzeichen, kein Punkt) wird eine Suche. null = leer oder kein Web-Schema.
 */
export function toAddress(input: string): string | null {
  const text = input.trim()
  if (!text) return null
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) return /^https?:\/\//i.test(text) ? text : null
  if (/^(localhost|127\.0\.0\.1|\[::1\]|\d{1,3}(\.\d{1,3}){3})(:\d+)?(\/|$)/i.test(text))
    return `http://${text}`
  if (!/\s/.test(text) && /^[^/]+\.[a-z]{2,}(:\d+)?(\/.*)?$/i.test(text)) return `https://${text}`
  return `https://www.google.com/search?q=${encodeURIComponent(text)}`
}

/** Anmeldeseite (Adresse oder Titel)? Deren Titel taugt nicht als Name eines angehefteten Links. */
export function isLoginPage(url: string, title: string): boolean {
  let path = ''
  try {
    path = new URL(url).pathname
  } catch {
    // keine gültige Adresse
  }
  return (
    /\/(login|log-in|signin|sign-in|signup|auth|oauth2?|sso|authorize)(\/|$)/i.test(path) ||
    /\b(anmeld\w*|einlogg\w*|log ?in|sign ?in|sign ?up)\b/i.test(title)
  )
}

/** Was beim Anheften übernommen wird: bei einer Anmeldeseite die ursprüngliche Adresse und kein Titel. */
export function pinTarget(s: { url: string; requested: string; title: string }): PinnedLink {
  const login = isLoginPage(s.url, s.title)
  const url = login && s.requested ? s.requested : s.url
  return { url, title: login || !s.title.trim() ? url : s.title.trim() }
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
  /** Projektfarbe der Gruppe des Tabs; null = ohne Gruppe. */
  color: string | null
}

export interface AppState {
  /** Tabs in Anzeigereihenfolge: erst ohne Gruppe, dann gruppenweise in Reihenfolge von `groups`. */
  tabs: TabState[]
  groups: TabGroup[]
  activeTabId: string | null
  /** Verbindungen zu den Hosts entfernter Projekte. */
  hosts?: HostState[]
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
  /** Host, auf dem die Session lief; fehlt = dieser Rechner. */
  host?: HostRef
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
  /** Nur für CSS (`data-look`): Schriftfamilie und gemeinsame Regeln, im Menü nicht sichtbar. */
  family: 'terminal' | 'app'
  label: string
  bg: { dark: string; light: string }
  surface: { dark: string; light: string } | null
  /** Zweite Farbwelt im Dunkelmodus, wenn `bg`/`surface` Grau sind (`DarkPalette` = `blue`): Nacht statt Grau. */
  blue?: { bg: string; surface: string }
  /** Zweite Farbwelt im Dunkelmodus, wenn `bg`/`surface` Nacht sind (`DarkPalette` = `ide`): Grau statt Nacht. */
  gray?: { bg: string; surface: string }
}
/** Farbschema im Dunkelmodus, in jedem Stil wählbar: `ide` = Grau wie IntelliJ (samt dessen Editor- und
 *  Terminalschema), `blue` = Nacht und Gleisblau aus dem Erscheinungsbild. */
export type DarkPalette = 'ide' | 'blue'
export const isDarkPalette = (v: unknown): v is DarkPalette => v === 'ide' || v === 'blue'
/** Gewähltes Farbschema je Stil; ohne Eintrag gilt `defaultPalette`. */
export type DarkPalettes = Partial<Record<LookStyle, DarkPalette>>
/** Ohne eigene Wahl: IDE in Grau wie IntelliJ, Classic und Web-App in den Farben des Erscheinungsbilds. */
export const defaultPalette = (style: LookStyle): DarkPalette => (style === 'app-ide' ? 'ide' : 'blue')
export const paletteOf = (chosen: DarkPalettes, style: LookStyle): DarkPalette =>
  chosen[style] ?? defaultPalette(style)
export const lookDef = (s: LookStyle): LookStyleDef => LOOK_STYLES[s] ?? LOOK_STYLES['app-classic']
/** Stile im Menü, gleichrangig (Classic, IDE, Web-App). `family` gruppiert nur intern die CSS-Regeln
 *  (`app` = Systemschrift; `terminal` = Monospace überall, nutzt derzeit kein Stil). */
export const LOOK_STYLES = {
  /** IDE: Aussehen von IntelliJ (New UI) – graue Flächen, eigenes Blau, eigenes Editor- und Terminalschema.
   *  Früher „Modern“ (`terminal-modern`, gespeichert → `app-ide`). */
  'app-ide': {
    family: 'app',
    label: 'IDE',
    bg: { dark: '#2b2d30', light: '#f2f3f5' },
    surface: { dark: '#1e1f22', light: '#ffffff' },
    blue: { bg: '#18203a', surface: '#18203a' },
  },
  /** Classic: IDE-Aufbau in Farben und Schrift des Erscheinungsbilds (Standard für neue Installationen). */
  'app-classic': {
    family: 'app',
    label: 'Classic',
    bg: { dark: '#18203a', light: '#f4f9fc' },
    surface: { dark: '#18203a', light: '#f4f9fc' },
    gray: { bg: '#2b2d30', surface: '#1e1f22' },
  },
  'app-web': {
    family: 'app',
    label: 'Web-App',
    bg: { dark: '#0f1626', light: '#eef4f9' },
    surface: { dark: '#18203a', light: '#ffffff' },
    gray: { bg: '#2b2d30', surface: '#1e1f22' },
  },
} as const satisfies Record<string, LookStyleDef>
export type LookStyle = keyof typeof LOOK_STYLES
export type LookFamily = (typeof LOOK_STYLES)[LookStyle]['family']
/** Reihenfolge im Menü Darstellung › Stil. */
export const LOOK_MENU: LookStyle[] = ['app-classic', 'app-ide', 'app-web']
export const isLookStyle = (v: unknown): v is LookStyle =>
  typeof v === 'string' && Object.hasOwn(LOOK_STYLES, v)
/** Gespeicherte oder von Plugins genannte Stile, die es unter anderem Namen weiter gibt. */
const LOOK_ALIASES: Record<string, LookStyle> = { 'terminal-modern': 'app-ide', 'terminal-blocks': 'app-ide' }
/** Stil aus gespeicherten Daten oder einem Manifest; null = unbekannt. */
export const toLookStyle = (v: unknown): LookStyle | null =>
  isLookStyle(v) ? v : typeof v === 'string' ? (LOOK_ALIASES[v] ?? null) : null
/** Fenstergrund und Fläche von Terminal/Editor eines Stils (wie `--bg`/`--surface` in theme.css). */
export function lookGround(
  style: LookStyle,
  mode: 'dark' | 'light',
  palette: DarkPalette,
): { bg: string; surface: string } {
  const def = lookDef(style)
  const other = mode === 'dark' ? (palette === 'blue' ? def.blue : def.gray) : undefined
  if (other) return other
  return { bg: def.bg[mode], surface: def.surface?.[mode] ?? def.bg[mode] }
}
export interface LookSettings {
  style: LookStyle
  /** Farbschema im Dunkelmodus für diesen Stil (aufgelöst, siehe `paletteOf`). */
  palette: DarkPalette
  /** Theme aus einem Plugin über dem Stil (`style` ist dann dessen Basis); null = nur der Stil. */
  theme: ThemeDef | null
  /** Einträge am Projekt in der Seitenleiste: Anordnung, Zähler, Reihenfolge. */
  projectBar: ProjectBarSettings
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

/** Was mit schon vergebenen Namen geschieht: daneben ablegen („bild 2.png“) oder ersetzen (Altes in den Papierkorb). */
export type FileImportMode = 'both' | 'replace'
export interface FileImportResult {
  added: { name: string; isDir: boolean }[]
  /** Schon vergebene Namen; dann wurde nichts kopiert. */
  exists: string[]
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
  | { type: 'find' }
  | { type: 'font-size'; delta: number }
  | { type: 'close' }
  | { type: 'toggle-view' }
  | { type: 'save' }
  | { type: 'quick-open' }
  | { type: 'search' }
  | { type: 'toggle-panel' }
  /** `tab` weggelassen = zuletzt offene Zeiten-Ansicht (Kalender oder Report). */
  | { type: 'open-project'; id: string | null; tab?: ProjectTab }
  | { type: 'split-editor' }
  | { type: 'open-times' }
  | { type: 'toggle-git' }
  | { type: 'open-plugins' }
  /** Dialog „Symbole anpassen“. */
  | { type: 'customize-bar' }
  /** Klick auf eine Benachrichtigung: das Terminal zeigen, auch wenn der Tab schon aktiv und verdeckt ist. */
  | { type: 'show-terminal'; id: string }
  | { type: 'open-devices' }
  | { type: 'open-sync' }
  | { type: 'open-about'; version: string }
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
  | { type: 'workspace-symbol' }
  | { type: 'dictate' }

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
  /** Mit `resumeSessionId`: als eigene Session fortsetzen (`--fork-session`), die Vorlage bleibt unverändert. */
  forkSession?: boolean
}

// ---------- Editor-Sicht ----------

/** Git-Markierung einer Datei: M geändert, A hinzugefügt, D gelöscht, U neu (untracked), R umbenannt, C Konflikt. */
export type GitMark = 'M' | 'A' | 'D' | 'U' | 'R' | 'C'

/** Dateiliste eines Projekts für Baum, ⌘P und Links. */
export interface FileListing {
  /** Alle Dateien, auch von git ignorierte (relativ, sortiert). */
  files: string[]
  /** Von git ignorierte Dateien und Ordner (Ordner mit `/` am Ende) – der Baum zeigt sie ausgegraut. */
  ignored: string[]
}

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

/** Fehler aus der Prüfung des ganzen Projekts (`main/files/check.ts`). */
export interface CheckProblem {
  /** Relativ zum Projektordner. */
  path: string
  line: number
  col: number
  severity: 'error' | 'warning'
  message: string
  source: string
}
/** `none` = nichts zu prüfen (kein TypeScript), `failed` = mindestens ein Lauf abgebrochen. */
export interface ProjectCheck {
  state: 'ok' | 'none' | 'failed'
  problems: CheckProblem[]
}

/** Bild als data-URL samt Dateigröße in Bytes. */
export interface ImageFile {
  src: string
  size: number
}

export interface SearchOptions {
  query: string
  caseSensitive: boolean
  wholeWord: boolean
  regex: boolean
  /** Nur in diesen Dateien bzw. nicht in diesen, kommagetrennt (`*.ts, src/`, siehe `shared/globs.ts`). */
  include?: string
  exclude?: string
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

/** Aufgabe eines Builders (Script, Maven-Goal, Gradle-Task, Make-Ziel …); `command` baut Main. */
export interface BuildTask {
  name: string
  /** Was das Script tut (package.json), sonst leer. */
  detail?: string
  command: string
}

/** Ein Builder im Projekt: npm & Co., Maven, Gradle, Make, just, Cargo, Go, Composer. `dir` relativ zum Projekt. */
export interface BuildTool {
  id: string
  kind: 'npm' | 'maven' | 'gradle' | 'make' | 'just' | 'cargo' | 'go' | 'composer'
  label: string
  dir: string
  tasks: BuildTask[]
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

/** Ereignis des Diktats (Spracheingabe ins Terminal). `partial` = Zwischenstand, `final` = fertiger Text. */
export interface DictationEvent {
  tabId: string
  type: 'ready' | 'partial' | 'final' | 'error' | 'cancelled'
  text: string
  /** Bei `error`: missing, mic-denied, speech-denied, unsupported, unavailable, killed … */
  code?: string
}

// ---------- Language Server (Editor) ----------

/** Language Server, die stellwerk kennt (einer je Sprache bzw. Sprachfamilie). */
/** Ein Testlauf aus dem Editor: Klasse (Java/Kotlin/Python), Methode bzw. Name des Tests (Vitest/Jest/pytest). */
export interface TestRun {
  className?: string
  method?: string
  test?: string
}

export const LSP_SERVERS = [
  'java',
  'kotlin',
  'typescript',
  'eslint',
  'tailwind',
  'astro',
  'python',
  'yaml',
  'shell',
  'docker',
  'json',
  'sql',
  'spring',
  'xml',
  'rust',
  'go',
  'cpp',
  'swift',
  'markdown',
  'svelte',
  'vue',
  'php',
  'ruby',
  'csharp',
  'dart',
  'zig',
  'lua',
  'elixir',
  'haskell',
  'scala',
  'terraform',
  'ocaml',
  'clojure',
  'ruff',
] as const
export type BuiltinLsp = (typeof LSP_SERVERS)[number]
/** Eingebauter Sprachserver oder einer aus einem Plugin (`plugin:<plugin>/<id>`). */
export type LspLang = BuiltinLsp | PluginLspKey

/** `home`: Gruppenordner ist das Home oder liegt darüber – dort startet kein Server (er ginge durch alle Ordner). */
export type LspErrorCode = 'no-java' | 'no-node' | 'download' | 'install' | 'crash' | 'missing' | 'home'

export type LspStartResult =
  | {
      ok: true
      rootUri: string
      /** Hinweis für die Statuszeile (z. B. verbundene Datenbank). */
      note?: string
      /** Pfade für die Startoptionen (z. B. Rückfall-TypeScript). */
      paths?: Record<string, string>
      /** Prozess von stellwerk: Server beenden sich, wenn er verschwindet (LSP `processId`). */
      pid?: number
    }
  | { ok: false; code: LspErrorCode; message?: string }

/** Zustand eines Language Servers aus Sicht von Main (bereit meldet der Server selbst über das Protokoll). */
export interface LspStatus {
  groupId: string
  lang: LspLang
  state: 'installing' | 'starting' | 'stopped' | 'error'
  /** Download-Fortschritt in Prozent. */
  progress?: number
  code?: LspErrorCode
  message?: string
}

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
  /**
   * Das Transcript der Session liegt hier. Fehlt es (Claude räumt nach `cleanupPeriodDays` auf), bleibt der Block,
   * aber die Session lässt sich nicht mehr fortsetzen.
   */
  transcript: boolean
  /** Name des anderen eigenen Geräts, auf dem der Block entstand (über den Sync); fehlt bei Blöcken von hier. */
  device?: string
  /** Nur im Renderer: gebündelte Blöcke paralleler Sessions eines Projekts. */
  members?: TimeBlock[]
}

export interface TimeQuery {
  from: number
  to: number
  /** Weggelassen = alle Projekte. */
  groupId?: string
}

/** Was die Zeit-Ansicht gerade zeigt, als Datei. */
export interface TimeExportQuery extends TimeQuery {
  format: 'csv' | 'json'
  /** Ausgeblendete Projekte. */
  skip?: string[]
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
  /** Angefangener Vorgang (Merge, Rebase, Cherry-pick, Revert), der fortgesetzt oder abgebrochen werden muss. */
  op: GitOp | null
  locked: boolean
  prunable: boolean
  /** Fehlertext, falls der Ordner nicht lesbar ist (z. B. gelöscht). */
  error: string | null
}

export type GitOp = 'merge' | 'rebase' | 'cherry-pick' | 'revert'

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

export interface GitTag {
  name: string
  hash: string
  date: number
  subject: string
}

/** Beiseitegelegte Änderungen (`git stash`); gilt für das ganze Repo, nicht nur einen Arbeitsordner. */
export interface GitStash {
  /** Commit des Stash-Eintrags – die Nummer verschiebt sich, sobald ein Eintrag wegfällt. */
  hash: string
  message: string
  date: number
  /** Branch, auf dem der Eintrag entstand (null: losgelöst oder fremdes Format). */
  branch: string | null
  /** Von stellwerk beim Wechsel angelegt: `left` = „Hier lassen“, `smart` = Sicherung eines Smart Checkouts. */
  auto: 'left' | 'smart' | null
}

/** Ein zusammenhängender Block geänderter Zeilen einer Datei (zum einzelnen Stagen). */
export interface GitHunk {
  /** Die `@@ … @@`-Zeile; daran erkennt Main den Block wieder. */
  header: string
  /** Erste und letzte betroffene Zeile im neuen Stand. */
  from: number
  to: number
  added: number
  removed: number
}

export interface GitOverview {
  /**
   * Repo, zu dem Branches und Remotes gehören: das des Projektordners – oder der Klon, wenn der gewählte
   * Arbeitsordner einer ist. null, wenn es keines gibt.
   */
  repo: string | null
  /** `repo` ist das Repo des Projektordners (nur dort gibt es Worktrees). */
  main: boolean
  /** Neueste zuerst, höchstens 200. */
  tags: GitTag[]
  /** Zuletzt im gewählten Arbeitsordner ausgecheckte Branches, ohne den aktuellen. */
  recent: string[]
  /** Änderungen, die beim Wechsel bewusst auf ihrem Branch geblieben sind (neueste zuerst). */
  left: GitStash[]
  workdirs: GitWorkdir[]
  branches: GitBranch[]
  remoteBranches: GitRemoteBranch[]
  remotes: string[]
}

/** Eine Zeile aus `git blame` (Annotieren im Editor). */
export interface BlameLine {
  line: number
  hash: string
  author: string
  /** ms */
  time: number
  summary: string
}

/** Ein Commit im Verlauf einer Datei. `path` = Pfad der Datei in diesem Commit (relativ zum Repo). */
export interface FileCommit {
  hash: string
  short: string
  author: string
  date: number
  subject: string
  path: string | null
}

/** Lokaler Stand einer Datei (Speichern, Änderung von außen), unabhängig von git. */
export interface LocalVersion {
  id: string
  /** ms */
  time: number
  reason: 'save' | 'external' | 'revert'
  size: number
}

export interface GitCommit {
  hash: string
  short: string
  author: string
  date: number
  parents: string[]
  /** Branches (lokal und remote), die auf den Commit zeigen. */
  refs: string[]
  tags: string[]
  /** HEAD des Arbeitsordners. */
  head: boolean
  subject: string
  /** Liegt auf einem Remote. */
  pushed: boolean
}

/** Welche Linien der Verlauf zeigt: ein Ref (mit Upstream) oder alle lokalen Branches, auf Wunsch mit allen Remote-Branches. */
export interface GitLogOptions {
  ref: string | null
  remotes: boolean
  limit: number
  /** Suche in Nachricht, Autor und Hash – das Ergebnis ist eine Liste ohne Linien. */
  query?: string
}

export interface GitLog {
  commits: GitCommit[]
  /** Es gibt ältere Commits als die geladenen. */
  more: boolean
}

export interface GitCommitDetail {
  /** Volle Nachricht (Betreff und Text). */
  message: string
  author: string
  email: string
  date: number
  files: GitChange[]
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
  /** Beide Stände, wenn die Datei ein Bild ist; eine Seite ist null, wenn es sie dort nicht gibt. */
  images: { original: ImageFile | null; modified: ImageFile | null } | null
  /** Beide Stände, wenn die Datei eine PDF ist. */
  pdfs: { original: Uint8Array | null; modified: Uint8Array | null } | null
}

export interface GitChanges {
  changes: GitChange[]
  merging: boolean
  /** Kurzname des Branches, der gerade hereingemergt wird. */
  mergeSource: string | null
  op: GitOp | null
  /** Wozu der Vorgang gehört: Quelle des Merges, Branch im Rebase, Commit bei Cherry-pick/Revert. */
  opLabel: string | null
  stashes: GitStash[]
  /** Nachricht des letzten Commits (Vorlage für „Commit ändern“). */
  lastMessage: string | null
}

/** Zusätze der Änderungsliste, nur auf Wunsch geladen. */
export interface GitListExtras {
  /** Ignorierte Dateien; ganz ignorierte Ordner als ein Eintrag mit `/` am Ende. */
  ignored: string[]
  /** Ordner mit einer Build-Datei (package.json, pom.xml …), '' = Arbeitsordner. */
  modules: string[]
}

export interface GitMergePreview {
  /** Commits, die hereinkommen (neueste zuerst). */
  commits: GitCommit[]
  /** Dateien mit Konflikt (ohne etwas anzufassen ermittelt). */
  conflicts: string[]
  fastForward: boolean
  upToDate: boolean
}

/**
 * Umgang mit offenen Änderungen, die einem Branch-Wechsel im Weg stehen: mitnehmen (stashen, wechseln,
 * zurückholen), als Stash beim alten Branch lassen oder die blockierenden Dateien verwerfen.
 */
export type GitLocalMode = 'smart' | 'leave' | 'discard'

export type GitAction =
  | { type: 'stage'; wd: string; paths: string[] }
  | { type: 'unstage'; wd: string; paths: string[] }
  | { type: 'discard'; wd: string; paths: string[] }
  | { type: 'commit'; wd: string; message: string; amend?: boolean }
  | { type: 'hunk'; wd: string; path: string; header: string; mode: 'stage' | 'unstage' | 'discard' }
  | { type: 'stash'; wd: string; message: string }
  | { type: 'stash-apply'; wd: string; hash: string; drop: boolean }
  | { type: 'stash-drop'; wd: string; hash: string }
  | { type: 'create-tag'; wd: string; name: string; target: string; message: string }
  | { type: 'delete-tag'; name: string; repo?: string | null }
  | { type: 'push-tag'; name: string; repo?: string | null }
  | { type: 'push'; wd: string }
  | { type: 'pull'; wd: string; autostash?: boolean }
  | { type: 'pull-rebase'; wd: string; autostash?: boolean }
  | { type: 'fetch' }
  | { type: 'push-branch'; branch: string; repo?: string | null }
  | { type: 'update-branch'; branch: string; repo?: string | null }
  | {
      type: 'create-branch'
      wd: string
      name: string
      from: string
      checkout: boolean
      local?: GitLocalMode
    }
  | { type: 'switch'; wd: string; branch: string; local?: GitLocalMode }
  | { type: 'delete-branch'; branch: string; repo?: string | null }
  | { type: 'add-worktree'; branch: string; from: string; newBranch: boolean }
  | { type: 'remove-worktree'; wd: string }
  | { type: 'merge'; wd: string; source: string; ff: boolean; autostash?: boolean }
  | { type: 'op-abort'; wd: string }
  | { type: 'op-continue'; wd: string }
  | { type: 'resolve'; wd: string; path: string; side: 'ours' | 'theirs' | 'mark' }
  | { type: 'open-terminal'; wd: string }

/** Dateien, deren offene Änderungen git am Weitermachen hindern. */
export interface GitBlocked {
  files: string[]
  /** Nicht versionierte Dateien, die es im Ziel auch gibt. */
  untracked: string[]
}

export interface GitResult {
  ok: boolean
  /** Meldung von git (bei Fehlern), sonst kurze Bestätigung. */
  message: string
  /** Vom Nutzer in einer Rückfrage abgebrochen. */
  cancelled?: boolean
  /** Nichts passiert: offene Änderungen stehen im Weg. Der Renderer bietet Auswege an. */
  blocked?: GitBlocked
  /** Im Arbeitsordner stehen jetzt Konflikte zum Auflösen. */
  conflicts?: boolean
  /** Ordner des neuen Worktrees. */
  path?: string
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
  /** Link am Tab anheften (gleiche Adresse → Titel aktualisieren). */
  pinLink(tabId: string, url: string, title: string): void
  unpinLink(tabId: string, url: string): void
  /** Adresse im eingebauten Browser des Tabs laden. */
  browserOpen(tabId: string, url: string): void
  /** Browser des Tabs an `bounds` zeigen; null = ausblenden. */
  browserShow(tabId: string, bounds: { x: number; y: number; width: number; height: number } | null): void
  browserNavigate(tabId: string, what: BrowserAction): void
  onBrowserState(cb: (s: BrowserState) => void): () => void
  setActiveTab(id: string): void
  /** Verschiebt den Tab an Position `toIndex` (Anzeigereihenfolge) in die Gruppe `groupId`. */
  moveTab(id: string, toIndex: number, groupId: string | null, sectionId?: string | null): void
  toggleSection(groupId: string, sectionId: string): void
  renameSection(groupId: string, sectionId: string, name: string): void
  showSectionMenu(groupId: string, sectionId: string): void
  /** Neue Gruppe: Projektordner wählen, darin ein erstes Terminal starten. */
  createGroup(): void
  /** Projekt auf einem anderen Rechner anlegen (SSH, Container, WSL): fragt nach Host und Ordner. */
  createRemoteGroup(): void
  /** Ordner mit `devcontainer.json` wählen, Container bauen und das Projekt darin öffnen. */
  createDevContainerGroup(): void
  renameGroup(id: string, name: string): void
  /** Projekt-Einstellungen speichern. */
  updateGroup(id: string, patch: GroupPatch): void
  /** Logo der Gruppe: die Datei `path`, sonst (leer oder nicht lesbar) automatisch gesucht; null = keins gefunden. */
  projectLogo(groupId: string, path: string, fresh?: boolean): Promise<ProjectLogo | null>
  /** Bilddatei wählen: Pfad relativ zum Projektordner, absolut falls außerhalb; null = abgebrochen. */
  pickProjectLogo(groupId: string): Promise<string | null>
  toggleGroup(id: string): void
  /** Verschiebt die Gruppe vor die Gruppe an Position `toIndex` (Anzeigereihenfolge; = Anzahl → ans Ende). */
  moveGroup(id: string, toIndex: number): void
  // Rückfragen und Ordnerauswahl von Main (`shared/dialogs.ts`). Ordner auflisten geht nur, solange die Auswahl `id` läuft.
  onDialog(cb: (r: DialogRequest) => void): () => void
  onDialogClose(cb: (id: number) => void): () => void
  dialogShown(id: number): void
  dialogDone(id: number, value: string | HostRef | null): void
  /** Laufende Container auf einem SSH-Ziel, während die Host-Auswahl `id` offen ist; null = nicht erreichbar. */
  hostContainers(id: number, target: string): Promise<{ name: string; image: string }[] | null>
  /** Verbindung zu einem Host sofort neu versuchen. */
  hostRetry(host: HostRef): void
  browseStart(id: number): Promise<BrowseStart>
  browseDir(id: number, path: string, hidden: boolean): Promise<BrowseListing>
  /** Neuer Ordner; liefert seinen Pfad, wirft bei ungültigem oder vergebenem Namen. */
  browseCreate(id: number, parent: string, name: string): Promise<string>
  /** Auswahl des Systems (Finder) als Ausweg. */
  browseNative(id: number, start: string | null): Promise<string | null>
  updateState(): Promise<UpdateState>
  onUpdate(cb: (s: UpdateState) => void): () => void
  /** Geladene Version einspielen: fragt bei laufender Arbeit nach, beendet und startet neu. */
  installUpdate(): void
  // Startprofile und Vorschau
  runs(): Promise<RunState[]>
  onRuns(cb: (all: RunState[]) => void): () => void
  /** `profileId` null = alle Profile des Projekts. */
  runAction(groupId: string, profileId: string | null, action: RunAction): void
  /** Profile, die zum Projekt passen und noch fehlen. */
  runSuggestions(groupId: string, have: RunProfile[]): Promise<RunSuggestion[]>
  /** Vorschau zeigen; `bounds` null = ausblenden, `tools` = Fläche der DevTools. */
  previewShow(
    groupId: string,
    profileId: string,
    url: string,
    bounds: ViewBounds | null,
    tools: ViewBounds | null,
  ): void
  previewCloseTools(groupId: string, profileId: string): void
  /** `back`, `forward`, `reload`, `external` oder eine Adresse. */
  previewNavigate(groupId: string, profileId: string, what: string): void
  onPreview(cb: (s: PreviewState) => void): () => void
  /** Bericht für Claude: Fehler der Vorschau und/oder Ausgabe des Programms. */
  runReport(groupId: string, profileId: string, what: { problems: boolean; output: boolean }): Promise<string>
  /** Bild der Vorschau; liefert den Pfad. */
  previewScreenshot(groupId: string, profileId: string): Promise<string | null>

  // Sync über den Briefkasten (`main/sync/`)
  syncState(): Promise<SyncState>
  onSync(cb: (state: SyncState) => void): () => void
  /** Neuen Sync auf diesem Dienst anlegen. */
  syncCreate(server: string): Promise<SyncResult>
  /** Mit dem Sync-Code eines anderen Geräts beitreten. */
  syncJoin(code: string): Promise<SyncResult>
  /** Sync-Code dieses Syncs; wer ihn kennt, liest alles mit. */
  syncCode(): Promise<string | null>
  /** Sync hier beenden; mit `erase` auch alles im Dienst löschen. */
  syncLeave(erase: boolean): Promise<SyncResult>
  /** „Hier weitermachen“: dieses Gerät wird das aktive. */
  syncTake(): Promise<SyncTakeResult>
  syncNow(): void
  /** Ordner eines nicht gefundenen Projekts wählen; null = abgebrochen. */
  syncLocate(projectId: string): Promise<SyncResult | null>
  /** Einstellungen aus dem localStorage melden bzw. von anderen Geräten übernehmen. */
  syncLocal(values: SyncLocal): void
  onSyncLocal(cb: (values: SyncLocal) => void): () => void
  // Geräte im lokalen Netz (`main/remote/`)
  remoteState(): Promise<RemoteState>
  onRemote(cb: (state: RemoteState) => void): () => void
  /** Funktion ein-/ausschalten bzw. den Gerätenamen ändern. */
  remoteSet(change: { enabled?: boolean; name?: string }): void
  /** Kopplung mit einem gefundenen Gerät beginnen. */
  remotePair(deviceId: string): void
  /** Antwort auf den Code: stimmt überein (oder nicht). */
  remotePairAnswer(ok: boolean): void
  /** Von Hand verbinden (`host:port`). */
  remoteConnect(address: string): void
  remoteUnpair(deviceId: string): void
  /** Tab eines anderen Geräts öffnen oder die Art des Zugriffs wechseln. */
  remoteOpen(remoteId: string, mode: RemoteMode, cols: number, rows: number): void
  remoteClose(remoteId: string): void
  /** Zuschauer eines eigenen Tabs trennen. */
  remoteKick(tabId: string): void
  remoteClearError(): void
  /** Geräte-Ansicht offen: nur dann nimmt dieses Gerät Kopplungen von anderen an. */
  remotePairable(on: boolean): void
  /** Vor dem Übernehmen: Stand beider Seiten für die Rückfrage. */
  remoteTakeOverPlan(remoteId: string): Promise<TakeOverPlan>
  /** Session (und auf Wunsch den Code-Stand) holen und als Tab fortsetzen. */
  remoteTakeOver(remoteId: string, withCode: boolean): Promise<TakeOverResult>
  /** Ein anderes Gerät steuert einen eigenen Tab: dessen Größe gilt (null = wieder die eigene). */
  onRemoteSize(cb: (tabId: string, size: TermSize | null) => void): () => void
  /** Kontextmenüs, deren Einträge Main kennt. */
  showTabMenu(id: string): void
  showGroupMenu(id: string): void
  setSidebarWidth(width: number): void
  removeHistory(sessionId: string): void
  openExternal(url: string): void
  /** Lokaler Pfad einer hereingezogenen Datei ('' wenn keiner, z. B. Bild aus dem Browser). */
  pathForFile(file: File): string

  // Editor-Sicht (Pfade relativ zum Projektordner der Gruppe)
  filesList(groupId: string): Promise<FileListing>
  filesRead(groupId: string, rel: string): Promise<FileReadResult>
  /** Bilddatei zum Anzeigen (`head`: Stand des letzten Commits); null = kein Bildformat, nicht lesbar oder zu groß. */
  filesImage(groupId: string, rel: string, head?: boolean): Promise<ImageFile | null>
  /** Bytes einer PDF-Datei zum Anzeigen; null = keine PDF, nicht lesbar oder zu groß. */
  filesPdf(groupId: string, rel: string, head?: boolean): Promise<Uint8Array | null>
  /** Ganzes Projekt prüfen (TypeScript). */
  projectCheck(groupId: string): Promise<ProjectCheck>
  filesWrite(groupId: string, rel: string, content: string, opts: FileWriteOptions): Promise<FileWriteResult>
  /** Neue leere Datei bzw. neuen Ordner anlegen (wirft, wenn es den Pfad schon gibt). */
  filesCreate(groupId: string, rel: string, kind: 'file' | 'dir'): Promise<void>
  /** Dateien und Ordner von außen (Finder) nach `dir` kopieren; ohne `mode` nur, wenn kein Name vergeben ist. */
  filesImport(groupId: string, dir: string, files: File[], mode?: FileImportMode): Promise<FileImportResult>
  /** Wie `filesImport`, mit den im Dateimanager kopierten Dateien (Linux; Main liest die Zwischenablage selbst). */
  filesImportCopied(groupId: string, dir: string, mode?: FileImportMode): Promise<FileImportResult>
  /** Umbenennen/Verschieben innerhalb des Projekts (wirft, wenn das Ziel existiert). */
  filesRename(groupId: string, from: string, to: string): Promise<void>
  /** In den Papierkorb. */
  filesTrash(groupId: string, rel: string): Promise<void>
  /** Mit dem Prettier des Projekts formatieren; null = kein Prettier im Projekt bzw. Datei ignoriert. */
  filesFormat(groupId: string, rel: string, content: string): Promise<string | null>
  filesEditorConfig(groupId: string, rel: string): Promise<EditorConfig>
  /** Diktat für einen Tab starten; Ereignisse über `onDictation`. `locale` z. B. de-DE. */
  dictationStart(tabId: string, locale: string): void
  /** Aufnahme beenden, das Ergebnis kommt als `final`. */
  dictationStop(): void
  dictationCancel(): void
  onDictation(cb: (e: DictationEvent) => void): () => void
  /** Language Server der Gruppe starten (lädt jdtls beim ersten Mal). `client` = Kennung dieses Fensters. */
  lspStart(groupId: string, lang: LspLang, client: string): Promise<LspStartResult>
  /** JSON-RPC-Nachricht an den Server. */
  lspSend(groupId: string, lang: LspLang, msg: unknown): void
  lspStop(groupId: string, lang: LspLang): void
  /** Ist der Server schon heruntergeladen/installiert (dann startet er ohne Rückfrage)? */
  lspInstalled(lang: LspLang, groupId?: string): Promise<boolean>
  onLspMessage(cb: (groupId: string, lang: LspLang, msg: unknown) => void): () => void
  onLspStatus(cb: (s: LspStatus) => void): () => void
  /** Debugger: mit dem Debug-Server des Sprachservers verbinden (nur 127.0.0.1). */
  debugConnect(id: string, port: number, groupId?: string): Promise<boolean>
  debugSend(id: string, msg: unknown): void
  debugClose(id: string): void
  onDebugMessage(cb: (id: string, msg: unknown) => void): () => void
  onDebugClosed(cb: (id: string) => void): () => void
  filesWatch(groupId: string): void
  filesUnwatch(groupId: string): void
  onFilesChanged(cb: (e: FilesChanged) => void): () => void
  filesSearch(groupId: string, opts: SearchOptions): Promise<SearchResult>
  gitStatus(groupId: string): Promise<Record<string, GitMark>>
  /** Inhalt der Datei in HEAD; null, wenn sie dort nicht existiert. */
  gitHead(groupId: string, rel: string): Promise<string | null>
  /** Builder des Projekts (Scripts-Panel). */
  projectBuilders(groupId: string): Promise<BuildTool[]>
  /** Aufgabe eines Builders als neuen Tab der Gruppe starten; liefert die Tab-ID. */
  runTask(groupId: string, toolId: string, task: string): Promise<string | null>
  /** Test aus dem Editor starten (Terminal der Gruppe); id des Terminals, null ohne bekanntes Testwerkzeug. */
  runTest(groupId: string, rel: string, run: TestRun): Promise<string | null>
  /** Annotieren: je Zeile Commit und Autor (gespeicherter Stand); null außerhalb von git. */
  gitBlame(groupId: string, rel: string): Promise<BlameLine[] | null>
  /** Commits, die die Datei geändert haben. */
  gitFileLog(groupId: string, rel: string): Promise<FileCommit[]>
  /** Datei in einer Revision (`repoPath` = Pfad im Repo aus dem Verlauf, sonst `rel`). */
  gitFileAt(groupId: string, rel: string, rev: string, repoPath?: string | null): Promise<string | null>
  gitBranches(groupId: string): Promise<string[]>
  /** Lokaler Verlauf einer Datei (neueste zuerst). */
  historyList(groupId: string, rel: string): Promise<LocalVersion[]>
  historyRead(groupId: string, rel: string, id: string): Promise<string | null>
  /** Stand merken, bevor er im Editor ersetzt wird (z. B. von Claude auf der Platte geändert). */
  historyRecord(groupId: string, rel: string, content: string, reason: LocalVersion['reason']): Promise<void>
  revealFile(groupId: string, rel: string): void
  /** Ungespeicherte Dateien je Gruppe (für Rückfragen beim Schließen, Beenden, Gruppe auflösen). */
  setUnsaved(counts: Record<string, number>): void
  /** Main bittet, ungespeicherte Dateien zu speichern (groupId null = alle); Antwort über `saveAllDone`. */
  onSaveAll(cb: (req: { id: number; groupId: string | null }) => void): () => void
  saveAllDone(id: number, ok: boolean): void

  // Git-Ansicht (wd = absoluter Pfad eines Arbeitsordners aus gitOverview)
  gitOverview(groupId: string, wd?: string | null): Promise<GitOverview>
  gitChanges(groupId: string, wd: string): Promise<GitChanges>
  gitListExtras(
    groupId: string,
    wd: string,
    want: { modules: boolean; ignored: boolean },
  ): Promise<GitListExtras>
  /** Commits von `ref` (Branch-Name oder HEAD des Arbeitsordners). */
  gitLog(groupId: string, wd: string, opts: GitLogOptions): Promise<GitLog>
  gitCommitDetail(groupId: string, wd: string, hash: string): Promise<GitCommitDetail>
  /** Blöcke einer geänderten Datei: `staged` = Index gegen HEAD, sonst Arbeitsordner gegen Index. */
  gitHunks(groupId: string, wd: string, path: string, staged: boolean): Promise<GitHunk[]>
  gitDiff(groupId: string, spec: GitDiffSpec): Promise<GitDiff>
  gitMergePreview(groupId: string, wd: string, source: string): Promise<GitMergePreview>
  gitAction(groupId: string, action: GitAction): Promise<GitResult>

  // Zeiterfassung
  timeBlocks(q: TimeQuery): Promise<TimeBlock[]>
  timeEdit(id: string, edit: TimeBlockEdit): Promise<void>
  timeAddManual(entry: ManualEntryInput): Promise<string>
  timeRemoveManual(id: string): Promise<void>
  /** Fragt nach dem Ordner und schreibt die Datei; liefert ihren Pfad, null = abgebrochen. */
  timeExport(q: TimeExportQuery): Promise<string | null>
  /** Neue Aktivität oder Texte – sichtbare Zeiträume neu laden. */
  onTimeChanged(cb: () => void): () => void

  /** Stil oder Akzentfarbe geändert (Hauptfenster und Toasts). */
  onLook(cb: (look: LookSettings) => void): () => void
  /** Nur Toast-Fenster: aktuellen Stil holen. */
  getLook(): Promise<LookSettings>
  /** Erster Start: Erscheinungsbild wählen (sofort sichtbar); `done` schließt die Auswahl dauerhaft. */
  chooseLook(appearance: 'light' | 'dark', done: boolean): void
  setProjectBar(patch: Partial<ProjectBarSettings>): void
  /** Vollbild an/aus (macOS blendet dann die Fensterknöpfe aus, der Platz dafür entfällt). */
  onFullScreen(cb: (on: boolean) => void): () => void

  // Plugins (siehe `plugins.ts`)
  pluginsState(): Promise<PluginsState>
  onPlugins(cb: (state: PluginsState) => void): () => void
  pluginViewLoad(key: PluginViewKey, req: LoadRequest): Promise<ViewModel>
  pluginViewAction(key: PluginViewKey, req: ActionRequest): Promise<void>
  /** Ein Plugin bittet, seine Ansicht neu zu laden. */
  onPluginViewRefresh(cb: (key: PluginViewKey) => void): () => void
  /** Fehler zeigt der Main als Dialog. */
  pluginCommand(pluginId: string, id: string, groupId: string | null): Promise<void>
  /** Fragt vor dem Einschalten nach neuen Rechten. */
  pluginSetEnabled(id: string, on: boolean): Promise<void>
  pluginSetSetting(id: string, key: string, value: string | number | boolean | null): Promise<void>
  pluginRemove(id: string): Promise<void>
  pluginReload(id: string): Promise<void>
  pluginLog(id: string): Promise<string[]>
  pluginAddFolder(): Promise<void>
  /** Aus dem neuesten GitHub-Release von `owner/repo`; fragt vorher nach den Rechten. */
  pluginInstall(repo: string): Promise<void>
  pluginUpdate(id: string): Promise<void>
  pluginWebviewPost(key: PluginViewKey, data: unknown, groupId: string | null): void
  /** `groupId` undefined = an alle offenen Instanzen der Ansicht. */
  onPluginWebviewMessage(
    cb: (key: PluginViewKey, data: unknown, groupId: string | null | undefined) => void,
  ): () => void
  /** Eingebettete Website an dieser Fläche zeigen (null = ausblenden); false = es fehlt eine Einstellung. */
  pluginUrlShow(key: PluginViewKey, groupId: string | null, bounds: ViewBounds | null): Promise<boolean>
  pluginUrlNavigate(
    key: PluginViewKey,
    groupId: string | null,
    what: 'back' | 'reload' | 'home' | 'external',
  ): void
  onPluginUrlState(cb: (s: UrlViewState) => void): () => void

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
  pinLink: 'tab:pin-link',
  unpinLink: 'tab:unpin-link',
  browserOpen: 'browser:open',
  browserShow: 'browser:show',
  browserNavigate: 'browser:navigate',
  browserState: 'browser:state',
  setActiveTab: 'tab:active',
  moveTab: 'tab:move',
  toggleSection: 'section:toggle',
  renameSection: 'section:rename',
  sectionMenu: 'menu:section',
  createGroup: 'group:create',
  createRemoteGroup: 'group:create-remote',
  createDevContainerGroup: 'group:create-devcontainer',
  renameGroup: 'group:rename',
  updateGroup: 'group:update',
  projectLogo: 'group:logo',
  updateState: 'update:state',
  updateChanged: 'update:changed',
  installUpdate: 'update:install',
  runs: 'run:states',
  runsChanged: 'run:changed',
  runAction: 'run:action',
  runSuggestions: 'run:suggestions',
  runReport: 'run:report',
  previewShow: 'preview:show',
  previewCloseTools: 'preview:close-tools',
  previewNavigate: 'preview:navigate',
  previewState: 'preview:state',
  previewScreenshot: 'preview:screenshot',
  syncState: 'sync:state',
  syncChanged: 'sync:changed',
  syncCreate: 'sync:create',
  syncJoin: 'sync:join',
  syncCode: 'sync:code',
  syncLeave: 'sync:leave',
  syncTake: 'sync:take',
  syncNow: 'sync:now',
  syncLocate: 'sync:locate',
  syncLocal: 'sync:local',
  remoteState: 'remote:state',
  remoteChanged: 'remote:changed',
  remoteSet: 'remote:set',
  remotePair: 'remote:pair',
  remotePairAnswer: 'remote:pair-answer',
  remoteConnect: 'remote:connect',
  remoteUnpair: 'remote:unpair',
  remoteOpen: 'remote:open',
  remoteClose: 'remote:close',
  remoteKick: 'remote:kick',
  remoteClearError: 'remote:clear-error',
  remotePairable: 'remote:pairable',
  remoteTakeOverPlan: 'remote:take-plan',
  remoteTakeOver: 'remote:take',
  remoteSize: 'remote:size',
  pickProjectLogo: 'group:pick-logo',
  toggleGroup: 'group:toggle',
  moveGroup: 'group:move',
  tabMenu: 'menu:tab',
  groupMenu: 'menu:group',
  setSidebarWidth: 'ui:sidebar-width',
  removeHistory: 'history:remove',
  openExternal: 'shell:open-external',
  filesList: 'files:list',
  filesRead: 'files:read',
  filesImage: 'files:image',
  filesPdf: 'files:pdf',
  projectCheck: 'files:check',
  dialogOpen: 'dialog:open',
  dialogClose: 'dialog:close',
  dialogShown: 'dialog:shown',
  dialogDone: 'dialog:done',
  hostRetry: 'host:retry',
  hostContainers: 'host:containers',
  browseStart: 'dialog:browse-start',
  browseDir: 'dialog:browse-dir',
  browseCreate: 'dialog:browse-create',
  browseNative: 'dialog:browse-native',
  filesWrite: 'files:write',
  filesCreate: 'files:create',
  filesImport: 'files:import',
  filesImportCopied: 'files:import-copied',
  filesRename: 'files:rename',
  filesTrash: 'files:trash',
  filesFormat: 'files:format',
  filesEditorConfig: 'files:editorconfig',
  dictationStart: 'dictation:start',
  dictationStop: 'dictation:stop',
  dictationCancel: 'dictation:cancel',
  dictation: 'dictation:event',
  lspStart: 'lsp:start',
  lspSend: 'lsp:send',
  lspStop: 'lsp:stop',
  lspInstalled: 'lsp:installed',
  lspMessage: 'lsp:message',
  lspStatus: 'lsp:status',
  debugConnect: 'debug:connect',
  debugSend: 'debug:send',
  debugClose: 'debug:close',
  debugMessage: 'debug:message',
  debugClosed: 'debug:closed',
  saveAll: 'files:save-all',
  saveAllDone: 'files:save-all-done',
  filesWatch: 'files:watch',
  filesUnwatch: 'files:unwatch',
  filesChanged: 'files:changed',
  filesSearch: 'files:search',
  gitStatus: 'files:git-status',
  gitHead: 'files:git-head',
  projectBuilders: 'files:builders',
  runTask: 'files:run-task',
  runTest: 'files:run-test',
  gitBlame: 'files:git-blame',
  gitFileLog: 'files:git-file-log',
  gitFileAt: 'files:git-file-at',
  gitBranches: 'files:git-branches',
  historyList: 'files:history-list',
  historyRead: 'files:history-read',
  historyRecord: 'files:history-record',
  revealFile: 'files:reveal',
  setUnsaved: 'files:unsaved',
  gitOverview: 'git:overview',
  gitChanges: 'git:changes',
  gitListExtras: 'git:list-extras',
  gitLog: 'git:log',
  gitCommitDetail: 'git:commit-detail',
  gitHunks: 'git:hunks',
  gitDiff: 'git:diff',
  gitMergePreview: 'git:merge-preview',
  gitAction: 'git:action',
  timeBlocks: 'time:blocks',
  timeEdit: 'time:edit',
  timeAddManual: 'time:add-manual',
  timeRemoveManual: 'time:remove-manual',
  timeExport: 'time:export',
  timeChanged: 'time:changed',
  pluginsState: 'plugins:state',
  pluginsChanged: 'plugins:changed',
  pluginViewLoad: 'plugins:view-load',
  pluginViewAction: 'plugins:view-action',
  pluginViewRefresh: 'plugins:view-refresh',
  pluginCommand: 'plugins:command',
  pluginSetEnabled: 'plugins:set-enabled',
  pluginSetSetting: 'plugins:set-setting',
  pluginRemove: 'plugins:remove',
  pluginReload: 'plugins:reload',
  pluginLog: 'plugins:log',
  pluginAddFolder: 'plugins:add-folder',
  pluginInstall: 'plugins:install',
  pluginUpdate: 'plugins:update',
  pluginWebviewPost: 'plugins:webview-post',
  pluginWebviewMessage: 'plugins:webview-message',
  pluginUrlShow: 'plugins:url-show',
  pluginUrlNavigate: 'plugins:url-navigate',
  pluginUrlState: 'plugins:url-state',
  toasts: 'toast:list',
  toastClick: 'toast:click',
  toastDismiss: 'toast:dismiss',
  toastReady: 'toast:ready',
  look: 'ui:look',
  getLook: 'ui:get-look',
  chooseLook: 'ui:choose-look',
  setProjectBar: 'ui:set-project-bar',
  fullScreen: 'ui:full-screen',
} as const
