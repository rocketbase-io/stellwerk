// Fehler im ganzen Projekt, auch in geschlossenen Dateien. TypeScript prüft Main mit `tsc` (`main/files/check.ts`),
// weil der Sprachserver nur offene Dateien meldet; die übrigen Server melden geschlossene selbst (`diagnosticsUnder`).
import { useEffect, useSyncExternalStore } from 'react'
import type { CheckProblem } from '@shared/types'
import { getGroup } from './state'
import { useSettings } from './settings'

export interface CheckState {
  running: boolean
  /** Ende des letzten Laufs; null = noch keiner. */
  at: number | null
  state: 'ok' | 'none' | 'failed'
  problems: CheckProblem[]
}

const EMPTY: CheckState = { running: false, at: null, state: 'ok', problems: [] }
const RELEVANT = /\.(m|c)?tsx?$|\.vue$|(^|\/)(tsconfig[^/]*|package)\.json$/
/** Ruhe nach der letzten Änderung, bevor der offene Reiter „Probleme“ neu prüft. */
const QUIET_MS = 3000

const states = new Map<string, CheckState>()
/** Geändert seit dem Start des letzten Laufs. */
const stale = new Map<string, number>()
const listeners = new Set<() => void>()
const emit = (): void => {
  for (const l of listeners) l()
}
const subscribe = (cb: () => void): (() => void) => {
  listeners.add(cb)
  return () => listeners.delete(cb)
}

export const useCheck = (groupId: string): CheckState =>
  useSyncExternalStore(subscribe, () => states.get(groupId) ?? EMPTY)

export async function runCheck(groupId: string): Promise<void> {
  const cur = states.get(groupId) ?? EMPTY
  if (cur.running) return
  states.set(groupId, { ...cur, running: true })
  stale.delete(groupId)
  emit()
  const r = await window.stellwerk
    .projectCheck(groupId)
    .catch(() => ({ state: 'failed' as const, problems: cur.problems }))
  // Abgebrochen: die alten Ergebnisse sind besser als keine.
  const problems = r.state === 'failed' && !r.problems.length ? cur.problems : r.problems
  states.set(groupId, { running: false, at: Date.now(), state: r.state, problems })
  emit()
}

window.stellwerk.onFilesChanged((e) => {
  if (!e.paths.some((p) => RELEVANT.test(p))) return
  stale.set(e.groupId, Date.now())
  emit()
})

/**
 * Prüft von selbst: wenn Claude in der Gruppe fertig ist und TypeScript geändert wurde, und solange „Probleme“ offen
 * ist nach jeder Änderung.
 */
export function useAutoCheck(groupId: string, busy: boolean, watching: boolean): void {
  const { projectCheck } = useSettings()
  const changed = useSyncExternalStore(subscribe, () => stale.get(groupId) ?? 0)
  const { running, at, state } = useCheck(groupId)
  const ts = !!getGroup(groupId)?.files.some((f) => /(^|\/)tsconfig\.json$/.test(f))
  const due = (changed > 0 && (watching || !busy)) || (watching && at === null)
  useEffect(() => {
    if (!projectCheck || !ts || running || !due || (state === 'none' && at !== null && !watching)) return
    const timer = window.setTimeout(() => void runCheck(groupId), changed ? QUIET_MS : 0)
    return () => window.clearTimeout(timer)
  }, [projectCheck, ts, running, due, changed, groupId, state, at, watching])
}
