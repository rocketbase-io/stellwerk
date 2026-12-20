import { existsSync, readdirSync, readFileSync, renameSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { t } from '@shared/i18n'
import type { ActionRequest, LoadRequest, ViewModel } from '@shared/plugin-api'
import {
  PLUGIN_SCHEME,
  type ManifestView,
  type PluginInfo,
  type PluginManifest,
  type PluginRecord,
  type PluginSettings,
  type PluginsState,
  type PluginState,
  type PluginStatusItem,
  type PluginViewInfo,
  type PluginViewKey,
} from '@shared/plugins'
import { parseTheme, type ThemeDef } from '@shared/theme'
import { resolveInside } from '../files/guard'
import type { Store } from '../store'
import { createApi, type ApiDeps } from './api'
import { PluginStorage, type Crypto } from './data'
import {
  localize,
  MANIFEST_NAME,
  parseManifest,
  resolveViewUrl,
  settingValue,
  type ParsedManifest,
} from './manifest'
import { PluginProcess, type ForkHost } from './PluginProcess'
import { parseStatus, parseViewModel } from './viewModel'

/** Mitgelieferte Plugins, die ohne Zutun eingeschaltet sind. */
const DEFAULT_ON = new Set(['rocketbase.github'])
const LOG_LINES = 300
const RESTART_MS = 2000

export interface ServiceDeps {
  store: Store
  /** Mitgelieferte Plugins (`out/plugins`). */
  builtinDir: string
  /** App-Daten dieser Instanz. */
  userData: string
  lang(): string
  api: ApiDeps
  fork(id: string, dir: string): ForkHost
  crypto: Crypto
  onChange(): void
  /** Ein Plugin wird angehalten: seine Oberflächen verschwinden gleich. */
  onHalt(id: string): void
  onViewRefresh(key: PluginViewKey): void
  onWebviewMessage(key: PluginViewKey, data: unknown, groupId: string | null | undefined): void
}

interface Plugin {
  id: string
  dir: string
  record: PluginRecord
  manifest: PluginManifest | null
  texts: Record<string, string>
  error: string | null
  warnings: string[]
  themes: ThemeDef[]
  proc: PluginProcess | null
  state: 'stopped' | 'running' | 'failed'
  /** Grund des letzten Absturzes. */
  problem: string | null
  log: string[]
  storage: PluginStorage
  revision: number
}

const readJson = (file: string): unknown => {
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as unknown
  } catch {
    return null
  }
}

/** Texte eines Plugins: flache JSON-Datei je Sprache; Rückfall `pt-BR` → `pt` → Englisch. */
function readTexts(dir: string, lang: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const l of new Set(['en', lang.split('-')[0], lang])) {
    const raw = readJson(join(dir, 'locales', `${l}.json`))
    if (typeof raw === 'object' && raw !== null)
      for (const [k, v] of Object.entries(raw)) if (typeof v === 'string') out[k] = v
  }
  return out
}

export const viewKey = (pluginId: string, viewId: string): PluginViewKey => `plugin:${pluginId}/${viewId}`

/** Kennt alle Plugins, startet ihre Prozesse und beantwortet die Fragen der Oberfläche. */
/**
 * Gewählter Ordner oder sein Build: Fehlt das Skript aus `main`, liegt aber ein Plugin in `dist/` oder `out/`
 * (Quellordner einer Sub-App im Mono-Repo), wird dieses verlinkt.
 */
export function builtFolder(dir: string): string {
  const hasMain = (d: string): boolean => {
    try {
      const m = JSON.parse(readFileSync(join(d, MANIFEST_NAME), 'utf8')) as { main?: unknown }
      return typeof m.main !== 'string' || existsSync(join(d, m.main))
    } catch {
      return false
    }
  }
  if (hasMain(dir)) return dir
  return ['dist', 'out'].map((sub) => join(dir, sub)).find(hasMain) ?? dir
}

export class PluginService {
  private plugins = new Map<string, Plugin>()
  private status = new Map<string, PluginStatusItem>()
  /** Hosts der Remotes je Gruppe (für `when.remoteHosts`). */
  private hosts = new Map<string, { folder: string; at: number; hosts: string[] }>()
  private hostsBusy = false
  private stopped = false
  private revisions = 0

  constructor(private deps: ServiceDeps) {}

  get installDir(): string {
    return join(this.deps.userData, 'plugins')
  }

  // ---------- Laden ----------

  /** Alle Plugins neu einlesen (Start, Sprachwechsel). Laufende Prozesse enden. */
  load(): void {
    for (const p of this.plugins.values()) this.halt(p)
    this.plugins.clear()
    let builtin: string[] = []
    try {
      builtin = readdirSync(this.deps.builtinDir)
    } catch {
      // ohne mitgelieferte Plugins gebaut
    }
    for (const name of builtin) {
      const dir = join(this.deps.builtinDir, name)
      if (!existsSync(join(dir, MANIFEST_NAME))) continue
      const id = this.manifestIn(dir).manifest?.id ?? name
      const saved = this.deps.store.data.plugins[id]
      this.read(id, dir, {
        source: 'builtin',
        enabled: saved?.source === 'builtin' ? saved.enabled : DEFAULT_ON.has(id),
        permissions: [],
        path: null,
        repo: null,
      })
    }
    for (const [id, record] of Object.entries(this.deps.store.data.plugins)) {
      if (record.source === 'builtin' || this.plugins.has(id)) continue
      this.read(
        id,
        record.source === 'folder' ? builtFolder(record.path!) : join(this.installDir, id),
        record,
      )
    }
    this.deps.onChange()
  }

  /** Manifest eines Ordners mit aufgelösten Texten (für Rückfragen vor dem Installieren). */
  manifestIn(dir: string): ParsedManifest {
    if (!existsSync(join(dir, MANIFEST_NAME)))
      return { manifest: null, error: t('plugins:errors.noManifest', { dir }), warnings: [] }
    const r = parseManifest(readJson(join(dir, MANIFEST_NAME)))
    return { ...r, manifest: r.manifest && localize(r.manifest, readTexts(dir, this.deps.lang())) }
  }

  dir(id: string): string | null {
    return this.plugins.get(id)?.dir ?? null
  }

  private read(id: string, dir: string, record: PluginRecord): Plugin {
    const texts = readTexts(dir, this.deps.lang())
    const parsed = this.manifestIn(dir)
    let { error } = parsed
    if (parsed.manifest && parsed.manifest.id !== id)
      error = `the id changed from ${id} to ${parsed.manifest.id}`
    const manifest = error ? null : parsed.manifest
    const warnings = [...parsed.warnings]
    const themes: ThemeDef[] = []
    for (const raw of manifest?.themes ?? []) {
      const r = parseTheme(raw, id)
      warnings.push(...r.warnings)
      if (r.theme && !themes.some((x) => x.id === r.theme!.id)) {
        r.theme.label = r.theme.label.replace(/^%([\w.-]+)%$/, (all, k: string) => texts[k] ?? all)
        themes.push(r.theme)
      }
    }
    const plugin: Plugin = {
      id,
      dir,
      record:
        record.source === 'builtin' && manifest ? { ...record, permissions: manifest.permissions } : record,
      manifest,
      texts,
      error,
      warnings,
      themes,
      proc: null,
      state: 'stopped',
      problem: null,
      log: this.plugins.get(id)?.log ?? [],
      revision: ++this.revisions,
      storage: new PluginStorage(join(this.deps.userData, 'plugin-data', id), this.deps.crypto),
    }
    this.plugins.set(id, plugin)
    return plugin
  }

  // ---------- Zustand ----------

  private missing(p: Plugin): string[] {
    return p.manifest?.permissions.filter((x) => !p.record.permissions.includes(x)) ?? []
  }

  private active(p: Plugin): p is Plugin & { manifest: PluginManifest } {
    return p.record.enabled && p.manifest !== null && this.missing(p).length === 0
  }

  private stateOf(p: Plugin): PluginState {
    if (!p.manifest) return 'invalid'
    if (!p.record.enabled) return 'off'
    if (this.missing(p).length) return 'consent'
    return p.state === 'failed' ? 'failed' : p.state === 'running' ? 'running' : 'ready'
  }

  private settings(p: Plugin): PluginSettings {
    const saved = this.deps.store.data.pluginSettings[p.id] ?? {}
    const out: PluginSettings = {}
    for (const s of p.manifest?.settings ?? [])
      if (s.type !== 'secret') out[s.key] = settingValue(s, saved[s.key])
    return out
  }

  private info(p: Plugin): PluginInfo {
    const values = this.settings(p)
    return {
      id: p.id,
      name: p.manifest?.name ?? p.id,
      version: p.manifest?.version ?? '',
      description: p.manifest?.description ?? '',
      author: p.manifest?.author ?? '',
      homepage: p.manifest?.homepage ?? null,
      source: p.record.source,
      origin: p.record.source === 'folder' ? p.record.path : p.record.repo,
      state: this.stateOf(p),
      error: p.error ?? p.problem,
      warnings: p.warnings,
      permissions: p.manifest?.permissions ?? [],
      themes: p.themes.map((x) => x.label),
      // Bei Zugangsdaten erfährt der Renderer nur, ob etwas gespeichert ist.
      settings: (p.manifest?.settings ?? []).map((s) => ({
        ...s,
        value: s.type === 'secret' ? p.storage.hasSecret(s.key) : values[s.key],
      })),
    }
  }

  private viewInfo(p: Plugin & { manifest: PluginManifest }, v: ManifestView): PluginViewInfo {
    return {
      key: viewKey(p.id, v.id),
      pluginId: p.id,
      pluginName: p.manifest.name,
      type: v.type,
      scope: v.scope,
      title: v.title,
      icon: v.icon,
      groups:
        v.remoteHosts && v.scope === 'project'
          ? [...this.hosts].filter(([, h]) => h.hosts.some((x) => v.remoteHosts!.includes(x))).map(([g]) => g)
          : null,
      src: v.entry ? `${PLUGIN_SCHEME}://${p.id}/${v.entry}` : null,
      revision: p.revision,
    }
  }

  state(): PluginsState {
    const all = [...this.plugins.values()]
    const on = all.filter((p) => this.active(p))
    return {
      plugins: all.map((p) => this.info(p)).sort((a, b) => a.name.localeCompare(b.name)),
      views: on.flatMap((p) => p.manifest.views.map((v) => this.viewInfo(p, v))),
      commands: on.flatMap((p) =>
        p.manifest.commands.map((c) => ({ pluginId: p.id, pluginName: p.manifest.name, ...c })),
      ),
      status: [...this.status.values()],
      languageServers: on.flatMap((p) =>
        p.manifest.languageServers.map(({ command: _c, args: _a, id, ...rest }) => ({
          ...rest,
          key: `plugin:${p.id}/${id}` as const,
          pluginId: p.id,
        })),
      ),
    }
  }

  /** Startbefehl eines Plugin-Sprachservers – nur bei eingeschaltetem Plugin mit Zustimmung zu `exec:<command>`. */
  languageServer(key: string): { command: string; args: string[]; extensions: string[] } | null {
    const m = /^plugin:([a-z0-9.-]+)\/([a-z0-9-]+)$/.exec(key)
    const p = m ? this.plugins.get(m[1]) : undefined
    if (!p || !this.active(p)) return null
    const ls = p.manifest.languageServers.find((x) => x.id === m![2])
    if (!ls || !p.record.permissions.includes(`exec:${ls.command}`)) return null
    return { command: ls.command, args: ls.args, extensions: ls.extensions }
  }

  themes(): ThemeDef[] {
    return [...this.plugins.values()].filter((p) => this.active(p)).flatMap((p) => p.themes)
  }

  log(id: string): string[] {
    return this.plugins.get(id)?.log ?? []
  }

  has(id: string): boolean {
    return this.plugins.has(id)
  }

  // ---------- Verwaltung ----------

  private save(p: Plugin): void {
    this.deps.store.update((d) => {
      d.plugins[p.id] = { ...p.record }
    })
  }

  /** Einschalten heißt: den Rechten aus dem Manifest zustimmen (der Aufrufer hat gefragt). */
  setEnabled(id: string, on: boolean): void {
    const p = this.plugins.get(id)
    if (!p) return
    p.record = {
      ...p.record,
      enabled: on,
      permissions: on ? (p.manifest?.permissions ?? []) : p.record.permissions,
    }
    this.save(p)
    this.halt(p)
    p.problem = null
    if (on) this.startIfNeeded(p)
    this.deps.onChange()
  }

  /** Rechte, denen noch nicht zugestimmt wurde. */
  newPermissions(id: string): string[] {
    const p = this.plugins.get(id)
    return p ? this.missing(p) : []
  }

  /** Plugin aufnehmen oder ersetzen; startet es. Der Aufrufer hat die Rechte bestätigen lassen. */
  add(id: string, dir: string, record: Omit<PluginRecord, 'enabled' | 'permissions'>): void {
    const old = this.plugins.get(id)
    if (old?.record.source === 'builtin') throw new Error(t('plugins:errors.builtinId', { id }))
    if (old) this.halt(old)
    const p = this.read(id, dir, { ...record, enabled: true, permissions: [] })
    p.record = { ...p.record, permissions: p.manifest?.permissions ?? [] }
    this.save(p)
    this.startIfNeeded(p)
    this.deps.onChange()
  }

  /** Entpacktes Plugin aus einem GitHub-Release an seinen Platz verschieben und aufnehmen (ersetzt eine alte Version). */
  install(id: string, from: string, repo: string): void {
    const old = this.plugins.get(id)
    if (old?.record.source === 'builtin') throw new Error(t('plugins:errors.builtinId', { id }))
    if (old) this.halt(old)
    const dir = join(this.installDir, id)
    rmSync(dir, { recursive: true, force: true })
    renameSync(from, dir)
    this.add(id, dir, { source: 'github', path: null, repo })
  }

  /** Dateien neu einlesen (Ordner-Plugin geändert) und Prozess neu starten. */
  reload(id: string): void {
    const p = this.plugins.get(id)
    if (!p) return
    this.halt(p)
    const dir = p.record.source === 'folder' && p.record.path ? builtFolder(p.record.path) : p.dir
    this.startIfNeeded(this.read(id, dir, p.record))
    this.deps.onChange()
  }

  /** Entfernen samt gespeicherter Daten. Ein verlinkter Ordner bleibt auf der Platte. */
  remove(id: string): void {
    const p = this.plugins.get(id)
    if (!p || p.record.source === 'builtin') return
    this.halt(p)
    this.plugins.delete(id)
    this.deps.store.update((d) => {
      delete d.plugins[id]
      delete d.pluginSettings[id]
    })
    p.storage.remove()
    if (p.record.source === 'github') rmSync(join(this.installDir, id), { recursive: true, force: true })
    this.deps.onChange()
  }

  async setSetting(id: string, key: string, value: unknown): Promise<void> {
    const p = this.plugins.get(id)
    const s = p?.manifest?.settings.find((x) => x.key === key)
    if (!p || !s) return
    if (s.type === 'secret') {
      await p.storage.setSecret(key, typeof value === 'string' && value ? value : null)
    } else {
      const clean = settingValue(s, value)
      this.deps.store.update((d) => {
        d.pluginSettings[id] = { ...d.pluginSettings[id], [key]: clean }
      })
    }
    p.proc?.event('settings.changed', [this.settings(p)])
    this.deps.onChange()
  }

  // ---------- Prozess ----------

  /** Plugins mit `activation: startup` starten (nach dem Wiederherstellen der Tabs). */
  startup(): void {
    for (const p of this.plugins.values()) this.startIfNeeded(p)
  }

  private startIfNeeded(p: Plugin): void {
    // Nach einem Neuladen kann hier noch der alte Stand ankommen (Neustart nach Absturz).
    if (this.stopped || this.plugins.get(p.id) !== p) return
    if (!this.active(p) || !p.manifest.main || p.manifest.activation !== 'startup') return
    this.process(p)
      .start()
      .catch((e) => this.note(p, String(e)))
  }

  private note(p: Plugin, text: string): void {
    const lines = text.split('\n').filter((l) => l.trim())
    p.log.push(...lines.map((l) => `${new Date().toISOString().slice(11, 19)} ${l.slice(0, 2000)}`))
    if (p.log.length > LOG_LINES) p.log.splice(0, p.log.length - LOG_LINES)
  }

  private process(p: Plugin): PluginProcess {
    if (this.stopped || !this.active(p) || !p.manifest.main) throw new Error(t('plugins:errors.notActive'))
    if (p.proc) return p.proc
    const { manifest } = p
    const api = createApi(p.record.permissions, this.deps.api, {
      settings: () => this.settings(p),
      storageGet: (k) => p.storage.get(k),
      storageSet: (k, v) => p.storage.set(k, v),
      secretGet: (k) => p.storage.secret(k),
      secretSet: (k, v) => p.storage.setSecret(k, v),
    })
    p.proc = new PluginProcess({
      fork: this.deps.fork(p.id, p.dir),
      init: () => ({
        id: p.id,
        main: resolveInside(p.dir, manifest.main!),
        lang: this.deps.lang(),
        dataDir: p.storage.files,
        texts: p.texts,
      }),
      onCall: api,
      onEvent: (name, args) => this.onEvent(p, name, args),
      onLog: (text) => this.note(p, text),
      onState: (state, error) => {
        p.state = state
        p.problem = error
        if (state !== 'running') this.clearStatus(p.id)
        this.deps.onChange()
        // Nach einem Absturz laufen Plugins mit Dauerbetrieb von selbst wieder an, andere beim nächsten Öffnen.
        if (state === 'stopped' && error) setTimeout(() => this.startIfNeeded(p), RESTART_MS)
      },
    })
    return p.proc
  }

  private halt(p: Plugin): void {
    const { proc } = p
    p.proc = null
    this.deps.onHalt(p.id)
    proc?.stop()
    p.state = 'stopped'
    this.clearStatus(p.id)
  }

  /** Beim Beenden der App. */
  stopAll(): void {
    this.stopped = true
    for (const p of this.plugins.values()) this.halt(p)
  }

  private clearStatus(id: string): void {
    for (const k of this.status.keys()) if (k.startsWith(`${id}/`)) this.status.delete(k)
  }

  private onEvent(p: Plugin, name: string, args: unknown[]): void {
    const m = p.manifest
    if (!m) return
    if (name === 'status.set') {
      const item = m.statusItems.find((x) => x.id === args[0])
      if (!item) return this.note(p, `status.set: "${String(args[0])}" is not in contributes.statusItems`)
      const id = `${p.id}/${item.id}`
      const v = (args[1] ?? null) as Record<string, unknown> | null
      const before = JSON.stringify(this.status.get(id))
      if (!v || typeof v.text !== 'string' || !v.text) this.status.delete(id)
      else
        this.status.set(id, {
          id,
          text: v.text.slice(0, 60),
          level: parseStatus(v.level) ?? null,
          tooltip: typeof v.tooltip === 'string' ? v.tooltip.slice(0, 300) : m.name,
          view: item.view ? viewKey(p.id, item.view) : null,
        })
      if (JSON.stringify(this.status.get(id)) !== before) this.deps.onChange()
      return
    }
    const view = m.views.find((x) => x.id === args[0])
    if (!view) return this.note(p, `${name}: unknown view "${String(args[0])}"`)
    if (name === 'view.refresh') this.deps.onViewRefresh(viewKey(p.id, view.id))
    if (name === 'webview.post') {
      const g = args[2]
      this.deps.onWebviewMessage(
        viewKey(p.id, view.id),
        args[1],
        typeof g === 'string' || g === null ? g : undefined,
      )
    }
  }

  // ---------- Ansichten und Befehle ----------

  private find(
    key: string,
    type: ManifestView['type'],
  ): { p: Plugin & { manifest: PluginManifest }; view: ManifestView } {
    const [, id, viewId] = /^plugin:([^/]+)\/(.+)$/.exec(key) ?? []
    const p = this.plugins.get(id)
    const view = p?.manifest?.views.find((v) => v.id === viewId && v.type === type)
    if (!p || !view || !this.active(p)) throw new Error(t('plugins:errors.notActive'))
    return { p, view }
  }

  async loadView(key: string, req: LoadRequest): Promise<ViewModel> {
    const { p, view } = this.find(key, 'list')
    return parseViewModel(await this.process(p).call('view.load', [view.id, req]))
  }

  async viewAction(key: string, req: ActionRequest): Promise<void> {
    const { p, view } = this.find(key, 'list')
    await this.process(p).call('view.action', [view.id, req], 120_000)
  }

  async runCommand(pluginId: string, id: string, groupId: string | null): Promise<void> {
    const p = this.plugins.get(pluginId)
    if (!p?.manifest?.commands.some((c) => c.id === id)) throw new Error(t('plugins:errors.notActive'))
    await this.process(p).call('command.run', [id, groupId], 120_000)
  }

  /** Nachricht aus einer `webview` an ihr Plugin. Startet es, falls es noch nicht läuft. */
  async webviewMessage(key: string, data: unknown, groupId: string | null): Promise<void> {
    const { p, view } = this.find(key, 'webview')
    const proc = this.process(p)
    await proc.start()
    proc.event('webview.message', [view.id, { groupId, data }])
  }

  /** Datei einer `webview` (Protokoll `stellwerk-plugin:`); wirft bei Pfaden außerhalb des Plugins. */
  file(pluginId: string, path: string): string | null {
    const p = this.plugins.get(pluginId)
    if (!p || !this.active(p) || !p.manifest.views.some((v) => v.type === 'webview')) return null
    return resolveInside(p.dir, path)
  }

  async viewUrl(key: string, groupId: string | null): Promise<{ url: string; hosts: string[] } | null> {
    const { p, view } = this.find(key, 'url')
    const project = groupId ? await this.deps.api.project(groupId) : null
    const remote = project?.remotes.find((r) => r.name === 'origin') ?? project?.remotes[0]
    return resolveViewUrl(
      view,
      this.settings(p),
      project && {
        name: project.name,
        branch: project.branch,
        repo: remote?.path ?? null,
        host: remote?.host ?? null,
      },
    )
  }

  // ---------- Projekte ----------

  /** Gruppen haben sich geändert: Remotes für `when.remoteHosts` nachlesen (höchstens einmal je Minute und Ordner). */
  async groupsChanged(groups: { id: string; cwd: string }[]): Promise<void> {
    const wanted = [...this.plugins.values()].some(
      (p) => this.active(p) && p.manifest.views.some((v) => v.remoteHosts),
    )
    if (!wanted || this.hostsBusy) return
    this.hostsBusy = true
    try {
      let changed = false
      const ids = new Set(groups.map((g) => g.id))
      for (const id of this.hosts.keys()) if (!ids.has(id)) changed = this.hosts.delete(id) || changed
      for (const g of groups) {
        const hit = this.hosts.get(g.id)
        if (hit && hit.folder === g.cwd && Date.now() - hit.at < 60_000) continue
        const hosts = (await this.deps.api.project(g.id))?.remotes.map((r) => r.host) ?? []
        if (hosts.join() !== (hit?.hosts ?? []).join()) changed = true
        this.hosts.set(g.id, { folder: g.cwd, at: Date.now(), hosts })
      }
      if (changed) this.deps.onChange()
    } finally {
      this.hostsBusy = false
    }
  }
}
