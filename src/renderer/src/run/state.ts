// Läufe und Vorschauen aller Projekte, gemeldet von Main (`main/run/`).
import { useSyncExternalStore } from 'react'
import { runId, type PreviewState, type RunState } from '@shared/run'
import type { TabState } from '@shared/types'
import { baseName } from '../editor/tree'
import { showMenu } from '../menu/store'

let runs: RunState[] = []
let previews: Record<string, PreviewState> = {}
const listeners = new Set<() => void>()
const emit = (): void => {
  for (const l of listeners) l()
}
const subscribe = (cb: () => void): (() => void) => {
  listeners.add(cb)
  return () => listeners.delete(cb)
}

const setRuns = (all: RunState[]): void => {
  runs = all
  emit()
}
window.stellwerk.onRuns(setRuns)
void window.stellwerk.runs().then(setRuns)
window.stellwerk.onPreview((s) => {
  previews = { ...previews, [runId(s.groupId, s.profileId)]: s }
  emit()
})

export const useRuns = (): RunState[] => useSyncExternalStore(subscribe, () => runs)
export const useRun = (groupId: string, profileId: string): RunState | null =>
  useRuns().find((r) => r.groupId === groupId && r.profileId === profileId) ?? null
export const usePreview = (groupId: string, profileId: string): PreviewState | null =>
  useSyncExternalStore(subscribe, () => previews[runId(groupId, profileId)] ?? null)

/** Adresse in der Vorschau eines Laufs (`runId`) laden; false = er hat keine. */
export function openInPreview(id: string, url: string): boolean {
  const p = previews[id]
  if (p) window.stellwerk.previewNavigate(p.groupId, p.profileId, url)
  return !!p
}

export const isActive = (r: RunState | null): boolean => r?.status === 'running' || r?.status === 'stopping'

/** Claude-Session der Gruppe wählen: die einzige, sonst per Menü; null = keine oder abgebrochen. */
export async function pickClaude(tabs: TabState[], busyLabel: string): Promise<TabState | null> {
  const list = tabs.filter((t) => t.claude)
  if (list.length < 2) return list[0] ?? null
  const id = await showMenu(
    list.map((t) => ({
      id: t.id,
      label: `${t.customName ?? t.claude?.name ?? t.claude?.title ?? baseName(t.cwd)}${t.claude?.status === 'busy' ? ` ${busyLabel}` : ''}`,
    })),
  )
  return list.find((t) => t.id === id) ?? null
}
