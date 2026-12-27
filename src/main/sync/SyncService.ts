import { randomBytes, randomUUID } from 'node:crypto'
import { t } from '@shared/i18n'
import { baseName, samePath } from '@shared/paths'
import { keychainMessage } from '../keychainHint'
import type { Keychain } from '../remote/RemoteService'
import {
  cleanLocal,
  cleanServer,
  type SyncLocal,
  type SyncLocalKey,
  type SyncMissing,
  type SyncResult,
  type SyncSettings,
  type SyncState,
  type SyncTakeResult,
} from '@shared/sync'
import type { TabGroup } from '@shared/types'
import type { SessionFile } from '../claude/sessionFiles'
import type { StoreData } from '../store'
import type { SyncedGroup, SyncedTab } from '../TabManager'
import { createClient, SyncError, type SyncClient } from './client'
import { decodeCode, encodeCode, syncKeys, type SyncKeys } from './crypto'
import {
  lib,
  localPath,
  merge,
  mergeOrder,
  ORDER,
  parseDoc,
  parseProject,
  parseTime,
  parseWorkspace,
  same,
  shareFolder,
  shareProject,
  tabFolder,
  TABS,
  TIME,
  timeBlobs,
  type Entries,
  type SharedProject,
  type SharedSession,
  type SharedTab,
  type Workspace,
} from './doc'
import { fromBlocks, split, toBlocks } from './sessions'

// Hält Projekte und Einstellungen aller eigenen Geräte gleich und reicht die Arbeit weiter: immer ein Gerät ist aktiv,
// nur dessen Tabs und Claude-Sessions stehen im Briefkasten. „Hier weitermachen“ macht dieses Gerät zum aktiven. Kennt
// weder Electron noch Dateien (`SyncDeps`, verdrahtet in `setup.ts`).

/** Einstellungen aus dem Store, die auf allen Geräten gleich sind. */
export const SYNC_SETTINGS = [
  'notifications',
  'updateChannel',
  'autoUpdate',
  'autoFetch',
  'liveLimits',
  'groupSync',
  'timeSummaries',
  'appearance',
  'projectBar',
  'language',
  'pluginSettings',
] as const satisfies readonly (keyof StoreData)[]
export type SyncedSettings = Pick<StoreData, (typeof SYNC_SETTINGS)[number]>

export interface SyncDeps {
  settings(): SyncSettings
  save(change: (s: SyncSettings) => void): void
  keychain: Keychain
  home: string
  /** Pfadregeln dieses Geräts; fehlt die Angabe, die des laufenden Systems (Tests spielen so beide Seiten durch). */
  platform?: string
  deviceName(): string
  data(): StoreData
  /** Werte aus dem Briefkasten; ungeprüft. */
  applySettings(values: Partial<Record<keyof SyncedSettings, unknown>>): void
  applyLocal(values: Partial<Record<SyncLocalKey, unknown>>): void
  syncGroup(id: string, cwd: string, p: SyncedGroup): void
  dissolveGroup(id: string): void
  orderGroups(ids: string[]): void
  /** Liefert die Tabs, die blieben, wie sie waren (nicht in `idle`). */
  takeTabs(tabs: SyncedTab[], closed: string[], activeId: string | null, idle: ReadonlySet<string>): string[]
  /** Tabs, in denen gerade nichts läuft. */
  idleTabs(): Promise<Set<string>>
  /**
   * Ginge hier etwas verloren, wenn das Projekt wegfiele (`runs` = null) oder nur noch diese Startprofile hätte?
   * Dann wartet die Änderung.
   */
  isBusy(groupId: string, runs: string[] | null): boolean
  /** Schreibt den Store sofort; false = ging nicht. */
  flushStore(): boolean
  /** Kennzeichen des Rechners; null = unbekannt. */
  machine(): Promise<string | null>
  /** Gibt es den Ordner? Für Ordner, die macOS schützt, immer nein (die Frage danach käme unvermittelt). */
  isFolder(path: string): Promise<boolean>
  repoOf(dir: string): Promise<string | null>
  sessionStamp(id: string): Promise<string | null>
  exportSession(id: string, maxBytes: number): Promise<SessionFile[] | 'tooLarge' | null>
  importSession(
    id: string,
    cwd: string,
    files: SessionFile[],
  ): Promise<'ok' | 'updated' | 'exists' | 'invalid'>
  /**
   * Zeiten dieses Geräts für die anderen: Inhalt je Teil (Monat `2026-12` oder `edits`). Fehlt das, bleiben die Zeiten
   * beim Gerät.
   */
  timeOut?(box: string): Promise<Record<string, Buffer>>
  /** Teile eines anderen Geräts; null = dort entfernt. Ungeprüft. */
  timeIn?(box: string, device: string, name: string, parts: Record<string, Buffer | null>): Promise<void>
  /** Merkt sich den letzten Abgleich; null löscht ihn. */
  readMemory(): unknown
  writeMemory(memory: Memory | null): void
  onState(state: SyncState): void
  now?: () => number
  /** Abstände in ms (Tests setzen sie klein bzw. schalten das Nachsehen ab). */
  pollMs?: number
  sessionEveryMs?: number
  timeEveryMs?: number
}

/** Was sich dieses Gerät zum Briefkasten merkt. */
export interface Memory {
  box: string
  version: string | null
  base: Entries
  /** Projekt im Briefkasten → Gruppe hier. */
  groups: Record<string, string>
  /** Tabs, die dieses Gerät zuletzt hochgeladen oder übernommen hat. */
  tabs: string[]
  /** Tabs, deren Session hier nicht liegt: Kennung behalten, damit sie auf dem Rückweg nicht verloren geht. */
  held: Record<string, string>
  uploads: Record<string, { stamp: string; session: SharedSession }>
  /** Hier abgelegte Sessions, deren offener Tab noch mit dem alten Stand läuft. */
  stale: string[]
  /** „Hier weitermachen“ ist angemeldet, aber die Tabs sind noch nicht geöffnet (Abbruch, Absturz). */
  pending: boolean
  /** Rechner, auf dem das entstand: nach einem Umzug auf einen neuen Mac braucht der eine eigene Kennung. */
  machine: string | null
  /** Zeiten: was dieses Gerät zuletzt abgelegt hat (`own`) und was es von den anderen schon geholt hat (`seen`). */
  time: { own: Record<string, string[]>; seen: Record<string, Record<string, string[]>> }
}

const MAX_SESSION_BYTES = 100 * 1024 * 1024
const ATTEMPTS = 5

const emptyMemory = (box: string): Memory => ({
  box,
  version: null,
  base: {},
  groups: {},
  tabs: [],
  held: {},
  uploads: {},
  stale: [],
  pending: false,
  machine: null,
  time: { own: {}, seen: {} },
})

const TIME_EVERY_MS = 10 * 60_000
/** So oft prüft ein Gerät, ob seine Zeiten noch im Briefkasten liegen (ein älteres stellwerk räumt sie dort weg). */
const TIME_CHECK_MS = 60 * 60_000
/** Fehlt ein Block eines anderen Geräts, erst nach dieser Zeit wieder fragen. */
const TIME_RETRY_MS = 5 * 60_000

export class SyncService {
  private keys: SyncKeys | null = null
  private client: SyncClient | null = null
  private memory: Memory = emptyMemory('')
  private local: SyncLocal = {}
  /** Der Renderer hat seine Werte gemeldet; vorher sagt ihr Fehlen nichts. */
  private localKnown = false
  private timer: NodeJS.Timeout | null = null
  private lastRun = 0
  private stopped = false
  /** Alles, was den Briefkasten oder das Gemerkte ändert, läuft nacheinander. */
  private queue: Promise<unknown> = Promise.resolve()
  private abort = new AbortController()
  private uploadedAt = new Map<string, number>()
  /** Nach dem Start einmal prüfen, ob die Blöcke noch im Briefkasten liegen. */
  private checkBlocks = true
  private timeAt = 0
  private timeCheckedAt = 0
  /** Teile anderer Geräte, deren Blöcke fehlten: Stand → frühester nächster Versuch. */
  private timeGone = new Map<string, number>()
  private current: Omit<SyncState, 'server'> = {
    status: 'off',
    error: null,
    at: null,
    active: null,
    missing: [],
    busy: null,
    skipped: 0,
  }

  constructor(private deps: SyncDeps) {}

  private get platform(): string {
    return this.deps.platform ?? process.platform
  }

  private now = (): number => (this.deps.now ?? Date.now)()

  state(): SyncState {
    return { ...this.current, server: this.deps.settings().server }
  }

  private set(patch: Partial<SyncState>): void {
    const next = { ...this.current, ...patch }
    if (same(next, this.current)) return
    this.current = next
    this.deps.onState(this.state())
  }

  private exclusive<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.queue.then(fn, fn)
    this.queue = run.catch(() => undefined)
    return run
  }

  // ---------- An, aus, beitreten ----------

  async start(): Promise<void> {
    const { secret } = this.deps.settings()
    if (!secret || this.stopped) return
    this.set({ status: 'starting' })
    try {
      const key = Buffer.from(await this.deps.keychain.decrypt(secret), 'base64')
      if (key.length !== 32) throw new Error('key')
      this.open(key, this.deps.settings().server)
      await this.checkMachine()
    } catch {
      this.set({ status: 'error', error: keychainMessage(t('sync:errors.keychain')) })
      return
    }
    await this.run()
  }

  private open(key: Buffer, server: string): void {
    this.abort = new AbortController()
    this.keys = syncKeys(key)
    this.client = createClient(server, this.keys, this.abort.signal)
    this.memory = this.load(this.keys.box)
    this.checkBlocks = true
    this.uploadedAt.clear()
    this.timeAt = 0
    this.timeCheckedAt = 0
    this.timeGone.clear()
  }

  /** App-Daten auf einen zweiten Rechner kopiert: zwei Geräte mit derselben Kennung überschrieben sich gegenseitig. */
  private async checkMachine(): Promise<void> {
    const machine = await this.deps.machine()
    if (!machine) return
    if (this.memory.machine && this.memory.machine !== machine)
      this.deps.save((s) => {
        s.deviceId = randomUUID()
      })
    this.memory.machine = machine
  }

  /** Erst die App-Daten, dann das Gemerkte: andersherum sähe nach einem Absturz Übernommenes wie hier gelöscht aus. */
  private remember(): void {
    if (this.deps.flushStore()) this.deps.writeMemory(this.memory)
  }

  private load(box: string): Memory {
    const m = this.deps.readMemory() as Partial<Memory> | null
    const base = m && m.box === box ? parseDoc({ v: 1, entries: m.base }) : null
    if (!m || !base) return emptyMemory(box)
    const time = { ...emptyMemory(box).time, ...m.time }
    return { ...emptyMemory(box), ...m, base: base.entries, time }
  }

  /** Neuen Sync anlegen; danach zeigt `code()` den Schlüssel für das zweite Gerät. */
  create(server: string): Promise<SyncResult> {
    const url = cleanServer(server)
    if (!url) return Promise.resolve({ ok: false, error: t('sync:errors.address') })
    return this.enable(randomBytes(32), url, false)
  }

  join(code: string): Promise<SyncResult> {
    const parsed = decodeCode(code)
    if (!parsed) return Promise.resolve({ ok: false, error: t('sync:errors.code') })
    return this.enable(parsed.key, parsed.server, true)
  }

  private async enable(key: Buffer, server: string, existing: boolean): Promise<SyncResult> {
    if (this.deps.settings().secret) return { ok: false, error: t('sync:errors.already') }
    const { keychain } = this.deps
    if (!(await keychain.available())) return { ok: false, error: t('sync:errors.keychain') }
    let secret: string
    try {
      // Erst fragen, dann speichern: mit falscher Adresse bleibt der Sync aus.
      const there = await createClient(server, syncKeys(key)).read(null)
      if (existing && !there) return { ok: false, error: t('sync:errors.unknown') }
      secret = await keychain.encrypt(key.toString('base64'))
    } catch (e) {
      return { ok: false, error: e instanceof SyncError ? this.text(e) : t('sync:errors.keychain') }
    }
    this.deps.save((s) => {
      s.server = server
      s.secret = secret
      s.deviceId ||= randomUUID()
    })
    this.set({ status: 'starting', error: null })
    this.open(key, server)
    await this.checkMachine()
    await this.run()
    return { ok: true }
  }

  async code(): Promise<string | null> {
    const { secret, server } = this.deps.settings()
    if (!secret) return null
    try {
      return encodeCode(Buffer.from(await this.deps.keychain.decrypt(secret), 'base64'), server)
    } catch {
      return null
    }
  }

  /** Sync auf diesem Gerät beenden; mit `erase` auch den Briefkasten löschen. Hier bleibt alles, wie es ist. */
  async leave(erase: boolean): Promise<SyncResult> {
    const client = this.client
    if (this.timer) clearTimeout(this.timer)
    if (erase && client) {
      try {
        await this.exclusive(() => client.destroy())
      } catch (e) {
        this.schedule()
        return { ok: false, error: this.text(e) }
      }
    }
    this.abort.abort()
    this.keys = null
    this.client = null
    await this.queue
    if (this.timer) clearTimeout(this.timer)
    this.deps.save((s) => {
      s.secret = null
      s.deviceId = ''
    })
    this.deps.writeMemory(null)
    this.memory = emptyMemory('')
    this.set({ status: 'off', error: null, at: null, active: null, missing: [], busy: null, skipped: 0 })
    return { ok: true }
  }

  /** Vor dem Beenden: letzten Stand noch ablegen, aber nie lange aufhalten. */
  async stop(maxMs = 8000): Promise<void> {
    this.stopped = true
    if (this.timer) clearTimeout(this.timer)
    if (!this.client || this.current.status === 'offline') return
    let timer: NodeJS.Timeout | undefined
    await Promise.race([this.flush(), new Promise((r) => (timer = setTimeout(r, maxMs)))])
    clearTimeout(timer)
    this.client = null
    this.abort.abort()
  }

  /** Sofort abgleichen, auch Sessions, die sonst noch warten müssten (Beenden, Ruhezustand). */
  flush(): Promise<void> {
    this.uploadedAt.clear()
    this.timeAt = 0
    return this.exclusive(async () => {
      await this.cycle()
      await this.uploadSessions()
      await this.syncTime()
    }).catch(() => undefined)
  }

  // ---------- Takt ----------

  /** Etwas hat sich geändert: bald abgleichen. */
  changed(): void {
    if (!this.client || this.stopped) return
    this.schedule(Math.max(3000, this.lastRun + 8000 - Date.now()))
  }

  setLocal(values: SyncLocal): void {
    const changed = !this.localKnown || !same(values, this.local)
    this.localKnown = true
    this.local = values
    if (changed) this.changed()
  }

  private dueAt = 0
  private schedule(ms = this.current.status === 'offline' ? 60_000 : (this.deps.pollMs ?? 20_000)): void {
    if (this.stopped || !this.client || !Number.isFinite(ms)) return
    const due = Date.now() + ms
    // Ein früherer Termin bleibt: ständige Änderungen schieben den Abgleich nicht vor sich her.
    if (this.timer && this.dueAt <= due) return
    if (this.timer) clearTimeout(this.timer)
    this.dueAt = due
    this.timer = setTimeout(() => void this.run(), ms)
  }

  /** Ein Abgleich samt Sessions; Fehler landen im Zustand. */
  async run(): Promise<void> {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    this.lastRun = Date.now()
    try {
      await this.exclusive(async () => {
        await this.cycle()
        if (this.memory.pending) await this.finish(true)
        await this.uploadSessions()
        await this.syncTime()
      })
      if (this.client) this.set({ status: 'ok', error: null, at: this.now() })
    } catch (e) {
      this.fail(e)
    }
    this.set({ busy: null })
    this.schedule()
  }

  private fail(e: unknown): void {
    if (!this.client || this.stopped) return
    if (!(e instanceof SyncError)) console.error('[stellwerk] sync', e)
    const offline = e instanceof SyncError && (e.code === 'offline' || e.code === 'busy')
    this.set({ status: offline ? 'offline' : 'error', error: this.text(e) })
  }

  private text(e: unknown): string {
    return t(`sync:errors.${e instanceof SyncError ? e.code : 'server'}`)
  }

  // ---------- Abgleich ----------

  private get me(): string {
    return this.deps.settings().deviceId
  }

  /** Liest den Briefkasten; ohne Änderung gilt der gemerkte Stand. */
  private async read(
    client: SyncClient,
    keys: SyncKeys,
  ): Promise<{ version: string | null; remote: Entries }> {
    const got = await client.read(this.memory.version)
    if (got === 'unchanged') return { version: this.memory.version, remote: this.memory.base }
    // Gelöscht oder abgelaufen: mit dem eigenen Stand neu anlegen, die Sessions liegen dort auch nicht mehr.
    if (!got) {
      this.memory.uploads = {}
      return { version: null, remote: {} }
    }
    let doc
    try {
      doc = parseDoc(JSON.parse((await keys.open(got.data)).toString('utf8')))
    } catch {
      doc = null
    }
    if (!doc) throw new SyncError('server')
    return { version: got.version, remote: doc.entries }
  }

  /** `claim`: dieses Gerät wird das aktive. Liefert false, wenn sich dessen Stand inzwischen geändert hat. */
  private async cycle(claim: Workspace | null = null): Promise<boolean> {
    const { client, keys, memory: m } = this
    if (!client || !keys) return false
    // Leere App-Daten (etwa nach einem Verlust) sind kein Auftrag, alle Projekte überall zu löschen.
    if (!this.deps.data().groups.length && Object.keys(m.groups).length > 1)
      Object.assign(m, emptyMemory(keys.box))

    for (let i = 0; i < ATTEMPTS; i++) {
      const { version, remote } = await this.read(client, keys)
      await this.matchProjects(remote)
      const local = await this.snapshot(remote)
      const now = this.now()
      const next = merge(m.base, local, remote, now)
      // Gewann die Reihenfolge eines anderen Geräts, fehlen darin Projekte, die es bisher nur hier gab.
      const won = this.ids(next[ORDER]?.value)
      const order = [...new Set([...won, ...this.ids(local[ORDER])])].filter((id) => next[`p:${id}`]?.value)
      if (!same(won, order)) next[ORDER] = { at: Math.max(now, (next[ORDER]?.at ?? 0) + 1), value: order }
      const there = parseWorkspace(next[TABS]?.value)
      let mine: Workspace | null = null
      if (claim) {
        if (!same(there, claim)) return false
        mine = { ...claim, device: this.me, deviceName: this.deps.deviceName() }
        // Kommt nur die Antwort nicht an, steht dort trotzdem schon dieses Gerät – mit den Tabs des anderen.
        m.pending = true
        this.remember()
      } else if (m.pending && there?.device === this.me) mine = null
      else {
        m.pending = false
        if (!there || there.device === this.me) mine = this.workspace(there, next)
      }
      if (mine && !same(mine, there))
        next[TABS] = { at: Math.max(now, (next[TABS]?.at ?? 0) + 1), value: mine }

      let saved = version
      if (!version || !same(next, remote)) {
        const body = await keys.seal(Buffer.from(JSON.stringify({ v: 1, entries: next })))
        const done = await client.write(body, version)
        if (done === 'conflict') {
          if (claim) m.pending = false
          continue
        }
        saved = done
      }
      if (this.client !== client) return false
      const waiting = await this.apply(next, local)
      // Was hier noch warten muss, gilt als nicht gelesen: alter Stand, und beim nächsten Mal alles noch einmal holen.
      for (const k of waiting) {
        if (m.base[k]) next[k] = m.base[k]
        else delete next[k]
      }
      m.version = waiting.size ? null : saved
      m.base = next
      if (mine && !claim) m.tabs = mine.tabs.map((x) => x.id)
      const ws = mine ?? there
      this.remember()
      this.set({
        active: ws ? { name: ws.deviceName, here: ws.device === this.me } : null,
        missing: this.missing(next),
      })
      return true
    }
    throw new SyncError('busy')
  }

  private projects(entries: Entries): [string, SharedProject][] {
    return Object.entries(entries).flatMap(([k, e]): [string, SharedProject][] => {
      const p = k.startsWith('p:') ? parseProject(e.value) : null
      return p ? [[k.slice(2), p]] : []
    })
  }

  private missing(entries: Entries): SyncMissing[] {
    return this.projects(entries)
      .filter(([id]) => !this.memory.groups[id])
      .map(([id, p]) => ({ id, name: p.name, path: p.path, repo: p.repo }))
  }

  /** Ordnet Projekte aus dem Briefkasten denen hier zu: gleicher Ort, sonst gleiches Repo. */
  private async matchProjects(remote: Entries): Promise<void> {
    const m = this.memory
    const used = new Set(Object.values(m.groups))
    const free = this.deps.data().groups.filter((g) => !used.has(g.id))
    const repos = new Map<string, string | null>()
    for (const g of free) repos.set(g.id, await this.deps.repoOf(g.cwd))
    const take = (id: string, g: TabGroup): void => {
      m.groups[id] = g.id
      free.splice(free.indexOf(g), 1)
    }
    const open = this.projects(remote).filter(([id]) => !m.groups[id])
    for (const [id, p] of open) {
      const path = localPath(p.path, this.deps.home, this.platform)
      const g = free.find(
        (x) => !!path && samePath(x.cwd, path) && (!p.repo || !repos.get(x.id) || repos.get(x.id) === p.repo),
      )
      if (g) take(id, g)
    }
    for (const [id, p] of open) {
      if (m.groups[id] || !p.repo) continue
      const equal = free.filter((x) => repos.get(x.id) === p.repo)
      const g = equal.length === 1 ? equal[0] : equal.find((x) => baseName(x.cwd) === baseName(p.path))
      if (g) take(id, g)
    }
    // Übrig sind Projekte, die es nur hier gibt. Eine gelöschte Kennung nicht wiederverwenden.
    for (const g of free) m.groups[remote[`p:${g.id}`] ? randomUUID() : g.id] = g.id
  }

  /** Was auf diesem Gerät gerade gilt, in der Form des Briefkastens (ohne Tabs). */
  private async snapshot(remote: Entries): Promise<Record<string, unknown>> {
    const { base, groups } = this.memory
    const data = this.deps.data()
    const out: Record<string, unknown> = {}
    for (const k of SYNC_SETTINGS) out[`s:${k}`] = data[k]
    for (const [k, v] of Object.entries(this.local)) out[`r:${k}`] = v
    for (const [id, groupId] of Object.entries(groups)) {
      const g = data.groups.find((x) => x.id === groupId)
      const known = parseProject((remote[`p:${id}`] ?? base[`p:${id}`])?.value)
      out[`p:${id}`] = g
        ? shareProject(g, this.deps.home, await this.deps.repoOf(g.cwd), known, this.platform)
        : // Zugeordnet, aber nicht mehr da: hier gelöscht.
          null
    }
    // Auch ein leerer Stand zählt, wenn schon einer im Briefkasten steht: sonst blieben dort alte Zeiten stehen.
    if (Object.keys(this.memory.time.own).length || (remote[TIME + this.me] ?? base[TIME + this.me]))
      out[TIME + this.me] = { name: this.deps.deviceName(), parts: this.memory.time.own }
    const shared = this.sharedIds()
    const order = data.groups.flatMap((g) => shared.get(g.id) ?? [])
    out[ORDER] = mergeOrder(this.ids(base[ORDER]?.value ?? remote[ORDER]?.value), order)
    return out
  }

  private ids(v: unknown): string[] {
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []
  }

  /** Projekt im Briefkasten zu einer Gruppe hier; null = keins (Sync aus oder noch nicht zugeordnet). */
  projectOf(groupId: string): string | null {
    if (!this.keys) return null
    return Object.entries(this.memory.groups).find(([, local]) => local === groupId)?.[0] ?? null
  }

  /** Gruppe hier zu einem Projekt im Briefkasten. */
  groupOf(project: string): string | null {
    return (this.keys && this.memory.groups[project]) || null
  }

  /** Gruppe hier → Projekt im Briefkasten. */
  private sharedIds(): Map<string, string> {
    return new Map(Object.entries(this.memory.groups).map(([shared, local]) => [local, shared]))
  }

  /** Übernimmt, was im Briefkasten anders ist als hier. Liefert Schlüssel, die warten müssen. */
  private async apply(next: Entries, local: Record<string, unknown>): Promise<Set<string>> {
    const { groups, base } = this.memory
    const waiting = new Set<string>()
    const settings: Record<string, unknown> = {}
    const values: Record<string, unknown> = {}
    for (const [k, e] of Object.entries(next)) {
      if (k in local && same(local[k], e.value)) continue
      const name = k.slice(2)
      if (k.startsWith('s:') && (SYNC_SETTINGS as readonly string[]).includes(name)) settings[name] = e.value
      else if (k.startsWith('r:')) {
        if (this.localKnown) values[name] = e.value
        else if (!same(base[k]?.value, e.value)) waiting.add(k)
      } else if (k.startsWith('p:') && e.value === null && groups[name]) {
        const here = this.deps.data().groups.some((g) => g.id === groups[name])
        if (here && this.deps.isBusy(groups[name], null)) {
          waiting.add(k)
          continue
        }
        // Terminals darin laufen weiter, nur ohne Projekt.
        if (here) this.deps.dissolveGroup(groups[name])
        delete groups[name]
      }
    }
    for (const [id, p] of this.projects(next)) {
      const own = groups[id]
      if (own && same(local[`p:${id}`], p)) continue
      if (own) {
        const g = this.deps.data().groups.find((x) => x.id === own)
        if (!g) continue
        const busy = this.deps.isBusy(
          own,
          p.runs.map((r) => r.id),
        )
        // Ein Startprofil, das hier gerade läuft, fiele weg.
        if (busy && g.runs.some((r) => !p.runs.some((x) => x.id === r.id))) waiting.add(`p:${id}`)
        else this.deps.syncGroup(own, g.cwd, groupFields(p))
        continue
      }
      const dir = await this.findFolder(p)
      if (dir) this.adopt(id, dir, p)
    }
    if (Object.keys(settings).length) this.deps.applySettings(settings)
    if (Object.keys(values).length) {
      this.deps.applyLocal(values)
      this.local = { ...this.local, ...cleanLocal(values) }
    }
    this.arrange(next)
    return waiting
  }

  private arrange(entries: Entries): void {
    const order = this.ids(entries[ORDER]?.value).flatMap((id) => this.memory.groups[id] ?? [])
    const have = this.deps.data().groups.map((g) => g.id)
    if (
      !same(
        order,
        have.filter((id) => order.includes(id)),
      )
    )
      this.deps.orderGroups(order)
  }

  private adopt(id: string, dir: string, p: SharedProject): void {
    const { groups } = this.memory
    const used = new Set(Object.values(groups))
    const data = this.deps.data()
    const existing = data.groups.find((g) => samePath(g.cwd, dir) && !used.has(g.id))
    const groupId = existing?.id ?? (data.groups.some((g) => g.id === id) ? randomUUID() : id)
    groups[id] = groupId
    this.deps.syncGroup(groupId, dir, groupFields(p))
  }

  /** Ordner eines neuen Projekts auf diesem Gerät: gleicher Ort, sonst neben den anderen Projekten. */
  private async findFolder(p: SharedProject): Promise<string | null> {
    const path = localPath(p.path, this.deps.home, this.platform)
    const { dirname, join } = lib(this.platform)
    const fits = async (dir: string, strict: boolean): Promise<boolean> => {
      if (!(await this.deps.isFolder(dir))) return false
      const repo = p.repo || strict ? await this.deps.repoOf(dir) : null
      return p.repo ? repo === p.repo : !strict
    }
    if (path && (await fits(path, false))) return path
    if (!p.repo) return null
    // Der Ort stammt vielleicht von einem anderen System: Name nach beiden Trennern.
    const names = new Set([baseName(p.path), baseName(p.repo)])
    const parents = new Set(this.deps.data().groups.map((g) => dirname(g.cwd)))
    for (const parent of parents)
      for (const name of names) if (await fits(join(parent, name), true)) return join(parent, name)
    return null
  }

  /** Eigene Tabs für den Briefkasten. Tabs, deren Projekt hier fehlt, gehen unverändert weiter mit. */
  private workspace(there: Workspace | null, next: Entries): Workspace {
    const m = this.memory
    const data = this.deps.data()
    const shared = this.sharedIds()
    const tabs = data.tabs.map((x): SharedTab => {
      if (x.sessionId) delete m.held[x.id]
      const session = x.sessionId ?? m.held[x.id] ?? null
      const g = data.groups.find((y) => y.id === x.groupId)
      return {
        id: x.id,
        project: (g && shared.get(g.id)) ?? null,
        section: x.sectionId,
        ...shareFolder(x.cwd, g?.cwd ?? null, this.deps.home, this.platform),
        name: x.customName,
        session,
        sessionName: session ? (data.sessionNames[session] ?? null) : null,
        pins: x.pins,
      }
    })
    const open = new Set(tabs.map((x) => x.id))
    for (const id of Object.keys(m.held)) if (!open.has(id)) delete m.held[id]
    const waiting = (there?.tabs ?? []).filter(
      (x) => !open.has(x.id) && x.project && !m.groups[x.project] && next[`p:${x.project}`]?.value,
    )
    const all = [...tabs, ...waiting]
    const sessions: Workspace['sessions'] = {}
    for (const { session } of all) {
      const known = session && (m.uploads[session]?.session ?? there?.sessions[session])
      if (known) sessions[session] = known
    }
    return {
      device: this.me,
      deviceName: this.deps.deviceName(),
      active: data.activeTabId,
      tabs: all,
      sessions,
    }
  }

  // ---------- Sessions ----------

  private async uploadSessions(): Promise<void> {
    const { client, keys, memory: m } = this
    if (!client || !keys || !this.current.active?.here || m.pending) return
    const ids = new Set(this.deps.data().tabs.flatMap((x) => x.sessionId ?? []))
    for (const id of Object.keys(m.uploads)) if (!ids.has(id)) delete m.uploads[id]

    let have: Set<string> | null = null
    if (this.checkBlocks) {
      have = new Set(await client.blobs())
      for (const [id, u] of Object.entries(m.uploads))
        if (![...u.session.main, ...u.session.side].every((b) => have!.has(b))) delete m.uploads[id]
      this.checkBlocks = false
    }
    let skipped = 0
    let changed = false
    for (const id of ids) {
      const stamp = await this.deps.sessionStamp(id)
      if (!stamp || m.uploads[id]?.stamp === stamp) continue
      // Claude schreibt laufend: höchstens einmal je Minute.
      if (this.now() - (this.uploadedAt.get(id) ?? 0) < (this.deps.sessionEveryMs ?? 60_000)) continue
      const files = await this.deps.exportSession(id, MAX_SESSION_BYTES)
      if (files === 'tooLarge') skipped += 1
      if (!files || files === 'tooLarge') continue
      const cut = toBlocks(files, keys)
      if (!cut) continue
      have ??= new Set(await client.blobs())
      this.set({ busy: 'upload' })
      try {
        for (const [blob, data] of cut.blocks) {
          if (have.has(blob)) continue
          await client.writeBlob(blob, await keys.seal(data, blob))
          have.add(blob)
          if (this.client !== client) return
        }
      } catch (e) {
        if (!(e instanceof SyncError) || (e.code !== 'full' && e.code !== 'tooLarge')) throw e
        skipped += 1
        continue
      }
      m.uploads[id] = { stamp, session: cut.session }
      this.uploadedAt.set(id, this.now())
      changed = true
    }
    this.set({ skipped })
    if (!changed) return
    await this.cycle()
    // Nur das aktive Gerät räumt auf – und nur, was im eben geschriebenen Stand niemand mehr nennt.
    if (!this.current.active?.here) return
    const ws = parseWorkspace(m.base[TABS]?.value)
    const used = new Set(Object.values(ws?.sessions ?? {}).flatMap((s) => [...s.main, ...s.side]))
    for (const blob of timeBlobs(m.base)) used.add(blob)
    for (const blob of have ?? []) if (!used.has(blob)) await client.deleteBlob(blob)
  }

  // ---------- Zeiten ----------

  /**
   * Zeiten: jedes Gerät legt seine eigenen als Blöcke ab und nennt sie unter `t:<gerät>`; die anderen holen, was sich
   * geändert hat. Der Sync kennt den Inhalt nicht, er reicht nur Teile durch.
   */
  private async syncTime(): Promise<void> {
    const { client, keys, memory: m } = this
    const { timeOut, timeIn } = this.deps
    if (!client || !keys || !timeOut || !timeIn || m.pending) return
    const now = this.now()
    if (now - this.timeAt >= (this.deps.timeEveryMs ?? TIME_EVERY_MS)) {
      this.timeAt = now
      await this.publishTime(client, keys, await timeOut(keys.box))
      if (this.client !== client) return
    }
    await this.fetchTime(client, keys, timeIn)
  }

  private async publishTime(
    client: SyncClient,
    keys: SyncKeys,
    parts: Record<string, Buffer>,
  ): Promise<void> {
    const m = this.memory
    const blocks = new Map<string, Buffer>()
    const own: Record<string, string[]> = {}
    for (const [name, data] of Object.entries(parts)) {
      const ids = split(data).map((b) => {
        const id = keys.blobId(b)
        blocks.set(id, b)
        return id
      })
      if (ids.length) own[name] = ids
    }
    const changed = !same(own, m.time.own)
    const check = !this.timeCheckedAt || this.now() - this.timeCheckedAt >= TIME_CHECK_MS
    if (!changed && !check) return
    const have = new Set(await client.blobs())
    this.timeCheckedAt = this.now()
    try {
      for (const [id, data] of blocks) {
        if (have.has(id)) continue
        await client.writeBlob(id, await keys.seal(data, id))
        if (this.client !== client) return
      }
    } catch (e) {
      // Kein Platz: Projekte und Tabs gehen vor, die Zeiten warten.
      if (e instanceof SyncError && (e.code === 'full' || e.code === 'tooLarge')) return
      throw e
    }
    if (!changed) return
    const old = Object.values(m.time.own).flat()
    m.time.own = own
    await this.cycle()
    if (this.client !== client) return
    // Eigene abgelöste Blöcke gleich wegräumen: sonst wüchse der Briefkasten, solange kein aktives Gerät aufräumt.
    const used = new Set(timeBlobs(m.base))
    for (const id of old) if (!used.has(id)) await client.deleteBlob(id).catch(() => undefined)
  }

  private async fetchTime(
    client: SyncClient,
    keys: SyncKeys,
    timeIn: NonNullable<SyncDeps['timeIn']>,
  ): Promise<void> {
    const m = this.memory
    const there = new Map<string, NonNullable<ReturnType<typeof parseTime>>>()
    for (const [k, e] of Object.entries(m.base)) {
      const device = k.startsWith(TIME) ? k.slice(TIME.length) : ''
      const time = device && device !== this.me && isDevice(device) ? parseTime(e.value) : null
      if (time) there.set(device, time)
    }
    let changed = false
    for (const device of Object.keys(m.time.seen))
      if (!there.has(device)) {
        await timeIn(
          keys.box,
          device,
          '',
          Object.fromEntries(Object.keys(m.time.seen[device]).map((p) => [p, null])),
        )
        delete m.time.seen[device]
        changed = true
      }
    for (const [device, time] of there) {
      const seen = (m.time.seen[device] ??= {})
      const parts: Record<string, Buffer | null> = {}
      const next: Record<string, string[]> = {}
      for (const name of Object.keys(seen)) if (!time.parts[name]) parts[name] = null
      for (const [name, ids] of Object.entries(time.parts)) {
        if (same(seen[name], ids)) continue
        const key = `${device}/${name}/${ids.join()}`
        if ((this.timeGone.get(key) ?? 0) > this.now()) continue
        try {
          const chunks: Buffer[] = []
          for (const id of ids) {
            const data = await keys.open(await client.readBlob(id), id)
            if (keys.blobId(data) !== id) throw new SyncError('server')
            chunks.push(data)
          }
          parts[name] = Buffer.concat(chunks)
          next[name] = ids
          this.timeGone.delete(key)
        } catch (e) {
          // Der Block ist schon ersetzt oder weggeräumt: mit dem nächsten Stand des Geräts kommt er wieder.
          if (!(e instanceof SyncError && e.code === 'gone')) throw e
          this.timeGone.set(key, this.now() + TIME_RETRY_MS)
        }
        if (this.client !== client) return
      }
      if (!Object.keys(parts).length) continue
      await timeIn(keys.box, device, time.name, parts)
      for (const [name, data] of Object.entries(parts)) {
        if (data) seen[name] = next[name]
        else delete seen[name]
      }
      changed = true
    }
    if (changed) this.remember()
  }

  /** Holt eine Session; was hier schon liegt, wird nicht noch einmal geladen. */
  private async download(
    id: string,
    session: SharedSession,
    cwd: string,
  ): Promise<'same' | 'updated' | 'none'> {
    const { client, keys } = this
    if (!client || !keys) throw new SyncError('offline')
    const own = await this.deps.exportSession(id, MAX_SESSION_BYTES)
    const cut = Array.isArray(own) ? toBlocks(own, keys) : null
    if (cut && same(cut.session, session)) {
      await this.noteUpload(id, session)
      return 'same'
    }
    const files = await fromBlocks(session, async (blob) => {
      const data = cut?.blocks.get(blob) ?? (await keys.open(await client.readBlob(blob), blob))
      if (keys.blobId(data) !== blob) throw new SyncError('server')
      return data
    })
    const done = await this.deps.importSession(id, cwd, files)
    if (done === 'updated') {
      const { stale } = this.memory
      if (!stale.includes(id)) stale.push(id)
      await this.noteUpload(id, session)
      return 'updated'
    }
    // Hier steht etwas anderes oder mehr: beim nächsten Hochladen gilt der hiesige Stand.
    delete this.memory.uploads[id]
    return own ? 'same' : 'none'
  }

  /** Diese Blöcke liegen im Briefkasten und entsprechen dem Stand hier. */
  private async noteUpload(id: string, session: SharedSession): Promise<void> {
    const stamp = await this.deps.sessionStamp(id)
    if (stamp) this.memory.uploads[id] = { stamp, session }
  }

  // ---------- Hier weitermachen ----------

  /** Dieses Gerät wird das aktive: Sessions holen, Anspruch anmelden, Tabs öffnen. */
  take(): Promise<SyncTakeResult> {
    return this.exclusive(async (): Promise<SyncTakeResult> => {
      try {
        this.set({ busy: 'take' })
        let seen: Workspace | null = null
        for (let i = 0; i < ATTEMPTS; i++) {
          if (!(await this.cycle())) return { ok: false, error: t('sync:errors.offline') }
          // Schon angemeldet, nur die Tabs fehlen noch.
          if (this.memory.pending) return await this.finish(true)
          const ws = parseWorkspace(this.memory.base[TABS]?.value)
          if (!ws || ws.device === this.me) return { ok: true, tabs: 0, kept: 0 }
          try {
            // Fehlt ein Block, hat das andere Gerät ihn vielleicht eben ersetzt: neu lesen. Beim selben Stand fehlt er.
            await this.prepare(ws, ws.tabs, same(seen, ws))
          } catch (e) {
            if (!(e instanceof SyncError && e.code === 'gone')) throw e
            seen = ws
            continue
          }
          // Das andere Gerät hat gerade noch etwas abgelegt: mit dem neuen Stand von vorn.
          if (await this.cycle(ws)) return await this.finish(same(seen, ws))
        }
        return { ok: false, error: t('sync:errors.busy') }
      } catch (e) {
        this.fail(e)
        return { ok: false, error: this.text(e) }
      } finally {
        this.set({ busy: null })
        this.schedule()
      }
    })
  }

  /** Letzter Schritt nach der Anmeldung: Tabs öffnen. Wiederholbar, bis alles gespeichert ist. */
  private async finish(tolerant: boolean): Promise<SyncTakeResult> {
    const m = this.memory
    const ws = parseWorkspace(m.base[TABS]?.value)
    if (!ws || ws.device !== this.me) {
      m.pending = false
      return { ok: true, tabs: 0, kept: 0 }
    }
    const tabs = await this.prepare(ws, ws.tabs, tolerant)
    const idle = await this.deps.idleTabs()
    const ids = new Set(ws.tabs.map((x) => x.id))
    const closed = m.tabs.filter((id) => !ids.has(id))
    const kept = this.openTabs(tabs, closed, ws.active, idle)
    // Ab hier ohne `await`: zwischen Öffnen und Merken darf nichts dazwischenkommen.
    m.tabs = [...ids]
    if (this.deps.flushStore()) {
      m.pending = false
      this.deps.writeMemory(m)
    }
    await this.cycle().catch(() => undefined)
    return { ok: true, tabs: tabs.length, kept }
  }

  private openTabs(
    tabs: SyncedTab[],
    closed: string[],
    active: string | null,
    idle: ReadonlySet<string>,
  ): number {
    const kept = this.deps.takeTabs(tabs, closed, active, idle)
    const renewed = new Set(tabs.flatMap((x) => (x.session && !kept.includes(x.id) ? [x.session] : [])))
    this.memory.stale = this.memory.stale.filter((id) => !renewed.has(id))
    return kept.length
  }

  /**
   * Macht Tabs aus dem Briefkasten hier startklar; Tabs ohne Projektordner bleiben dort liegen. Mit `tolerant` fehlt eine
   * Session eben, deren Blöcke weg sind, sonst wirft das.
   */
  private async prepare(ws: Workspace, list: SharedTab[], tolerant: boolean): Promise<SyncedTab[]> {
    const { home } = this.deps
    const idle = await this.deps.idleTabs()
    const data = this.deps.data()
    const out: SyncedTab[] = []
    for (const x of list) {
      const groupId = x.project ? (this.memory.groups[x.project] ?? null) : null
      const g = data.groups.find((y) => y.id === groupId)
      if (x.project && !g && this.memory.base[`p:${x.project}`]?.value) continue
      const wanted = tabFolder(x, g?.cwd ?? null, home, this.platform)
      // Im Projektordner gibt es den Unterordner vielleicht (noch) nicht, etwa einen Worktree.
      const cwd =
        wanted && (wanted === g?.cwd || (await this.deps.isFolder(wanted))) ? wanted : (g?.cwd ?? home)
      const open = data.tabs.find((y) => y.id === x.id)
      let session = x.session
      let restart = false
      if (session) {
        const stored = ws.sessions[session]
        const known = this.memory.uploads[session]
        if (open && !idle.has(open.id)) {
          // Darin läuft gerade etwas: weder Transcript noch Terminal anfassen.
          restart = open.sessionId !== session || (!!stored && !same(known?.session, stored))
        } else {
          let got: 'same' | 'updated' | 'none' = 'none'
          if (stored)
            got = await this.download(session, stored, cwd).catch((e: unknown) => {
              if (tolerant && e instanceof SyncError && e.code === 'gone') return 'none' as const
              throw e
            })
          if (got === 'none' && (await this.deps.sessionStamp(session))) got = 'same'
          if (got === 'none') {
            this.memory.held[x.id] = session
            session = null
          } else restart = this.memory.stale.includes(session) || (!!open && open.sessionId !== session)
        }
      }
      out.push({
        id: x.id,
        groupId,
        sectionId: x.section,
        cwd,
        name: x.name,
        session,
        sessionName: x.sessionName,
        pins: x.pins,
        restart,
      })
    }
    return out
  }

  /** Ordner eines Projekts, das hier nicht gefunden wurde, von Hand gewählt. */
  locate(id: string, dir: string): Promise<SyncResult> {
    return this.exclusive(async (): Promise<SyncResult> => {
      const p = this.projects(this.memory.base).find(([x]) => x === id)?.[1]
      if (!p || this.memory.groups[id]) return { ok: false, error: t('sync:errors.gone') }
      this.adopt(id, dir, p)
      this.arrange(this.memory.base)
      this.remember()
      this.set({ missing: this.missing(this.memory.base) })
      try {
        const ws = parseWorkspace(this.memory.base[TABS]?.value)
        if (ws?.device === this.me) {
          const tabs = await this.prepare(
            ws,
            ws.tabs.filter((x) => x.project === id),
            true,
          )
          if (tabs.length) this.openTabs(tabs, [], null, await this.deps.idleTabs())
        }
      } catch (e) {
        return { ok: false, error: this.text(e) }
      } finally {
        this.changed()
      }
      return { ok: true }
    })
  }
}

const isDevice = (id: string): boolean => /^[\w-]{1,64}$/.test(id)

/** Angaben für die Gruppe hier, ohne die Hinweise auf den Ordner. */
const groupFields = (p: SharedProject): SyncedGroup => ({
  name: p.name,
  description: p.description,
  color: p.color,
  mark: p.mark,
  emoji: p.emoji,
  initials: p.initials,
  logo: p.logo,
  watermark: p.watermark,
  runs: p.runs,
  sections: p.sections,
})
