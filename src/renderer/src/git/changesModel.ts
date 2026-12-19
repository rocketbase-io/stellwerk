import type { GitChange } from '@shared/types'
import { baseName } from '../editor/tree'
import { changeRows } from './util'

/** Wie die offenen Änderungen geordnet sind; gilt für alle Projekte. */
export interface ChangesView {
  /** `check`: Änderungen und neue Dateien mit Häkchen (= gestaged). `staging`: getrennt nach gestaged und geändert. */
  areas: 'check' | 'staging'
  /** Nach Modulen gruppieren (Ordner mit package.json, pom.xml …). */
  module: boolean
  /** Nach Ordnern gruppieren. */
  dir: boolean
  ignored: boolean
}

export type SectionId = 'conflict' | 'changes' | 'new' | 'staged' | 'unstaged' | 'untracked' | 'ignored'

export interface ChangeEntry {
  path: string
  /** Was gezeigt und verglichen wird: bei teils Gestagtem der noch offene Teil. */
  change: GitChange
  checked: 'on' | 'off' | 'mixed'
}
export interface ChangeSection {
  id: SectionId
  entries: ChangeEntry[]
}

/** Teilt die Änderungen in Abschnitte; mit Häkchen steht jede Datei nur einmal da. */
export function changeSections(changes: readonly GitChange[], areas: ChangesView['areas']): ChangeSection[] {
  const pick = (id: SectionId, area: GitChange['area']): ChangeSection => ({
    id,
    entries: changes
      .filter((c) => c.area === area)
      .map((change) => ({ path: change.path, change, checked: area === 'staged' ? 'on' : 'off' })),
  })
  const conflict = pick('conflict', 'conflict')
  if (areas === 'staging')
    return [
      conflict,
      pick('staged', 'staged'),
      pick('unstaged', 'unstaged'),
      pick('untracked', 'untracked'),
    ].filter((s) => s.entries.length)

  const inConflict = new Set(conflict.entries.map((e) => e.path))
  const byPath = new Map<string, { staged?: GitChange; open?: GitChange }>()
  for (const c of changes) {
    if (inConflict.has(c.path)) continue
    const e = byPath.get(c.path) ?? {}
    if (c.area === 'staged') e.staged = c
    else e.open = c
    byPath.set(c.path, e)
  }
  const known: ChangeSection = { id: 'changes', entries: [] }
  const fresh: ChangeSection = { id: 'new', entries: [] }
  for (const [path, { staged, open }] of byPath) {
    // Eine neue Datei bleibt beim Anhaken, wo sie ist – sonst springt sie unter der Maus weg.
    const isNew = staged ? staged.kind === 'A' : open!.area === 'untracked'
    ;(isNew ? fresh : known).entries.push({
      path,
      change: open ?? staged!,
      checked: staged ? (open ? 'mixed' : 'on') : 'off',
    })
  }
  return [conflict, known, fresh].filter((s) => s.entries.length)
}

/** Häkchen eines Ordners oder Abschnitts. */
export function checkedOf(entries: readonly ChangeEntry[]): ChangeEntry['checked'] {
  if (entries.every((e) => e.checked === 'on')) return 'on'
  return entries.every((e) => e.checked === 'off') ? 'off' : 'mixed'
}

export type ListRow =
  | { kind: 'module' | 'dir'; key: string; name: string; depth: number; files: string[] }
  | { kind: 'file'; path: string; depth: number }

const cmp = (a: string, b: string): number => a.localeCompare(b, undefined, { sensitivity: 'base' })

/**
 * Zeilen eines Abschnitts wie in IntelliJ: wahlweise nach Modulen und Ordnern gruppiert, sonst als Liste nach
 * Dateinamen. `modules` sind Ordner relativ zum Arbeitsordner ('' = dieser selbst, er heißt `root`).
 */
export function listRows(
  paths: readonly string[],
  by: { module: boolean; dir: boolean; modules: readonly string[]; root: string },
  shut: ReadonlySet<string>,
): ListRow[] {
  const under = (list: readonly string[], base: string, depth: number): ListRow[] => {
    if (!by.dir)
      return [...list]
        .sort((a, b) => cmp(baseName(a), baseName(b)) || cmp(a, b))
        .map((path) => ({ kind: 'file', path, depth }))
    const prefix = base ? `${base}/` : ''
    const closed = new Set(
      [...shut].filter((k) => k.startsWith(`d:${prefix}`)).map((k) => k.slice(2 + prefix.length)),
    )
    return changeRows(
      list.map((p) => p.slice(prefix.length)),
      'tree',
      closed,
    ).map((r) =>
      r.kind === 'file'
        ? { kind: 'file', path: prefix + r.path, depth: r.depth + depth }
        : {
            kind: 'dir',
            key: `d:${prefix}${r.path}`,
            name: r.name,
            depth: r.depth + depth,
            files: r.files.map((f) => prefix + f),
          },
    )
  }
  if (!by.module) return under(paths, '', 0)
  // Das tiefste Modul gewinnt; was in keinem liegt, gehört zum Arbeitsordner.
  const deepest = [...by.modules].filter(Boolean).sort((a, b) => b.length - a.length)
  const groups = new Map<string, string[]>()
  for (const p of paths) {
    const m = deepest.find((d) => p.startsWith(`${d}/`)) ?? ''
    groups.set(m, [...(groups.get(m) ?? []), p])
  }
  return [...groups]
    .sort(([a], [b]) => cmp(a, b))
    .flatMap(([m, files]): ListRow[] => {
      const key = `m:${m}`
      const head: ListRow = { kind: 'module', key, name: m ? baseName(m) : by.root, depth: 0, files }
      return shut.has(key) ? [head] : [head, ...under(files, m, 1)]
    })
}
