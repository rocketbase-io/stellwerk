import type { GitAction, GitResult, GitWorkdir, TabState } from '@shared/types'

/** Fehlermeldung ohne Electron-Präfix („Error invoking remote method …“). */
export function errMsg(e: unknown): string {
  const m = e instanceof Error ? e.message : String(e)
  return m.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
}

export const inside = (dir: string, p: string): boolean =>
  p === dir || p.startsWith(dir.endsWith('/') ? dir : `${dir}/`)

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
  return w.kind === 'main' ? 'Hauptordner' : w.kind === 'worktree' ? 'Worktree' : 'Klon'
}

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
