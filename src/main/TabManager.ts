import { randomUUID } from 'node:crypto'
import { existsSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { PtyManager, type PtyLaunch } from './pty/PtyManager'
import { resumeCommand } from './pty/env'
import { descendants, readProcTable } from './inspect/ProcessTree'
import { Inspector, type TabInspection, type TabProbe } from './inspect/Inspector'
import { findConflicts } from './conflicts'
import type { Remote } from './host/rpc'
import type { HostApi } from './host/services'
import { hostKey, hostLabel, sameHost, type HostRef, type HostState } from '@shared/host'
import { normalizePins, pruneStore, type Store } from './store'
import { t as i18nT } from '@shared/i18n'
import { folderName, tabName } from '@shared/names'
import { isAbsPath, isUnder, pathKey } from '@shared/paths'
import { cleanEmoji, cleanInitials, cleanLogoPath, isProjectColor, pickProjectColor } from '@shared/project'
import { INITIAL_PTY_SIZE, isProjectMarkKind } from '@shared/types'
import { cleanRuns } from '@shared/run'
import type {
  AppState,
  ClaudeInfo,
  CreateTabOptions,
  FileConflict,
  FileEdit,
  GroupPatch,
  GitInfo,
  PinnedLink,
  ResumeEntry,
  TabGroup,
  TabSection,
  TabState,
  ToastKind,
  ToolKind,
} from '@shared/types'

const HISTORY_MAX = 30
/** Geänderte Dateien je Session im Zustand: höchstens so viele, nicht älter als 12 h. */
const EDITS_MAX = 40
const EDITS_MAX_AGE_MS = 12 * 3600_000
const RESUME_TIMEOUT_MS = 60_000
const POLL_MS = 1500
/** So lange muss Claude gearbeitet haben, damit „fertig“ gemeldet wird. */
const DONE_MIN_BUSY_MS = 3000
/** Antwortet ein Host so lange nicht, wartet der Poll nicht länger auf ihn. */
const HOST_POLL_TIMEOUT_MS = 4000
/** Endet das Terminal eines Hosts so schnell mit einem Fehler, kam die Verbindung nicht zustande. */
const FAILED_START_MS = 5000
/** So lange nach dem Ende eines Terminals zeigt sich, ob auch die Verbindung zum Host weg ist. */
const LOST_CHECK_MS = 2000

/** Was der TabManager von den Hosts entfernter Projekte braucht (`host/HostManager.ts`). */
export interface TabHosts {
  /** Dienste des Hosts, wenn die Verbindung steht. */
  ready(host: HostRef): Remote<HostApi> | null
  /** Verbindung im Hintergrund aufbauen. */
  connect(host: HostRef): void
  /** Befehl, der ein Terminal im Ordner `cwd` des Hosts öffnet. */
  terminal(host: HostRef, tabId: string, cwd: string): PtyLaunch
  /**
   * Terminal, das auf dem Host weiterläuft (`agent/keeper.ts`): öffnen oder, gibt es `id` dort schon, wieder
   * anhängen. null = der Host kann das nicht, dann nimmt der Tab `terminal()`.
   */
  openPty(
    host: HostRef,
    id: string,
    cwd: string,
    cols: number,
    rows: number,
  ): Promise<{ fresh: boolean; replay: string } | null>
  writePty(host: HostRef, id: string, data: string): void
  resizePty(host: HostRef, id: string, cols: number, rows: number): void
  killPty(host: HostRef, id: string): void
  /** Der Nutzer will verbinden (↩ im Tab): Anmeldung anbieten, wenn der Host eine braucht. */
  login(host: HostRef): void
  states(): HostState[]
}

const NO_HOSTS: TabHosts = {
  ready: () => null,
  connect: () => {},
  terminal: () => {
    throw new Error('no hosts')
  },
  openPty: async () => null,
  writePty: () => {},
  resizePty: () => {},
  killPty: () => {},
  login: () => {},
  states: () => [],
}

const cloneGroup = (g: TabGroup): TabGroup => ({ ...g, sections: g.sections.map((x) => ({ ...x })) })

interface RuntimeTab {
  id: string
  groupId: string | null
  sectionId: string | null
  cwd: string
  customName: string | null
  sessionId: string | null
  process: string
  tool: ToolKind
  git: GitInfo | null
  claude: ClaudeInfo | null
  pendingResume: string | null
  pendingSince: number
  /** Claude lief in diesem Tab seit App-Start mindestens einmal. */
  claudeSeen: boolean
  /** Letzter beobachteter Claude-Status (für Übergänge). */
  lastStatus: string | null
  busySince: number
  unseen: ToastKind | null
  conflicts: FileConflict[]
  pins: PinnedLink[]
  /** Stand des Transcripts der laufenden Session (Titel, geänderte Dateien). */
  transcript: TabInspection['claude']
  /** Terminal eines Hosts ist weg (Verbindung getrennt): ↩ verbindet neu. */
  disconnected: boolean
  /** Das Terminal führt der Host (`openPty`), nicht ein lokales pty. */
  hostPty: boolean
  /** Wartet auf die Verbindung zum Host, um sein Terminal zu öffnen. */
  waiting: boolean
  opening: boolean
  /** Das nächste Ende des lokalen ptys gilt nicht dem Tab (er zieht gerade auf einen anderen Host um). */
  ignoreExit: boolean
  /** Befehl, der nach dem Start der Shell auf dem Host getippt wird. */
  start: string | null
  startTimer: NodeJS.Timeout | null
  cols: number
  rows: number
}

export interface ClaudeEvent {
  kind: ToastKind
  tabId: string
  name: string
  cwd: string
  branch: string | null
  /** Bei „fertig“: Arbeitsdauer in ms. */
  busyMs: number
  waitingFor: string | null
}

export interface TabManagerEvents {
  onState(state: AppState): void
  onHistory(history: ResumeEntry[]): void
  onPtyData(id: string, data: string): void
  /** Claude ist fertig oder wartet auf den Nutzer. Rückgabe true = Nutzer sieht den Tab gerade. */
  onClaudeEvent(e: ClaudeEvent): boolean
}

/** Angaben eines Projekts, die über den Sync kommen (geprüft in `sync/doc.ts`). */
export type SyncedGroup = Pick<
  TabGroup,
  'name' | 'description' | 'mark' | 'emoji' | 'initials' | 'logo' | 'watermark' | 'runs'
> & { color: string | null; sections: { id: string; name: string }[] }

export interface SyncedTab {
  id: string
  groupId: string | null
  sectionId: string | null
  cwd: string
  name: string | null
  session: string | null
  sessionName: string | null
  pins: PinnedLink[]
  /** Die Session ist drüben weitergelaufen: hier neu starten, wenn sie schon offen ist. */
  restart: boolean
}

export class TabManager {
  /** Immer in Anzeigereihenfolge, siehe `order()`. */
  private tabs: RuntimeTab[] = []
  private groups: TabGroup[] = []
  private activeId: string | null = null
  private quitting = false
  private timer: NodeJS.Timeout | null = null
  private ticking = false
  private lastState = ''
  private lastHistory = ''
  private readonly pty: PtyManager
  private readonly inspector = new Inspector()
  /** Letzter Commit je Datei (nur für Konfliktkandidaten), kurz gemerkt. */
  private readonly commitAt = new Map<string, { at: number; value: number }>()

  constructor(
    private store: Store,
    dataDir: string,
    private events: TabManagerEvents,
    private hosts: TabHosts = NO_HOSTS,
  ) {
    this.pty = new PtyManager(
      {
        onData: (id, data) => this.events.onPtyData(id, data),
        onExit: (id, code, ranMs) => this.handleExit(id, code, ranMs),
      },
      dataDir,
    )
  }

  // ---------- Lebenszyklus ----------

  restore(): void {
    this.groups = this.store.data.groups.map(cloneGroup)
    const saved = this.store.data.tabs
    for (const t of saved) {
      const remote = Boolean(this.group(t.groupId)?.host)
      const tab = this.makeTab(t.id, remote ? t.cwd : this.validCwd(t.cwd), t.customName)
      tab.groupId = t.groupId
      tab.sectionId = t.sectionId
      tab.sessionId = t.sessionId
      tab.pins = t.pins
      this.tabs.push(tab)
      this.spawn(tab, t.sessionId)
    }
    this.order()
    if (this.tabs.length === 0) this.create()
    const active = this.store.data.activeTabId
    this.activeId = this.tabs.some((t) => t.id === active) ? active : this.tabs[0].id
    this.changed()
    this.timer = setInterval(() => void this.tick(), POLL_MS)
    void this.tick()
  }

  /** Beim Beenden: Zustand sichern, Sessions bleiben für den nächsten Start gemerkt. */
  /** Speichert und beendet alle Shells; erfüllt sich, wenn sie weg sind (siehe `PtyManager.killAll`). */
  shutdown(): Promise<void> {
    this.quitting = true
    if (this.timer) clearInterval(this.timer)
    this.syncStore()
    this.store.flush()
    return this.pty.killAll()
  }

  // ---------- Aktionen aus dem Renderer ----------

  create(opts: CreateTabOptions = {}): string {
    const active = this.tabs.find((t) => t.id === this.activeId)
    // Eine Session von einem Host lässt sich nur dort fortsetzen: in ein Projekt dieses Hosts.
    const from = opts.resumeSessionId
      ? this.store.data.history.find((h) => h.sessionId === opts.resumeSessionId)
      : undefined
    if (from?.host && !sameHost(this.group(opts.groupId ?? active?.groupId ?? null)?.host, from.host)) {
      const fits = this.groups.filter((g) => sameHost(g.host, from.host))
      const home = fits.find((g) => from.cwd === g.cwd || from.cwd.startsWith(`${g.cwd}/`)) ?? fits[0]
      if (home) opts = { ...opts, groupId: home.id, cwd: opts.cwd ?? from.cwd }
    }
    const inherit = opts.groupId === undefined
    const group = this.group(inherit ? (active?.groupId ?? null) : opts.groupId!)
    // In eine bestimmte Gruppe: Projektordner, ans Ende der Gruppe. Sonst wie bisher neben den aktiven Tab.
    const base = inherit ? active?.cwd : group?.cwd
    const cwd = group?.host ? (opts.cwd ?? base ?? group.cwd) : this.validCwd(opts.cwd ?? base ?? homedir())
    const tab = this.makeTab(randomUUID(), cwd, opts.name?.trim() || null)
    tab.groupId = group?.id ?? null
    // Neben dem aktiven Tab: dessen Untergruppe übernehmen; sonst die angegebene (order() prüft sie).
    tab.sectionId = inherit ? (active?.sectionId ?? null) : (opts.sectionId ?? null)
    const at = inherit && active ? this.tabs.indexOf(active) + 1 : this.tabs.length
    this.tabs.splice(at, 0, tab)
    this.order()
    if (opts.resumeSessionId) {
      tab.sessionId = opts.resumeSessionId
      this.store.update((d) => {
        d.history = d.history.filter((h) => h.sessionId !== opts.resumeSessionId)
      })
    }
    this.spawn(tab, opts.resumeSessionId ?? null, opts.command, opts.forkSession === true)
    if (opts.activate !== false || !this.activeId) this.activeId = tab.id
    this.changed()
    return tab.id
  }

  close(id: string): void {
    const tab = this.tabs.find((t) => t.id === id)
    if (!tab) return
    const host = this.hostOf(tab)
    // Auch ohne Verbindung: das Terminal läuft auf dem Host womöglich noch und soll dort enden.
    if (host) this.hosts.killPty(host, id)
    tab.hostPty = false
    this.pty.kill(id)
    this.remove(tab)
  }

  rename(id: string, name: string | null): void {
    const tab = this.tabs.find((t) => t.id === id)
    if (!tab) return
    const clean = name?.trim() || null
    const sid = tab.claude?.sessionId ?? tab.pendingResume
    if (sid) {
      this.store.update((d) => {
        if (clean) d.sessionNames[sid] = clean
        else delete d.sessionNames[sid]
      })
    } else {
      tab.customName = clean
    }
    this.changed()
  }

  /** Link am Tab anheften; gleiche Adresse → nur den Titel übernehmen. */
  pin(id: string, url: string, title: string): void {
    const tab = this.tabs.find((t) => t.id === id)
    if (!tab) return
    // Bereits angeheftet: Platz behalten, nur den Titel übernehmen.
    const known = tab.pins.some((p) => p.url === url)
    const pins = known
      ? tab.pins.map((p) => (p.url === url ? { url, title } : p))
      : [...tab.pins, { url, title }]
    tab.pins = normalizePins(pins)
    this.syncStore()
    this.changed()
  }

  /** Titel eines angehefteten Links nachziehen (z. B. nach der Anmeldung); fügt nichts hinzu. */
  retitlePin(id: string, url: string, title: string): void {
    const tab = this.tabs.find((t) => t.id === id)
    const pin = tab?.pins.find((p) => p.url === url)
    if (!tab || !pin || pin.title === title) return
    this.pin(id, url, title)
  }

  unpin(id: string, url: string): void {
    const tab = this.tabs.find((t) => t.id === id)
    if (!tab || !tab.pins.some((p) => p.url === url)) return
    tab.pins = tab.pins.filter((p) => p.url !== url)
    this.syncStore()
    this.changed()
  }

  setActive(id: string): void {
    const tab = this.tabs.find((t) => t.id === id)
    if (!tab || (this.activeId === id && !tab.unseen)) return
    this.activeId = id
    tab.unseen = null
    this.changed()
  }

  /** Fenster hat den Fokus bekommen: der aktive Tab gilt als gesehen. */
  markActiveSeen(): void {
    const tab = this.tabs.find((t) => t.id === this.activeId)
    if (tab?.unseen) {
      tab.unseen = null
      this.emit()
    }
  }

  move(id: string, toIndex: number, groupId: string | null, sectionId: string | null = null): void {
    const from = this.tabs.findIndex((t) => t.id === id)
    if (from < 0 || !this.mayJoin(this.tabs[from], groupId)) return
    const [tab] = this.tabs.splice(from, 1)
    tab.groupId = this.group(groupId)?.id ?? null
    tab.sectionId = sectionId
    this.tabs.splice(Math.max(0, Math.min(toIndex, this.tabs.length)), 0, tab)
    this.order()
    this.changed()
  }

  // ---------- Gruppen ----------

  /** Legt eine Gruppe für den Projektordner an und startet darin ein Terminal. */
  createGroup(cwd: string, name?: string, host?: HostRef, devcontainer?: string): string {
    const group: TabGroup = {
      id: randomUUID(),
      // Auf einem Host zählt dessen Home nicht: der letzte Teil des Pfads reicht.
      name: name?.trim() || (host ? cwd.slice(cwd.lastIndexOf('/') + 1) || cwd : folderName(cwd, homedir())),
      cwd,
      collapsed: false,
      description: '',
      sections: [],
      ...this.newMark(),
      ...(host ? { host } : {}),
      ...(host && devcontainer ? { devcontainer } : {}),
    }
    this.groups.push(group)
    this.create({ groupId: group.id })
    return group.id
  }

  /**
   * Das Projekt liegt jetzt auf einem anderen Host (Dev Container neu gebaut: neue Kennung). Die Terminals des alten
   * gibt es nicht mehr; jeder Tab bekommt ein neues und setzt seine Session fort.
   */
  rehost(groupId: string, host: HostRef, cwd: string): void {
    const g = this.group(groupId)
    if (!g?.host) return
    const members = this.tabs.filter((t) => t.groupId === groupId)
    for (const t of members) {
      t.hostPty = false
      t.waiting = false
      t.disconnected = false
      // Das Ende des alten Terminals schließt den Tab nicht: er bekommt gleich ein neues.
      if (this.pty.pid(t.id) !== null) {
        t.ignoreExit = true
        this.pty.kill(t.id)
      }
    }
    g.host = host
    g.cwd = cwd
    for (const t of members) {
      t.cwd = cwd
      this.events.onPtyData(t.id, '\x1bc')
      this.spawn(t, t.claude?.sessionId ?? t.sessionId)
    }
    this.changed()
  }

  /** Neue Gruppe aus einem bestehenden Tab (dessen Ordner wird Projektordner). */
  groupFromTab(tabId: string): void {
    const tab = this.tabs.find((t) => t.id === tabId)
    if (!tab || this.hostOf(tab)) return
    const group: TabGroup = {
      id: randomUUID(),
      name: folderName(tab.cwd, homedir()),
      cwd: tab.cwd,
      collapsed: false,
      description: '',
      sections: [],
      ...this.newMark(),
    }
    this.groups.push(group)
    tab.groupId = group.id
    tab.sectionId = null
    this.order()
    this.changed()
  }

  /** Tab ans Ende einer Gruppe (oder der Tabs ohne Gruppe) verschieben. */
  setTabGroup(tabId: string, groupId: string | null): void {
    const tab = this.tabs.find((t) => t.id === tabId)
    if (!tab || !this.mayJoin(tab, groupId)) return
    this.tabs.splice(this.tabs.indexOf(tab), 1)
    tab.groupId = this.group(groupId)?.id ?? null
    tab.sectionId = null
    this.tabs.push(tab)
    this.order()
    this.changed()
  }

  /** Tab in eine Untergruppe seiner Gruppe (null = direkt in die Gruppe), ans Ende. */
  setTabSection(tabId: string, sectionId: string | null): void {
    const tab = this.tabs.find((t) => t.id === tabId)
    if (!tab?.groupId) return
    this.tabs.splice(this.tabs.indexOf(tab), 1)
    tab.sectionId = sectionId
    this.tabs.push(tab)
    this.order()
    this.changed()
  }

  // ---------- Untergruppen ----------

  /** Neue Untergruppe am Ende der Gruppe; klappt die Gruppe auf. */
  createSection(groupId: string, name = i18nT('app:tabs.newSubgroup')): string | null {
    const g = this.group(groupId)
    if (!g) return null
    const section: TabSection = { id: randomUUID(), name, collapsed: false }
    g.sections.push(section)
    g.collapsed = false
    this.changed()
    return section.id
  }

  renameSection(groupId: string, sectionId: string, name: string): void {
    const sec = this.section(groupId, sectionId)
    const clean = name.trim()
    if (!sec || !clean || sec.name === clean) return
    sec.name = clean
    this.changed()
  }

  toggleSection(groupId: string, sectionId: string): void {
    const sec = this.section(groupId, sectionId)
    if (!sec) return
    sec.collapsed = !sec.collapsed
    this.changed()
  }

  moveSection(groupId: string, sectionId: string, delta: number): void {
    const g = this.group(groupId)
    if (!g) return
    const from = g.sections.findIndex((x) => x.id === sectionId)
    const to = from + delta
    if (from < 0 || to < 0 || to >= g.sections.length) return
    const [sec] = g.sections.splice(from, 1)
    g.sections.splice(to, 0, sec)
    this.order()
    this.changed()
  }

  /** Untergruppe auflösen: ihre Tabs bleiben in der Gruppe. */
  dissolveSection(groupId: string, sectionId: string): void {
    const g = this.group(groupId)
    if (!g) return
    g.sections = g.sections.filter((x) => x.id !== sectionId)
    this.order()
    this.changed()
  }

  sectionInfo(groupId: string, sectionId: string): { group: TabGroup; index: number } | null {
    const g = this.group(groupId)
    const index = g?.sections.findIndex((x) => x.id === sectionId) ?? -1
    return g && index >= 0 ? { group: g, index } : null
  }

  tabSection(tabId: string): { groupId: string | null; sectionId: string | null } | undefined {
    const t = this.tabs.find((x) => x.id === tabId)
    return t ? { groupId: t.groupId, sectionId: t.sectionId } : undefined
  }

  renameGroup(id: string, name: string): void {
    const g = this.group(id)
    const clean = name.trim()
    if (!g || !clean || g.name === clean) return
    g.name = clean
    this.changed()
  }

  updateGroup(id: string, patch: GroupPatch): void {
    const g = this.group(id)
    if (!g) return
    const name = patch.name?.trim()
    if (name) g.name = name
    if (typeof patch.description === 'string') g.description = patch.description.slice(0, 2000)
    if (isProjectColor(patch.color)) g.color = patch.color
    if (isProjectMarkKind(patch.mark)) g.mark = patch.mark
    if (patch.emoji !== undefined) g.emoji = cleanEmoji(patch.emoji)
    if (patch.initials !== undefined) g.initials = cleanInitials(patch.initials)
    if (patch.logo !== undefined) g.logo = cleanLogoPath(patch.logo)
    if (typeof patch.watermark === 'boolean') g.watermark = patch.watermark
    if (patch.runs !== undefined) g.runs = cleanRuns(patch.runs)
    this.changed()
  }

  /** Startwerte einer neuen Gruppe: noch wenig benutzte Farbe, Logo (sonst Kürzel aus dem Namen), keine Startprofile. */
  private newMark(): Pick<TabGroup, 'color' | 'mark' | 'emoji' | 'initials' | 'logo' | 'watermark' | 'runs'> {
    return {
      color: pickProjectColor(
        this.groups.map((g) => g.color),
        randomUUID(),
      ),
      mark: 'logo',
      emoji: '',
      initials: '',
      logo: '',
      watermark: false,
      runs: [],
    }
  }

  setGroupCwd(id: string, cwd: string): void {
    const g = this.group(id)
    if (!g) return
    g.cwd = cwd
    this.changed()
  }

  toggleGroup(id: string): void {
    const g = this.group(id)
    if (!g) return
    g.collapsed = !g.collapsed
    this.changed()
  }

  moveGroup(id: string, delta: number): void {
    const from = this.groups.findIndex((g) => g.id === id)
    const to = from + delta
    if (from < 0 || to < 0 || to >= this.groups.length) return
    const [g] = this.groups.splice(from, 1)
    this.groups.splice(to, 0, g)
    this.order()
    this.changed()
  }

  /** Per Drag & Drop: Gruppe vor die Gruppe an Position `toIndex` setzen (`toIndex` = Anzahl → ans Ende). */
  moveGroupTo(id: string, toIndex: number): void {
    const from = this.groups.findIndex((g) => g.id === id)
    if (from < 0) return
    const to = Math.max(0, Math.min(this.groups.length - 1, toIndex > from ? toIndex - 1 : toIndex))
    if (to === from) return
    const [g] = this.groups.splice(from, 1)
    this.groups.splice(to, 0, g)
    this.order()
    this.changed()
  }

  /** Gruppe auflösen: Terminals laufen weiter, nur ohne Gruppe. */
  dissolveGroup(id: string): void {
    const g = this.group(id)
    if (!g) return
    // Terminals eines Hosts gibt es nur in dessen Projekt.
    if (g.host) return this.closeGroup(id)
    for (const t of this.tabs) if (t.groupId === id) t.groupId = null
    this.groups = this.groups.filter((g) => g.id !== id)
    this.order()
    this.changed()
  }

  /** Gruppe löschen und alle ihre Terminals schließen (Claude-Sessions landen unter „Wiederaufnehmen“). */
  closeGroup(id: string): void {
    if (!this.group(id)) return
    const members = this.tabs.filter((t) => t.groupId === id)
    this.groups = this.groups.filter((g) => g.id !== id)
    for (const t of members) t.groupId = null
    for (const t of members) this.close(t.id)
    this.order()
    this.changed()
  }

  // ---------- Sync zwischen Geräten (`main/sync/`) ----------

  /** Projekt eines anderen Geräts anlegen oder angleichen; startet nichts. Eingeklappt bleibt Sache dieses Geräts. */
  syncGroup(id: string, cwd: string, p: SyncedGroup): void {
    let g = this.group(id)
    if (!g) {
      g = { id, cwd, collapsed: false, ...this.newMark(), name: p.name, description: '', sections: [] }
      this.groups.push(g)
    }
    const { sections, color, ...rest } = p
    Object.assign(g, rest, color ? { color } : {})
    const old = g.sections
    g.sections = sections.map((s) => ({
      ...s,
      collapsed: old.find((x) => x.id === s.id)?.collapsed ?? false,
    }))
    this.order()
    this.changed()
  }

  orderGroups(ids: readonly string[]): void {
    const at = (g: TabGroup): number => (ids.includes(g.id) ? ids.indexOf(g.id) : ids.length)
    this.groups.sort((a, b) => at(a) - at(b))
    this.order()
    this.changed()
  }

  /**
   * Tabs eines anderen Geräts hier weiterführen. Was schon offen ist, behält sein Terminal; `restart` startet es mit dem
   * neuen Stand seiner Session, `closed` schließt, was drüben geschlossen wurde – beides nur, wenn gerade nichts läuft.
   * `idle` kommt frisch aus `idleTabs()`. Liefert die Tabs, die deshalb unverändert blieben.
   */
  takeTabs(
    next: readonly SyncedTab[],
    closed: readonly string[],
    activeId: string | null,
    idle: ReadonlySet<string>,
  ): string[] {
    const kept: string[] = []
    const placed: RuntimeTab[] = []
    for (const n of next) {
      if (n.session && n.sessionName)
        this.store.update((d) => {
          d.sessionNames[n.session!] = n.sessionName!
        })
      let tab = this.tabs.find((t) => t.id === n.id)
      const isNew = !tab
      if (!tab) {
        tab = this.makeTab(n.id, this.validCwd(n.cwd), n.name)
        this.tabs.push(tab)
      }
      tab.groupId = this.group(n.groupId)?.id ?? null
      tab.sectionId = n.sectionId
      tab.customName = n.name
      tab.pins = n.pins
      placed.push(tab)
      if (isNew || (n.restart && idle.has(tab.id))) {
        if (!isNew) {
          // Lief hier inzwischen etwas anderes, bleibt es unter „Wiederaufnehmen“ erreichbar.
          const old = tab.claude?.sessionId ?? tab.sessionId
          if (old && old !== n.session) this.addHistory(tab, old)
          tab.cwd = this.validCwd(n.cwd)
          tab.claude = null
          tab.claudeSeen = false
          tab.lastStatus = null
        }
        tab.sessionId = n.session
        // Bildschirm leeren: das neue Terminal fängt von vorn an.
        if (!isNew) this.events.onPtyData(tab.id, '\x1bc')
        this.spawn(tab, n.session)
      } else if (n.restart) kept.push(tab.id)
    }
    this.tabs = [...placed, ...this.tabs.filter((t) => !placed.includes(t))]
    this.order()
    if (activeId && this.tabs.some((t) => t.id === activeId)) this.activeId = activeId
    this.changed()
    for (const id of closed) {
      const tab = this.tabs.find((t) => t.id === id)
      if (!tab) continue
      if (idle.has(id)) this.close(id)
      else kept.push(id)
    }
    return kept
  }

  /**
   * Tabs, in denen nichts läuft: Shell ohne Kindprozesse oder Claude, das auf die nächste Eingabe wartet und nichts im
   * Hintergrund ausführt. Im Zweifel gilt ein Tab als beschäftigt.
   */
  async idleTabs(): Promise<Set<string>> {
    const table = await readProcTable()
    const out = new Set<string>()
    for (const tab of table ? this.tabs : []) {
      const pid = this.pty.pid(tab.id)
      // Auf einem Host sieht man von hier nur ssh: im Zweifel beschäftigt.
      if (pid === null || this.hostOf(tab)) continue
      // Der Helfer mancher Prompts (Powerlevel10k) läuft immer mit.
      const below = descendants(table!, pid).filter((p) => !p.args.includes('gitstatusd'))
      // Claude startet Befehle über eine Shell mit seinem Abbild der Umgebung; MCP-Server laufen ohne.
      const working = below.some((p) => p.args.includes('shell-snapshots'))
      if (tab.claude ? tab.claude.status === 'idle' && !working : !below.length) out.add(tab.id)
      // Claude startet gerade erst mit einer gemerkten Session: ein Neustart setzt dieselbe fort.
      else if (tab.pendingResume && !working) out.add(tab.id)
    }
    return out
  }

  groupInfo(id: string): { group: TabGroup; tabCount: number } | null {
    const group = this.group(id)
    return group ? { group, tabCount: this.tabs.filter((t) => t.groupId === id).length } : null
  }

  groupList(): TabGroup[] {
    return this.groups
  }

  /** Prozess-ID der Shell eines Tabs. */
  shellPid(tabId: string): number | null {
    return this.pty.pid(tabId)
  }

  tabGroupId(tabId: string): string | null | undefined {
    return this.tabs.find((t) => t.id === tabId)?.groupId
  }

  write(id: string, data: string): void {
    const tab = this.tabs.find((t) => t.id === id)
    const host = tab ? this.hostOf(tab) : null
    if (tab && host && tab.hostPty) return this.hosts.writePty(host, id, data)
    if (tab && (tab.disconnected || tab.waiting)) {
      if (/[\r\n]/.test(data)) this.reconnect(tab)
      return
    }
    this.pty.write(id, data)
  }

  /** Ausgabe eines Terminals, das der Host führt. */
  hostPtyData(id: string, data: string): void {
    const tab = this.tabs.find((t) => t.id === id)
    if (!tab?.hostPty) return
    this.events.onPtyData(id, data)
    // Startbefehl erst tippen, wenn die Shell fertig ist: Ausgabe 300 ms ruhig (wie `PtyManager`).
    if (tab.start) this.typeSoon(tab, 300)
  }

  /** Das Terminal auf dem Host ist beendet (Shell verlassen): der Tab geht mit. */
  hostPtyExit(id: string): void {
    const tab = this.tabs.find((t) => t.id === id)
    if (!tab?.hostPty || this.quitting) return
    tab.hostPty = false
    this.remove(tab)
  }

  /**
   * Die Verbindung zu einem Host steht (wieder) oder ist weg. Terminals, die der Host führt, laufen dort weiter:
   * ohne Verbindung zeigen sie das an, mit ihr hängen sie sich von selbst wieder an.
   */
  hostChanged(host: HostRef, ready: boolean): void {
    for (const tab of this.tabs) {
      if (!sameHost(this.hostOf(tab), host)) continue
      if (ready) {
        if (!tab.waiting) continue
        // Ein Terminal über ssh/docker war mit der Verbindung weg: ein neues, das die Session fortsetzt.
        if (tab.disconnected) {
          tab.disconnected = false
          tab.waiting = false
          this.events.onPtyData(tab.id, '\r\n')
          this.spawn(tab, tab.sessionId)
        } else void this.openRemote(tab)
      } else if (tab.hostPty) {
        tab.hostPty = false
        tab.waiting = true
        this.events.onPtyData(
          tab.id,
          `\r\n\x1b[33m${i18nT('app:hosts.detached', { host: hostLabel(host) })}\x1b[0m\r\n`,
        )
      }
    }
    this.emit()
  }

  private typeSoon(tab: RuntimeTab, ms: number): void {
    if (tab.startTimer) clearTimeout(tab.startTimer)
    tab.startTimer = setTimeout(() => {
      tab.startTimer = null
      const host = this.hostOf(tab)
      const cmd = tab.start
      tab.start = null
      if (host && cmd && tab.hostPty) this.hosts.writePty(host, tab.id, `${cmd}\r`)
    }, ms)
  }

  /** Terminal eines Tabs auf seinem Host öffnen; ohne Verbindung wartet der Tab, bis sie steht. */
  private async openRemote(tab: RuntimeTab): Promise<void> {
    const host = this.hostOf(tab)
    if (!host || tab.opening || tab.hostPty) return
    if (!this.hosts.ready(host)) {
      if (!tab.waiting) {
        tab.waiting = true
        this.events.onPtyData(
          tab.id,
          `\x1b[2m${i18nT('app:hosts.connecting', { host: hostLabel(host) })}\x1b[0m\r\n`,
        )
      }
      return this.hosts.connect(host)
    }
    tab.opening = true
    try {
      const opened = await this.hosts.openPty(host, tab.id, tab.cwd, tab.cols, tab.rows)
      if (!this.tabs.includes(tab)) {
        if (opened) this.hosts.killPty(host, tab.id)
        return
      }
      tab.waiting = false
      tab.disconnected = false
      if (!opened) {
        // Der Host kann keine eigenen Terminals halten: eines über ssh, das mit der Verbindung endet.
        const start = tab.start ?? undefined
        tab.start = null
        this.pty.spawn(tab.id, homedir(), start, undefined, this.hosts.terminal(host, tab.id, tab.cwd))
        return
      }
      tab.hostPty = true
      // Bildschirm leeren und die bisherige Ausgabe zeigen: das Terminal lief vielleicht schon.
      this.events.onPtyData(tab.id, `\x1bc${opened.replay}`)
      // Lief es schon, läuft auch darin, was gestartet war (Claude): nichts erneut tippen.
      if (!opened.fresh) tab.start = null
      else if (tab.start) this.typeSoon(tab, 4000)
    } catch {
      tab.waiting = true
    } finally {
      tab.opening = false
      this.emit()
    }
  }

  /** Host eines Tabs: der seines Projekts. Tabs ohne Projekt laufen immer hier. */
  private hostOf(tab: RuntimeTab): HostRef | null {
    return this.group(tab.groupId)?.host ?? null
  }

  /** Ein Terminal bleibt auf seinem Rechner: es wechselt nur zwischen Projekten desselben Hosts. */
  private mayJoin(tab: RuntimeTab, groupId: string | null): boolean {
    return sameHost(this.hostOf(tab), this.group(groupId)?.host)
  }

  /** Zustand neu melden (die Verbindung zu einem Host hat sich geändert). */
  refresh(): void {
    this.emit()
  }

  /** Host eines Tabs für andere Teile des Hauptprozesses. */
  tabHost(tabId: string): HostRef | null {
    const tab = this.tabs.find((t) => t.id === tabId)
    return tab ? this.hostOf(tab) : null
  }

  private reconnect(tab: RuntimeTab): void {
    const host = this.hostOf(tab)
    if (!host) return
    this.hosts.login(host)
    // Ohne Verbindung geht es weiter, sobald sie steht (`hostChanged`).
    if (tab.waiting) return tab.disconnected ? undefined : void this.openRemote(tab)
    tab.disconnected = false
    this.events.onPtyData(tab.id, '\r\n')
    this.spawn(tab, tab.sessionId)
    this.changed()
  }

  resize(id: string, cols: number, rows: number): void {
    const tab = this.tabs.find((t) => t.id === id)
    const host = tab ? this.hostOf(tab) : null
    if (tab && host && cols >= 2 && rows >= 2) {
      tab.cols = Math.floor(cols)
      tab.rows = Math.floor(rows)
      if (tab.hostPty) return this.hosts.resizePty(host, id, tab.cols, tab.rows)
    }
    this.pty.resize(id, cols, rows)
  }

  removeHistory(sessionId: string): void {
    this.store.update((d) => {
      d.history = d.history.filter((h) => h.sessionId !== sessionId)
    })
    this.syncStore() // räumt den Namen der Session mit ab
    this.emitHistory()
  }

  get activeTabId(): string | null {
    return this.activeId
  }

  // ---------- Zustand ----------

  state(): AppState {
    const names = this.store.data.sessionNames
    return {
      activeTabId: this.activeId,
      hosts: this.hosts.states(),
      groups: this.groups.map(cloneGroup),
      tabs: this.tabs.map((t): TabState => ({
        id: t.id,
        groupId: t.groupId,
        sectionId: t.sectionId,
        customName: this.sessionKey(t) ? (names[this.sessionKey(t)!] ?? null) : t.customName,
        cwd: t.cwd,
        process: t.process,
        tool: t.tool,
        git: t.git,
        claude: t.claude,
        pendingResume: t.pendingResume,
        unseen: t.unseen,
        conflicts: t.conflicts,
        edits: this.recentEdits(t),
        pins: t.pins,
      })),
    }
  }

  /** Zuletzt von der Claude-Session des Tabs geänderte Dateien (für Markierungen im Editor). */
  private recentEdits(t: RuntimeTab): FileEdit[] {
    const edited = t.claude ? t.transcript?.edited : undefined
    if (!edited?.length) return []
    const since = Date.now() - EDITS_MAX_AGE_MS
    return edited
      .filter(([, at]) => at >= since)
      .sort((a, b) => b[1] - a[1])
      .slice(0, EDITS_MAX)
      .map(([file, at]) => ({ file, at }))
  }

  history(): ResumeEntry[] {
    const open = new Set(this.tabs.flatMap((t) => [t.sessionId, t.claude?.sessionId]).filter(Boolean))
    const names = this.store.data.sessionNames
    return this.store.data.history
      .filter((h) => !open.has(h.sessionId))
      .map((h) => ({ ...h, name: names[h.sessionId] ?? h.name }))
  }

  // ---------- intern ----------

  private group(id: string | null): TabGroup | undefined {
    return id ? this.groups.find((g) => g.id === id) : undefined
  }

  private section(groupId: string, sectionId: string): TabSection | undefined {
    return this.group(groupId)?.sections.find((x) => x.id === sectionId)
  }

  /**
   * Hält `tabs` in Anzeigereihenfolge (ohne Gruppe zuerst, dann nach Gruppen; in einer Gruppe erst
   * die Tabs ohne Untergruppe, dann je Untergruppe), damit Indizes für Kürzel und Verschieben im
   * Renderer und hier dasselbe meinen. Stabil: sonst bleibt die Reihenfolge erhalten. Verweise auf
   * gelöschte Gruppen und Untergruppen werden entfernt.
   */
  private order(): void {
    const rank = new Map(this.groups.map((g, i) => [g.id, i]))
    const secRank = new Map(this.groups.flatMap((g) => g.sections.map((x, i) => [`${g.id}/${x.id}`, i])))
    for (const t of this.tabs) {
      if (t.groupId && !rank.has(t.groupId)) t.groupId = null
      if (t.sectionId && !secRank.has(`${t.groupId}/${t.sectionId}`)) t.sectionId = null
    }
    const r = (t: RuntimeTab): number => (t.groupId ? rank.get(t.groupId)! : -1)
    const sr = (t: RuntimeTab): number => (t.sectionId ? secRank.get(`${t.groupId}/${t.sectionId}`)! : -1)
    this.tabs.sort((a, b) => r(a) - r(b) || sr(a) - sr(b))
  }

  private sessionKey(t: RuntimeTab): string | null {
    return t.claude?.sessionId ?? t.pendingResume
  }

  private makeTab(id: string, cwd: string, customName: string | null): RuntimeTab {
    return {
      id,
      groupId: null,
      sectionId: null,
      cwd,
      customName,
      sessionId: null,
      process: '',
      tool: 'none',
      git: null,
      claude: null,
      pendingResume: null,
      pendingSince: 0,
      claudeSeen: false,
      lastStatus: null,
      busySince: 0,
      unseen: null,
      conflicts: [],
      pins: [],
      transcript: null,
      disconnected: false,
      hostPty: false,
      waiting: false,
      opening: false,
      ignoreExit: false,
      start: null,
      startTimer: null,
      cols: INITIAL_PTY_SIZE.cols,
      rows: INITIAL_PTY_SIZE.rows,
    }
  }

  private spawn(tab: RuntimeTab, resumeId: string | null, command?: string, fork = false): void {
    const name = resumeId ? (this.store.data.sessionNames[resumeId] ?? null) : null
    if (resumeId) {
      tab.pendingResume = resumeId
      tab.pendingSince = Date.now()
    }
    const start = resumeId ? resumeCommand(resumeId, name, fork) : command
    const host = this.hostOf(tab)
    if (!host) return this.pty.spawn(tab.id, tab.cwd, start)
    tab.start = start ?? null
    void this.openRemote(tab)
  }

  private validCwd(cwd: string): string {
    return existsSync(cwd) ? cwd : homedir()
  }

  /** Von der Shell gemeldeter Ordner, wenn er neu ist und es ihn gibt (die Meldung kann auch ein Programm im Tab schreiben). */
  private reportedCwd(tab: RuntimeTab): string | null {
    const cwd = this.pty.reportedCwd(tab.id)
    if (!cwd || cwd === tab.cwd || !isAbsPath(cwd)) return null
    try {
      return statSync(cwd).isDirectory() ? cwd : null
    } catch {
      return null
    }
  }

  private handleExit(id: string, code: number, ranMs: number): void {
    if (this.quitting) return
    const tab = this.tabs.find((t) => t.id === id)
    if (!tab) return
    if (tab.ignoreExit) {
      tab.ignoreExit = false
      return
    }
    const host = this.hostOf(tab)
    if (!host || code === 0) return this.remove(tab)
    // 255 = ssh hat die Verbindung verloren oder nie bekommen. Der Tab bleibt, damit die Session nicht verschwindet.
    if (code === 255 || ranMs < FAILED_START_MS) return this.lost(tab, host)
    // Sonst kurz abwarten: endet das Terminal, weil der Host weg ist (Container gestoppt), fällt gleich auch die
    // Leitung des Agents – dann wartet der Tab auf ihn. Steht sie noch, hat der Nutzer die Shell verlassen.
    setTimeout(() => {
      if (this.quitting || !this.tabs.includes(tab)) return
      if (this.hosts.ready(host)) this.remove(tab)
      else this.lost(tab, host)
    }, LOST_CHECK_MS)
  }

  /** Das Terminal eines Tabs auf einem Host ist weg, der Tab bleibt. Ohne Verbindung öffnet er es neu, sobald sie steht. */
  private lost(tab: RuntimeTab, host: HostRef): void {
    tab.disconnected = true
    tab.waiting = !this.hosts.ready(host)
    tab.claude = null
    tab.lastStatus = null
    tab.tool = 'none'
    tab.process = ''
    this.events.onPtyData(
      tab.id,
      `\r\n\x1b[33m${i18nT('app:hosts.disconnected', { host: hostLabel(host) })}\x1b[0m\r\n`,
    )
    this.changed()
  }

  private remove(tab: RuntimeTab): void {
    const idx = this.tabs.indexOf(tab)
    if (idx < 0) return
    const sid = tab.claude?.sessionId ?? tab.sessionId
    if (sid) this.addHistory(tab, sid)
    this.tabs.splice(idx, 1)
    if (this.activeId === tab.id) {
      this.activeId = this.tabs[Math.min(idx, this.tabs.length - 1)]?.id ?? null
    }
    if (this.tabs.length === 0) {
      this.create({ cwd: homedir() })
      return
    }
    this.changed()
  }

  private addHistory(tab: RuntimeTab, sessionId: string): void {
    const t = tab.transcript
    const host = this.hostOf(tab)
    const claudeName = tab.claude && !tab.claude.nameIsAuto ? tab.claude.name : null
    const entry: ResumeEntry = {
      sessionId,
      name: this.store.data.sessionNames[sessionId] ?? claudeName,
      title: t?.title ?? tab.claude?.title ?? null,
      cwd: t?.cwd ?? tab.cwd,
      branch: tab.git?.branch ?? t?.branch ?? null,
      closedAt: Date.now(),
      ...(host ? { host } : {}),
    }
    this.store.update((d) => {
      d.history = [entry, ...d.history.filter((h) => h.sessionId !== sessionId)].slice(0, HISTORY_MAX)
    })
  }

  private syncStore(): void {
    this.store.update((d) => {
      d.tabs = this.tabs.map((t) => ({
        id: t.id,
        cwd: t.cwd,
        customName: t.customName,
        groupId: t.groupId,
        sectionId: t.sectionId,
        sessionId: t.claude?.sessionId ?? t.sessionId,
        pins: t.pins,
      }))
      d.groups = this.groups.map(cloneGroup)
      d.activeTabId = this.activeId
      pruneStore(d)
    })
  }

  private changed(): void {
    this.syncStore()
    this.emit()
  }

  private emit(): void {
    const state = this.state()
    const json = JSON.stringify(state)
    if (json !== this.lastState) {
      this.lastState = json
      this.events.onState(state)
    }
    this.emitHistory()
  }

  private emitHistory(): void {
    const history = this.history()
    const json = JSON.stringify(history)
    if (json !== this.lastHistory) {
      this.lastHistory = json
      this.events.onHistory(history)
    }
  }

  /** Statuswechsel auswerten: busy → idle = fertig, → waiting/blocked = Nachfrage. */
  private observeStatus(
    tab: RuntimeTab,
    status: string,
    waitingFor: string | null,
    since: number | null,
  ): void {
    const prev = tab.lastStatus
    tab.lastStatus = status
    if (status === 'busy' && prev !== 'busy') tab.busySince = since ?? Date.now()
    if (process.env.STELLWERK_DEV_DIR && prev !== status)
      console.log('[stellwerk] status', tab.id.slice(0, 8), prev, '→', status)
    if (prev === null || prev === status) return // erste Beobachtung oder unverändert

    const asks = status === 'waiting' || status === 'blocked'
    const wasAsking = prev === 'waiting' || prev === 'blocked'
    if (wasAsking && !asks && tab.unseen === 'question') tab.unseen = null

    let kind: ToastKind | null = null
    if (asks && !wasAsking) kind = 'question'
    else if (prev === 'busy' && status === 'idle' && Date.now() - tab.busySince >= DONE_MIN_BUSY_MS)
      kind = 'done'
    if (!kind) return

    const seen = this.events.onClaudeEvent({
      kind,
      tabId: tab.id,
      name: tabName({ ...this.state().tabs.find((t) => t.id === tab.id)!, claude: tab.claude }, homedir()),
      cwd: tab.cwd,
      branch: tab.git?.branch ?? null,
      busyMs: Date.now() - tab.busySince,
      waitingFor,
    })
    if (!seen) tab.unseen = kind
  }

  /** Nach einem Abruf: Abstand zum Remote gleich neu lesen. */
  refreshGit(): void {
    this.inspector.refreshGit()
    for (const host of this.remoteHosts())
      void this.hosts
        .ready(host)
        ?.inspect.refreshGit()
        .catch(() => {})
    void this.tick()
  }

  /** Hosts, auf denen Projekte liegen. */
  private remoteHosts(): HostRef[] {
    const byKey = new Map<string, HostRef>()
    for (const g of this.groups) if (g.host) byKey.set(hostKey(g.host), g.host)
    return [...byKey.values()]
  }

  /** Erkennung für die Tabs eines Hosts; ohne Verbindung oder Antwort bleibt ihr Stand, wie er ist. */
  private async inspectRemote(host: HostRef, probes: TabProbe[]): Promise<TabInspection[]> {
    const api = this.hosts.ready(host)
    if (!api) {
      this.hosts.connect(host)
      return []
    }
    let timer: NodeJS.Timeout | undefined
    try {
      return (
        (await Promise.race([
          api.inspect.tabs(probes),
          new Promise<null>((resolve) => (timer = setTimeout(() => resolve(null), HOST_POLL_TIMEOUT_MS))),
        ])) ?? []
      )
    } catch {
      return []
    } finally {
      clearTimeout(timer)
    }
  }

  /** Erkennung: Prozessbaum, cwd, git und Claude-Session für alle Tabs. */
  private async tick(): Promise<void> {
    if (this.ticking || this.quitting) return
    this.ticking = true
    try {
      const local: TabProbe[] = []
      const remote = new Map<string, { host: HostRef; probes: TabProbe[] }>()
      let storeDirty = false
      for (const t of this.tabs) {
        const host = this.hostOf(t)
        if (!host) {
          const pid = this.pty.pid(t.id)
          if (pid === null) continue
          // Windows: den Ordner meldet die Shell selbst (`pty/cwdOsc.ts`), das System gibt ihn nicht her.
          const reported = process.platform === 'win32' ? this.reportedCwd(t) : null
          if (reported) {
            t.cwd = reported
            storeDirty = true
          }
          local.push({ id: t.id, pid, cwd: t.cwd })
        } else if (!t.disconnected && !t.waiting) {
          const entry = remote.get(hostKey(host)) ?? { host, probes: [] }
          entry.probes.push({ id: t.id, pid: null, cwd: t.cwd })
          remote.set(hostKey(host), entry)
        }
      }
      const [here, ...there] = await Promise.all([
        this.inspector.tabs(local),
        ...[...remote.values()].map((r) => this.inspectRemote(r.host, r.probes)),
      ])
      if (!here) return
      const found = new Map([...here, ...there.flat()].map((r) => [r.id, r]))

      for (const tab of [...this.tabs]) {
        const r = found.get(tab.id)
        if (!r?.found) continue
        tab.process = r.process ?? this.pty.processName(tab.id)
        if (r.cwd && r.cwd !== tab.cwd) {
          tab.cwd = r.cwd
          storeDirty = true
        }
        const live = r.live
        tab.transcript = r.claude
        tab.tool = r.tool

        if (live) {
          tab.claude = {
            sessionId: live.sessionId,
            name: live.name,
            nameIsAuto: live.nameIsAuto,
            title: r.claude?.title ?? null,
            status: live.status,
            waitingFor: live.waitingFor,
            tokens: r.claude?.tokens ?? null,
            messages: r.claude?.messages ?? [],
          }
          this.observeStatus(tab, live.status, live.waitingFor, live.statusSince)
          if (tab.sessionId !== live.sessionId) storeDirty = true
          tab.sessionId = live.sessionId
          tab.pendingResume = null
          tab.claudeSeen = true
        } else {
          if (tab.claude && tab.claudeSeen && tab.sessionId) {
            // Claude wurde im Tab beendet → unter „Wiederaufnehmen“ ablegen.
            this.addHistory(tab, tab.sessionId)
            tab.sessionId = null
            tab.claudeSeen = false
            storeDirty = true
          }
          tab.claude = null
          tab.lastStatus = null
          if (tab.pendingResume && Date.now() - tab.pendingSince > RESUME_TIMEOUT_MS) {
            // Fortsetzen hat nicht geklappt – nicht bei jedem Start erneut versuchen.
            this.addHistory(tab, tab.pendingResume)
            tab.pendingResume = null
            tab.sessionId = null
            storeDirty = true
          }
        }

        tab.git = r.git
      }

      await this.updateConflicts()
      if (storeDirty) this.syncStore()
      this.emit()
    } catch (e) {
      console.error('[stellwerk] tick', e)
    } finally {
      this.ticking = false
    }
  }

  /** Offene Dateien, die mehrere Claude-Sessions einer Gruppe geändert haben (siehe `conflicts.ts`). */
  private async updateConflicts(): Promise<void> {
    const sessions = this.tabs.flatMap((t) => {
      const edited = t.claude ? t.transcript?.edited : undefined
      if (!t.groupId || !t.claude || !edited?.length) return []
      return [
        {
          tabId: t.id,
          groupId: t.groupId,
          name: t.claude.name ?? t.claude.title ?? i18nT('app:tabs.unnamed'),
          edited: new Map(edited),
        },
      ]
    })
    // Nur Gruppen mit mindestens zwei Sessions, die etwas geändert haben – sonst kein git-Aufruf.
    const perGroup = new Map<string, number>()
    for (const s of sessions) perGroup.set(s.groupId, (perGroup.get(s.groupId) ?? 0) + 1)
    const relevant = sessions.filter((s) => (perGroup.get(s.groupId) ?? 0) >= 2)

    // Über `pathKey`: git nennt die Wurzel als `C:/x`, das Transcript die Datei als `C:\\x\\…` oder `c:\\x\\…`.
    // git läuft dort, wo das Projekt liegt. Pfade verschiedener Rechner können gleich lauten: je Gruppe getrennt.
    const gitOf = (groupId: string): Pick<Inspector, 'dirtyIn' | 'lastCommitAt'> | null => {
      const host = this.group(groupId)?.host
      return host ? (this.hosts.ready(host)?.inspect ?? null) : this.inspector
    }
    const dirtyFiles = new Set<string>()
    const roots = new Map<string, string[]>()
    const seen = new Set<string>()
    for (const s of relevant) {
      const cwd = this.tabs.find((t) => t.id === s.tabId)!.cwd
      if (seen.has(`${s.groupId}\0${cwd}`)) continue
      seen.add(`${s.groupId}\0${cwd}`)
      const d = await gitOf(s.groupId)
        ?.dirtyIn(cwd)
        .catch(() => null)
      if (!d) continue
      roots.set(s.groupId, [...(roots.get(s.groupId) ?? []), d.root])
      for (const f of d.files) dirtyFiles.add(`${s.groupId}\0${pathKey(f)}`)
    }
    const rootOf = (groupId: string, file: string): string | undefined =>
      (roots.get(groupId) ?? []).filter((r) => isUnder(r, file)).sort((a, b) => b.length - a.length)[0]
    const found = new Map<string, FileConflict[]>()
    const byGroup = new Map<string, typeof relevant>()
    for (const s of relevant) byGroup.set(s.groupId, [...(byGroup.get(s.groupId) ?? []), s])
    for (const [groupId, list] of byGroup) {
      const hits = await findConflicts(
        list,
        (f) => dirtyFiles.has(`${groupId}\0${pathKey(f)}`),
        async (f) => {
          const key = `${groupId}\0${f}`
          const hit = this.commitAt.get(key)
          if (hit && Date.now() - hit.at < 10_000) return hit.value
          const root = rootOf(groupId, f)
          const value = root
            ? ((await gitOf(groupId)
                ?.lastCommitAt(root, f)
                .catch(() => 0)) ?? 0)
            : 0
          this.commitAt.set(key, { at: Date.now(), value })
          return value
        },
      )
      for (const [tabId, c] of hits) found.set(tabId, c)
    }
    for (const t of this.tabs) t.conflicts = found.get(t.id) ?? []
  }
}
