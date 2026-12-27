import { t } from '@shared/i18n'
import type { GitAction, GitResult, GitStash, GitWorkdir, TabState } from '@shared/types'
import { buildTree, compactDir, type TreeDir } from '../editor/tree'
import { isUnder } from '@shared/paths'

/** Fehlermeldung ohne Electron-Präfix („Error invoking remote method …“). */
export function errMsg(e: unknown): string {
  const m = e instanceof Error ? e.message : String(e)
  return m.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
}

/** Liegt `p` in `dir`? Beides absolute Pfade des Systems (unter Windows `C:\x`, Großschreibung egal). */
export const inside = (dir: string, p: string): boolean => isUnder(dir, p)

/** Tabs (mit Claude), die in diesem Arbeitsordner laufen. */
export function tabsIn(wd: string, tabs: TabState[]): TabState[] {
  return tabs.filter((t) => inside(wd, t.cwd))
}

export function splitPath(p: string): { name: string; dir: string } {
  const i = p.lastIndexOf('/')
  return i < 0 ? { name: p, dir: '' } : { name: p.slice(i + 1), dir: p.slice(0, i) }
}

export type Act = (a: GitAction, label: string) => Promise<GitResult | null>

export function wdLabel(w: GitWorkdir): string {
  return t(`git:workdirKind.${w.kind}`)
}

/** Lesbarer Name eines Stash-Eintrags; die Marken von stellwerk selbst sagen dem Nutzer nichts. */
export function stashLabel(s: GitStash): string {
  if (!s.auto) return s.message
  const branch = s.branch ?? t('git:changes.detached')
  return t(s.auto === 'left' ? 'git:changes.stashLeft' : 'git:changes.stashSmart', { branch })
}

/** Stash-Einträge, deren Hinweis der Nutzer mit „Später“ weggeklickt hat. */
export const postponed = new Set<string>()

/** Ausgewählte Ansicht je Gruppe – überlebt das Aus- und Einblenden der Git-Sicht. */
export interface GitUiState {
  wd: string | null
  tab: 'changes' | 'commits'
  logRef: string | null
  sideWidth: number
  remotesOpen: boolean
}

const ui = new Map<string, GitUiState>()
export function uiState(groupId: string): GitUiState {
  let s = ui.get(groupId)
  if (!s) {
    s = {
      wd: null,
      tab: 'changes',
      logRef: null,
      sideWidth: Number(localStorage.getItem('stellwerk.git.side')) || 300,
      remotesOpen: false,
    }
    ui.set(groupId, s)
  }
  return s
}

/** Entwurf der Commit-Nachricht je Arbeitsordner. */
export const drafts = new Map<string, string>()
/** Zeitpunkt des letzten Fetch je Gruppe. */
export const lastFetch = new Map<string, number>()

export type ChangeRow =
  | { kind: 'dir'; path: string; name: string; depth: number; files: string[] }
  | { kind: 'file'; path: string; depth: number }

/**
 * Zeilen der Änderungsliste. `tree`: nach Ordnern gruppiert wie in IntelliJ (Ketten zusammengefasst,
 * `apps/backend`, mit Dateizahl; zugeklappte Ordner in `collapsed`). `flat`: nach Pfad sortiert.
 */
export function changeRows(paths: string[], mode: 'tree' | 'flat', collapsed: Set<string>): ChangeRow[] {
  const cmp = (a: string, b: string): number => a.localeCompare(b, undefined, { sensitivity: 'base' })
  if (mode === 'flat') return [...paths].sort(cmp).map((path) => ({ kind: 'file', path, depth: 0 }))
  const out: ChangeRow[] = []
  const all = (d: TreeDir): string[] => [...d.files, ...d.dirs.flatMap(all)]
  const walk = (d: TreeDir, depth: number): void => {
    for (const s of d.dirs) {
      const { dir, name } = compactDir(s, false)
      out.push({ kind: 'dir', path: dir.path, name, depth, files: all(dir) })
      if (!collapsed.has(dir.path)) walk(dir, depth + 1)
    }
    for (const f of d.files) out.push({ kind: 'file', path: f, depth })
  }
  walk(buildTree(paths), 0)
  return out
}
