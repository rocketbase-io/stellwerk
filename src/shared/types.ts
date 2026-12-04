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
}

export interface TabState {
  id: string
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
  tabs: TabState[]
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

export interface InitialState {
  app: AppState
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
  | { type: 'copy' }
  | { type: 'select-all' }
  | { type: 'clear' }
  | { type: 'font-size'; delta: number }

export interface CreateTabOptions {
  cwd?: string
  resumeSessionId?: string
}

export interface PitstopApi {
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
  moveTab(id: string, toIndex: number): void
  setSidebarWidth(width: number): void
  removeHistory(sessionId: string): void
  openExternal(url: string): void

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
  setSidebarWidth: 'ui:sidebar-width',
  removeHistory: 'history:remove',
  openExternal: 'shell:open-external',
  toasts: 'toast:list',
  toastClick: 'toast:click',
  toastDismiss: 'toast:dismiss',
  toastReady: 'toast:ready',
} as const
