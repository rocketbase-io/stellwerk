import { isDeepStrictEqual } from 'node:util'
import { posix, win32 } from 'node:path'
import { isAbsPath, isWinPath } from '@shared/paths'
import { cleanEmoji, cleanInitials, cleanLogoPath, isProjectColor } from '@shared/project'
import { cleanRuns } from '@shared/run'
import { isProjectMarkKind, type TabGroup } from '@shared/types'
import { SESSION_ID_RE } from '../claude/sessionFiles'
import { normalizePins, type StoredTab } from '../store'

// Inhalt des Briefkastens: ein Eintrag je Einstellung und Projekt mit dem Zeitpunkt seiner letzten Änderung. Der neuere
// gewinnt. Alles hier ist reine Rechnung; Netz und Platte liegen in `SyncService.ts`.

export interface Entry {
  at: number
  /** null = gelöscht (Projekt). */
  value: unknown
}
/** Schlüssel: `s:` Einstellung aus dem Store, `r:` aus dem Renderer, `p:` Projekt, dazu `order` und `tabs`. */
export type Entries = Record<string, Entry>
export interface SyncDoc {
  v: 1
  entries: Entries
}

export const TABS = 'tabs'
export const ORDER = 'order'

const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)
const str = (v: unknown, max = 500): string | null =>
  typeof v === 'string' && v && v.length <= max ? v : null
const ID_RE = /^[\w-]{1,64}$/
export const isId = (v: unknown): v is string => typeof v === 'string' && ID_RE.test(v)

export function parseDoc(raw: unknown): SyncDoc | null {
  if (!isObj(raw) || raw.v !== 1 || !isObj(raw.entries)) return null
  const entries: Entries = {}
  for (const [k, e] of Object.entries(raw.entries))
    if (k !== '__proto__' && isObj(e) && typeof e.at === 'number' && Number.isFinite(e.at) && 'value' in e)
      entries[k] = { at: e.at, value: e.value }
  return { v: 1, entries }
}

/** Vergleich über JSON: Schlüssel mit `undefined` zählen nicht. */
export const same = (a: unknown, b: unknown): boolean =>
  isDeepStrictEqual(JSON.parse(JSON.stringify(a ?? null)), JSON.parse(JSON.stringify(b ?? null)))

/**
 * Führt drei Stände zusammen: `base` = zuletzt abgeglichen, `local` = was hier gerade gilt, `remote` = Briefkasten.
 * Was hier seit `base` geändert wurde, bekommt die Zeit `now` und gewinnt. Ohne `base` (erstes Mal) gilt der Briefkasten,
 * Eigenes kommt nur dazu. Schlüssel, die diese Version nicht kennt, bleiben unangetastet.
 */
export function merge(base: Entries, local: Record<string, unknown>, remote: Entries, now: number): Entries {
  const out: Entries = {}
  for (const k of new Set([...Object.keys(base), ...Object.keys(remote)])) {
    const [b, r] = [base[k], remote[k]]
    // Älter als der eigene letzte Stand: der Dienst hat etwas Altes geliefert, das gilt nicht.
    out[k] = !b ? r : !r || r.at < b.at ? b : r
  }
  for (const [k, value] of Object.entries(local)) {
    const changed = base[k] ? !same(value, base[k].value) : !out[k]
    if (changed && !(out[k] && same(value, out[k].value)))
      out[k] = { at: Math.max(now, (out[k]?.at ?? 0) + 1), value }
  }
  return out
}

/**
 * Reihenfolge der Projekte: was hier zu sehen ist, steht wie hier; Projekte, die es hier nicht gibt, behalten ihren Platz.
 */
export function mergeOrder(shared: readonly string[], local: readonly string[]): string[] {
  const here = new Set(local)
  const queue = local.filter((id) => shared.includes(id))
  const out = shared.map((id) => (here.has(id) ? queue.shift()! : id))
  return [...out, ...local.filter((id) => !shared.includes(id))]
}

// ---------- Pfade ----------

// Geteilte Pfade sind `~/…` mit `/` oder absolut in der Schreibweise des Geräts, von dem sie stammen. Die Plattform ist
// überall ein Parameter: so lassen sich Mac und Windows in beide Richtungen auf einem System prüfen.
export const lib = (platform: string): typeof posix => (platform === 'win32' ? win32 : posix)

/** Relativ und darin: weder `..` noch (unter Windows) ein anderes Laufwerk. */
const within = (rel: string, platform: string): boolean => {
  const p = lib(platform)
  return rel !== '..' && !rel.startsWith(`..${p.sep}`) && !p.isAbsolute(rel)
}

/** `..` als Teil des Pfads, gleich mit welchem Trenner (`..\` führt unter Windows genauso hinaus). */
const climbs = (path: string): boolean => path.split(/[\\/]/).includes('..')

/** `~/…` unter dem Home, sonst absolut: so passt der Ordner auch bei einem anderen Benutzernamen. */
export function sharePath(path: string, home: string, platform: string = process.platform): string {
  const p = lib(platform)
  const rel = p.relative(home, path)
  return rel === '' ? '~' : within(rel, platform) ? `~/${rel.split(p.sep).join('/')}` : path
}

/**
 * Gegenstück; null, wenn der Pfad aus dem Home hinausführt oder hier keiner ist. Ein absoluter Pfad gilt nur in der
 * Schreibweise dieses Systems: `C:\x` ist auf dem Mac kein Ordner (wäre dort ein relativer Name), `/Users/x` unter
 * Windows keiner (hieße dort „auf dem aktuellen Laufwerk“). Netzwerkpfade (`\\server\…`) kommen nie zurück: schon die
 * Prüfung, ob es den Ordner gibt, meldete diesen Rechner bei einem fremden Server an.
 */
export function localPath(shared: string, home: string, platform: string = process.platform): string | null {
  if (shared.includes('\0') || climbs(shared)) return null
  if (shared === '~') return home
  if (shared.startsWith('~/')) return lib(platform).join(home, shared.slice(2))
  if (platform === 'win32') return /^[A-Za-z]:[\\/]/.test(shared) ? win32.normalize(shared) : null
  return shared.startsWith('/') && !isWinPath(shared) ? shared : null
}

// ---------- Projekte ----------

export interface SharedProject {
  name: string
  description: string
  color: string | null
  mark: TabGroup['mark']
  emoji: string
  initials: string
  logo: string
  watermark: boolean
  runs: TabGroup['runs']
  sections: { id: string; name: string }[]
  /** Hinweise, wo der Ordner liegt: Ort auf dem Gerät, das es angelegt hat, und Repo. */
  path: string
  repo: string | null
}

export function parseProject(raw: unknown): SharedProject | null {
  if (!isObj(raw)) return null
  const name = str(raw.name, 200)
  const path = str(raw.path, 2000)
  if (!name || !path) return null
  return {
    name,
    description: typeof raw.description === 'string' ? raw.description.slice(0, 2000) : '',
    color: isProjectColor(raw.color) ? raw.color : null,
    mark: isProjectMarkKind(raw.mark) ? raw.mark : 'logo',
    emoji: cleanEmoji(raw.emoji),
    initials: cleanInitials(raw.initials),
    logo: cleanLogoPath(raw.logo),
    watermark: raw.watermark === true,
    runs: cleanRuns(raw.runs),
    sections: (Array.isArray(raw.sections) ? raw.sections : []).filter(isObj).flatMap((s) => {
      const n = str(s.name, 200)
      return isId(s.id) && n ? [{ id: s.id, name: n }] : []
    }),
    path,
    repo: str(raw.repo),
  }
}

/** Projekt, wie es andere Geräte bekommen. Ort und Repo stammen vom Gerät, das es angelegt hat (`known`). */
export function shareProject(
  g: TabGroup,
  home: string,
  repo: string | null,
  known: SharedProject | null,
  platform: string = process.platform,
): SharedProject {
  return {
    name: g.name,
    description: g.description,
    color: g.color,
    mark: g.mark,
    emoji: g.emoji,
    initials: g.initials,
    logo: g.logo,
    watermark: g.watermark,
    runs: g.runs,
    sections: g.sections.map((s) => ({ id: s.id, name: s.name })),
    path: known?.path ?? sharePath(g.cwd, home, platform),
    repo: known?.repo ?? repo,
  }
}

// ---------- Tabs ----------

export interface SharedTab {
  id: string
  project: string | null
  section: string | null
  /** Im Projekt: relativ zu dessen Ordner ('' = der Ordner selbst), sonst `~/…` oder absolut. */
  cwd: string
  inProject: boolean
  name: string | null
  session: string | null
  sessionName: string | null
  pins: StoredTab['pins']
}

/** Session im Briefkasten: Blöcke in der Reihenfolge des Inhalts. */
export interface SharedSession {
  /** Länge des Transcripts in Bytes. */
  size: number
  main: string[]
  /** Nebendateien als ein Paket. */
  side: string[]
}

export interface Workspace {
  device: string
  deviceName: string
  active: string | null
  tabs: SharedTab[]
  sessions: Record<string, SharedSession>
}

const blobIds = (v: unknown): string[] | null =>
  Array.isArray(v) && v.length <= 500 && v.every((x) => typeof x === 'string' && /^[a-f0-9]{32}$/.test(x))
    ? (v as string[])
    : null

export function parseWorkspace(raw: unknown): Workspace | null {
  if (!isObj(raw) || !isId(raw.device)) return null
  const tabs: SharedTab[] = []
  for (const t of (Array.isArray(raw.tabs) ? raw.tabs : []).filter(isObj).slice(0, 200)) {
    if (!isId(t.id) || typeof t.cwd !== 'string' || t.cwd.length > 2000) continue
    if (tabs.some((x) => x.id === t.id)) continue
    const session = typeof t.session === 'string' && SESSION_ID_RE.test(t.session) ? t.session : null
    tabs.push({
      id: t.id,
      project: isId(t.project) ? t.project : null,
      section: isId(t.section) ? t.section : null,
      cwd: t.cwd,
      inProject: t.inProject === true,
      name: str(t.name, 200),
      session,
      sessionName: session ? str(t.sessionName, 200) : null,
      pins: normalizePins(t.pins),
    })
  }
  const sessions: Workspace['sessions'] = {}
  if (isObj(raw.sessions))
    for (const [id, s] of Object.entries(raw.sessions)) {
      if (!SESSION_ID_RE.test(id) || !isObj(s)) continue
      const [main, side] = [blobIds(s.main), blobIds(s.side)]
      if (main?.length && side && typeof s.size === 'number') sessions[id] = { size: s.size, main, side }
    }
  return {
    device: raw.device,
    deviceName: str(raw.deviceName, 60) ?? '?',
    active: isId(raw.active) ? raw.active : null,
    tabs,
    sessions,
  }
}

// ---------- Zeiten ----------

/** Schlüssel der Zeiten eines Geräts: `t:<gerät>`. */
export const TIME = 't:'

/** Zeiten eines Geräts im Briefkasten: je Teil (Monat oder `edits`) die Blöcke in der Reihenfolge des Inhalts. */
export interface SharedTime {
  name: string
  parts: Record<string, string[]>
}

const TIME_PART_RE = /^(\d{4}-(0[1-9]|1[0-2])|edits)$/

export function parseTime(raw: unknown): SharedTime | null {
  if (!isObj(raw) || !isObj(raw.parts)) return null
  const parts: SharedTime['parts'] = {}
  for (const [name, ids] of Object.entries(raw.parts).slice(0, 2000)) {
    const list = blobIds(ids)
    if (TIME_PART_RE.test(name) && list?.length) parts[name] = list
  }
  return { name: str(raw.name, 60) ?? '?', parts }
}

/** Alle Blöcke, die irgendein Gerät für seine Zeiten nennt. */
export function timeBlobs(entries: Entries): string[] {
  return Object.entries(entries).flatMap(([k, e]) =>
    k.startsWith(TIME) ? Object.values(parseTime(e.value)?.parts ?? {}).flat() : [],
  )
}

/** Ordner eines Tabs auf diesem Gerät; null = liegt nirgends sinnvoll. */
export function tabFolder(
  t: SharedTab,
  projectDir: string | null,
  home: string,
  platform: string = process.platform,
): string | null {
  if (!t.inProject) return localPath(t.cwd, home, platform)
  if (!projectDir || isAbsPath(t.cwd) || t.cwd.includes('\0') || climbs(t.cwd)) return null
  return t.cwd ? lib(platform).join(projectDir, t.cwd) : projectDir
}

/** Ordner eines Tabs für andere Geräte. */
export function shareFolder(
  cwd: string,
  projectDir: string | null,
  home: string,
  platform: string = process.platform,
): Pick<SharedTab, 'cwd' | 'inProject'> {
  if (projectDir) {
    const p = lib(platform)
    const rel = p.relative(projectDir, cwd)
    if (within(rel, platform)) return { cwd: rel.split(p.sep).join('/'), inProject: true }
  }
  return { cwd: sharePath(cwd, home, platform), inProject: false }
}
