import { normalizeHost } from '@shared/host'
import { isLanguageChoice, type LanguageChoice } from '@shared/i18n'
import { normalizeProjectBar, type ProjectBarSettings } from '@shared/projectBar'
import { cleanEmoji, cleanInitials, cleanLogoPath, isProjectColor, pickProjectColor } from '@shared/project'
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { isBusyError, replaceFileSync } from './files/replace'
import { cleanRuns } from '@shared/run'
import { isUpdateChannel, type UpdateChannel } from '@shared/update'
import type { PluginRecord, PluginSettings } from '@shared/plugins'
import { normalizeStats, type StatsSettings } from '@shared/stats'
import { normalizeSync, type SyncSettings } from '@shared/sync'
import { normalizeRemote, type RemoteSettings } from '@shared/remote'
import {
  isDarkPalette,
  isLookStyle,
  isProjectMarkKind,
  type DarkPalettes,
  type LookStyle,
  type PinnedLink,
  type ResumeEntry,
  type TabGroup,
  type TabSection,
} from '@shared/types'

export interface StoredTab {
  id: string
  cwd: string
  customName: string | null
  /** Gruppe (Projekt), in der der Tab steht; null = ohne Gruppe. */
  groupId: string | null
  /** Untergruppe innerhalb der Gruppe; null = direkt in der Gruppe. */
  sectionId: string | null
  /** Zuletzt im Tab erkannte Claude-Session; wird beim Start fortgesetzt. */
  sessionId: string | null
  /** Am Tab angeheftete Links. */
  pins: PinnedLink[]
}

/** Angeheftete Links aus dem Store: nur http(s), ohne Doppelte, begrenzt. */
export function normalizePins(raw: unknown): PinnedLink[] {
  if (!Array.isArray(raw)) return []
  const out: PinnedLink[] = []
  for (const p of raw) {
    if (!isObj(p)) continue
    const url = typeof p.url === 'string' ? p.url.trim() : ''
    if (!/^https?:\/\//i.test(url) || url.length > 2000 || out.some((x) => x.url === url)) continue
    const title = typeof p.title === 'string' && p.title.trim() ? p.title.trim().slice(0, 200) : url
    out.push({ url, title })
  }
  return out.slice(0, MAX_PINS)
}
export const MAX_PINS = 20

/** Zeitraum, in dem eine Claude-Session in einem stellwerk-Tab einer Gruppe lief (Grundlage der Zeiterfassung). */
export interface SessionSpan {
  sessionId: string
  groupId: string
  from: number
  to: number
}

/** Plugins aus dem Store: unbekannte oder unvollständige Einträge fallen weg. */
function normalizePlugins(raw: unknown): Record<string, PluginRecord> {
  const out: Record<string, PluginRecord> = {}
  if (!isObj(raw)) return out
  for (const [id, r] of Object.entries(raw)) {
    if (!/^[a-z0-9-]+\.[a-z0-9-]+$/.test(id) || !isObj(r)) continue
    const source = (['builtin', 'folder', 'github'] as const).find((x) => x === r.source)
    const path = s(r.path)
    const repo = s(r.repo)
    if (!source || (source === 'folder' && !path) || (source === 'github' && !repo)) continue
    out[id] = {
      source,
      enabled: r.enabled === true,
      permissions: Array.isArray(r.permissions)
        ? r.permissions.filter((x): x is string => typeof x === 'string')
        : [],
      path,
      repo,
    }
  }
  return out
}

/** Werte der Plugin-Einstellungen; gegen das Manifest prüft erst `settingValue` beim Lesen. */
function normalizePluginSettings(raw: unknown): Record<string, PluginSettings> {
  const out: Record<string, PluginSettings> = {}
  if (!isObj(raw)) return out
  for (const [id, values] of Object.entries(raw)) {
    if (!/^[a-z0-9-]+\.[a-z0-9-]+$/.test(id) || !isObj(values)) continue
    out[id] = {}
    for (const [k, v] of Object.entries(values))
      if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') out[id][k] = v
  }
  return out
}

export interface WindowBounds {
  x?: number
  y?: number
  width: number
  height: number
}

export interface StoreData {
  version: 1
  tabs: StoredTab[]
  /** Gruppen in Anzeigereihenfolge; leere Gruppen bleiben bestehen, bis der Nutzer sie löscht. */
  groups: TabGroup[]
  activeTabId: string | null
  window: WindowBounds | null
  sidebarWidth: number
  /** Benachrichtigungen (Fertig/Nachfrage) anzeigen. */
  notifications: boolean
  /** Kanal der Updates; null = nach der laufenden Version (Vorabversion → Vorab). */
  updateChannel: UpdateChannel | null
  /** Updates von selbst suchen und laden. */
  autoUpdate: boolean
  /** Remotes der offenen Projekte im Hintergrund abrufen (`git/autofetch.ts`). */
  autoFetch: boolean
  /** Limits über eine eigene Claude-Statusline live mitlesen. */
  liveLimits: boolean
  /** Claude-Sessions einer Gruppe per Hook voneinander wissen lassen. */
  groupSync: boolean
  /** Eigene Namen für Claude-Sessions (Quelle der Wahrheit für stellwerk). */
  sessionNames: Record<string, string>
  history: ResumeEntry[]
  /** Zeiterfassung: wann welche Session in welcher Gruppe lief. Wird nicht aufgeräumt. */
  sessionSpans: SessionSpan[]
  /** Zeitblöcke von Claude zusammenfassen lassen (`claude -p`). */
  timeSummaries: boolean
  /** Erscheinungsbild (→ `nativeTheme.themeSource`). */
  appearance: Appearance
  /** Stil der Oberfläche (Classic, IDE, Web-App). */
  look: LookStyle
  /** Farbschema im Dunkelmodus je Stil (Grau wie IntelliJ oder Blau); ohne Eintrag gilt `defaultPalette`. */
  darkPalette: DarkPalettes
  /** Theme aus einem Plugin (`<plugin>/<theme>`), null = nur der Stil. Bleibt stehen, wenn das Plugin gerade fehlt. */
  theme: string | null
  /** Stil beim ersten Start gewählt (sonst zeigt der Renderer die Auswahl). */
  lookChosen: boolean
  /** Einträge am Projekt in der Seitenleiste (Menü Darstellung, Rechtsklick auf die Symbole). */
  projectBar: ProjectBarSettings
  /** Sprache der Oberfläche: `system` oder ein Sprachcode wie `de`. */
  language: LanguageChoice
  /** Installierte Plugins und abweichend geschaltete mitgelieferte. */
  plugins: Record<string, PluginRecord>
  pluginSettings: Record<string, PluginSettings>
  /** Geräte im lokalen Netz (`main/remote/`): eigene Kennung, gekoppelte Geräte, verschlüsselter Schlüssel. */
  remote: RemoteSettings
  /** Sync über den Briefkasten (`main/sync/`): Adresse, Kennung, verschlüsselter Schlüssel. */
  sync: SyncSettings
  /** Anonyme Nutzungsdaten; aus, bis der Nutzer zustimmt. Kommt nie über den Sync. */
  stats: StatsSettings
}

export type Appearance = 'system' | 'light' | 'dark'

export const DEFAULT_STORE: StoreData = {
  version: 1,
  tabs: [],
  groups: [],
  activeTabId: null,
  window: null,
  sidebarWidth: 260,
  notifications: true,
  updateChannel: null,
  autoUpdate: true,
  autoFetch: true,
  liveLimits: true,
  groupSync: true,
  sessionNames: {},
  history: [],
  sessionSpans: [],
  timeSummaries: true,
  appearance: 'dark',
  // Aussehen vorerst fest IDE (Grau wie IntelliJ); beim ersten Start nur die Wahl hell/dunkel.
  look: 'app-ide',
  darkPalette: {},
  theme: null,
  lookChosen: false,
  projectBar: normalizeProjectBar(undefined),
  language: 'system',
  plugins: {},
  pluginSettings: {},
  remote: normalizeRemote(null),
  sync: normalizeSync(null),
  stats: normalizeStats(null),
}

const s = (v: unknown): string | null => (typeof v === 'string' && v ? v : null)
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null

function normalizeSections(raw: unknown): TabSection[] {
  const out: TabSection[] = []
  if (!Array.isArray(raw)) return out
  for (const x of raw.filter(isObj)) {
    const id = s(x.id)
    const name = s(x.name)
    if (id && name && !out.some((o) => o.id === id)) out.push({ id, name, collapsed: x.collapsed === true })
  }
  return out
}

/** Prüft gespeicherte Daten und ersetzt Unbrauchbares durch Standardwerte. */
export function normalizeStore(raw: unknown): StoreData {
  if (!isObj(raw)) return structuredClone(DEFAULT_STORE)
  const groups: TabGroup[] = []
  if (Array.isArray(raw.groups)) {
    for (const g of raw.groups.filter(isObj)) {
      const id = s(g.id)
      const name = s(g.name)
      const cwd = s(g.cwd)
      if (id && name && cwd && !groups.some((x) => x.id === id))
        groups.push({
          id,
          name,
          cwd,
          collapsed: g.collapsed === true,
          description: typeof g.description === 'string' ? g.description : '',
          sections: normalizeSections(g.sections),
          // Ältere Daten ohne Farbe: fest nach Reihenfolge und Name vergeben (gleiches Ergebnis bei jedem Laden).
          color: isProjectColor(g.color)
            ? g.color
            : pickProjectColor(
                groups.map((x) => x.color),
                id,
              ),
          mark: isProjectMarkKind(g.mark) ? g.mark : 'logo',
          emoji: cleanEmoji(g.emoji),
          initials: cleanInitials(g.initials),
          watermark: g.watermark === true,
          logo: cleanLogoPath(g.logo),
          runs: cleanRuns(g.runs),
          ...(normalizeHost(g.host) ? { host: normalizeHost(g.host)! } : {}),
          ...(normalizeHost(g.host) && s(g.devcontainer) ? { devcontainer: s(g.devcontainer)! } : {}),
        })
    }
  }
  const tabs: StoredTab[] = Array.isArray(raw.tabs)
    ? raw.tabs.filter(isObj).flatMap((t) => {
        const id = s(t.id)
        const cwd = s(t.cwd)
        return id && cwd
          ? [
              {
                id,
                cwd,
                customName: s(t.customName),
                groupId: s(t.groupId),
                sectionId: s(t.sectionId),
                sessionId: s(t.sessionId),
                pins: normalizePins(t.pins),
              },
            ]
          : []
      })
    : []
  const history: ResumeEntry[] = Array.isArray(raw.history)
    ? raw.history.filter(isObj).flatMap((h) => {
        const sessionId = s(h.sessionId)
        const cwd = s(h.cwd)
        if (!sessionId || !cwd) return []
        return [
          {
            sessionId,
            cwd,
            name: s(h.name),
            title: s(h.title),
            branch: s(h.branch),
            closedAt: typeof h.closedAt === 'number' ? h.closedAt : 0,
            ...(normalizeHost(h.host) ? { host: normalizeHost(h.host)! } : {}),
          },
        ]
      })
    : []
  const sessionSpans: SessionSpan[] = Array.isArray(raw.sessionSpans)
    ? raw.sessionSpans.filter(isObj).flatMap((x) => {
        const sessionId = s(x.sessionId)
        const groupId = s(x.groupId)
        const from = typeof x.from === 'number' ? x.from : NaN
        const to = typeof x.to === 'number' ? x.to : NaN
        return sessionId && groupId && from <= to ? [{ sessionId, groupId, from, to }] : []
      })
    : []
  const w = isObj(raw.window) ? raw.window : null
  const sessionNames: Record<string, string> = {}
  if (isObj(raw.sessionNames)) {
    for (const [k, v] of Object.entries(raw.sessionNames)) if (s(v)) sessionNames[k] = v as string
  }
  const data: StoreData = {
    version: 1,
    tabs,
    groups,
    activeTabId: s(raw.activeTabId),
    window:
      w && typeof w.width === 'number' && typeof w.height === 'number'
        ? {
            width: w.width,
            height: w.height,
            x: typeof w.x === 'number' ? w.x : undefined,
            y: typeof w.y === 'number' ? w.y : undefined,
          }
        : null,
    sidebarWidth: typeof raw.sidebarWidth === 'number' ? Math.min(520, Math.max(180, raw.sidebarWidth)) : 260,
    notifications: raw.notifications !== false,
    updateChannel: isUpdateChannel(raw.updateChannel) ? raw.updateChannel : null,
    autoUpdate: raw.autoUpdate !== false,
    autoFetch: raw.autoFetch !== false,
    liveLimits: raw.liveLimits !== false,
    groupSync: raw.groupSync !== false,
    sessionNames,
    history,
    sessionSpans,
    timeSummaries: raw.timeSummaries !== false,
    // Standard dunkel; „System“ bleibt, wenn es bewusst gewählt wurde.
    appearance: raw.appearance === 'light' || raw.appearance === 'system' ? raw.appearance : 'dark',
    // Vorerst gibt es nur IDE – ein früher gewählter Stil gilt nicht mehr.
    look: 'app-ide',
    darkPalette: normalizePalettes(raw.darkPalette),
    theme: s(raw.theme),
    // Bestehende Nutzer sehen die Auswahl nicht.
    lookChosen: raw.lookChosen !== false,
    projectBar: normalizeProjectBar(raw.projectBar),
    language: isLanguageChoice(raw.language) ? raw.language : 'system',
    plugins: normalizePlugins(raw.plugins),
    pluginSettings: normalizePluginSettings(raw.pluginSettings),
    remote: normalizeRemote(raw.remote),
    sync: normalizeSync(raw.sync),
    stats: normalizeStats(raw.stats),
  }
  pruneStore(data)
  return data
}

/** Farbschema je Stil; ein einzelner Wert stammt aus der Zeit, als nur der Stil IDE eine Wahl hatte. */
function normalizePalettes(raw: unknown): DarkPalettes {
  if (isDarkPalette(raw)) return { 'app-ide': raw }
  const out: DarkPalettes = {}
  if (raw && typeof raw === 'object')
    for (const [style, value] of Object.entries(raw))
      if (isLookStyle(style) && isDarkPalette(value)) out[style] = value
  return out
}

/**
 * Entfernt verwaiste Verweise, damit sich keine Altdaten ansammeln:
 * Tabs, deren Gruppe (Untergruppe) es nicht mehr gibt, landen ohne sie; Session-Namen bleiben nur,
 * solange ein offener Tab oder ein Eintrag unter „Wiederaufnehmen“ die Session nennt.
 * Muss nach jeder Änderung an Tabs, Gruppen oder Verlauf laufen.
 */
export function pruneStore(d: StoreData): void {
  const groupIds = new Set(d.groups.map((g) => g.id))
  for (const t of d.tabs) if (t.groupId && !groupIds.has(t.groupId)) t.groupId = null
  for (const t of d.tabs) {
    const g = t.groupId ? d.groups.find((x) => x.id === t.groupId) : undefined
    if (t.sectionId && !g?.sections.some((x) => x.id === t.sectionId)) t.sectionId = null
  }
  const used = new Set<string>()
  for (const t of d.tabs) if (t.sessionId) used.add(t.sessionId)
  for (const h of d.history) used.add(h.sessionId)
  for (const k of Object.keys(d.sessionNames)) if (!used.has(k)) delete d.sessionNames[k]
  if (d.activeTabId && !d.tabs.some((t) => t.id === d.activeTabId)) d.activeTabId = d.tabs[0]?.id ?? null
}

/** JSON-Datei mit verzögertem, atomarem Schreiben. */
export class Store {
  data: StoreData
  private timer: NodeJS.Timeout | null = null

  constructor(private file: string) {
    let raw: unknown = null
    try {
      raw = JSON.parse(readFileSync(file, 'utf8'))
    } catch {
      // erste Nutzung oder kaputte Datei
    }
    this.data = normalizeStore(raw)
  }

  update(fn: (d: StoreData) => void): void {
    fn(this.data)
    if (this.timer) clearTimeout(this.timer)
    this.timer = setTimeout(() => this.flush(), 400)
  }

  /** Schreibt sofort; false = ging nicht. */
  flush(): boolean {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    try {
      mkdirSync(dirname(this.file), { recursive: true })
      const tmp = `${this.file}.tmp`
      const json = JSON.stringify(this.data, null, 2)
      writeFileSync(tmp, json)
      try {
        replaceFileSync(tmp, this.file)
      } catch (e) {
        // Windows: ein anderes Programm (Virenscanner, Sicherung) hält die Datei länger offen und sperrt nur das
        // Ersetzen. Dann direkt hineinschreiben – nicht atomar, aber der Stand ginge sonst verloren.
        if (!isBusyError(e)) throw e
        writeFileSync(this.file, json)
        rmSync(tmp, { force: true })
      }
      return true
    } catch (e) {
      console.error('[stellwerk] Speichern fehlgeschlagen', e)
      return false
    }
  }
}
