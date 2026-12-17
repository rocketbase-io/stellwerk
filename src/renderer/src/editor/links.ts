// Datei:Zeile in der Terminal-Ausgabe (z. B. von Claude) → im Editor der Gruppe öffnen.
import type { AppState } from '@shared/types'
import { getGroup } from './state'
export { resolveLinkPath } from '../terminal/fileLinks'

/** Dateilisten je Gruppe für Gruppen, deren Editor noch nie offen war (einmal geladen, kurz gemerkt). */
const asSet = new WeakMap<string[], Set<string>>()
const lists = new Map<string, { at: number; files: Set<string> | null }>()

export function filesOf(groupId: string): Set<string> | null {
  const g = getGroup(groupId)
  if (g?.filesLoaded) {
    let set = asSet.get(g.files)
    if (!set) asSet.set(g.files, (set = new Set(g.files)))
    return set
  }
  const hit = lists.get(groupId)
  if (hit && Date.now() - hit.at < 60_000) return hit.files
  lists.set(groupId, { at: Date.now(), files: hit?.files ?? null })
  void window.stellwerk
    .filesList(groupId)
    .then(({ files }) => lists.set(groupId, { at: Date.now(), files: new Set(files) }))
    .catch(() => undefined)
  return hit?.files ?? null
}

/** Kontext eines Terminal-Tabs für die Auflösung. */
export function linkContext(
  app: AppState,
  tabId: string,
): { groupId: string; cwd: string; root: string } | null {
  const tab = app.tabs.find((t) => t.id === tabId)
  const group = tab?.groupId ? app.groups.find((g) => g.id === tab.groupId) : undefined
  if (!tab || !group) return null
  return { groupId: group.id, cwd: tab.cwd, root: group.cwd }
}
