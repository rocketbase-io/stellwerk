import type { FileConflict } from '@shared/types'

// Konflikterkennung für Tab-Gruppen: zwei Claude-Sessions derselben Gruppe haben dieselbe Datei
// geändert, und diese Datei ist noch nicht committet. Änderungen vor dem letzten Commit der Datei
// zählen nicht – sonst meldet eine längst committete Arbeit dauerhaft Fehlalarm.

export interface ConflictInput {
  tabId: string
  groupId: string
  name: string
  /** Datei → letzte Änderung (ms). */
  edited: Map<string, number>
}

/**
 * @param isDirty ob die Datei laut `git status` offen ist
 * @param committedAt Zeitpunkt des letzten Commits der Datei (ms, 0 = nie)
 */
export async function findConflicts(
  sessions: ConflictInput[],
  isDirty: (file: string) => boolean,
  committedAt: (file: string) => Promise<number>,
): Promise<Map<string, FileConflict[]>> {
  // Datei → Sessions, die sie noch offen geändert haben (je Gruppe).
  const byFile = new Map<string, ConflictInput[]>()
  for (const s of sessions) {
    for (const file of s.edited.keys()) {
      if (!isDirty(file)) continue
      const key = `${s.groupId}\0${file}`
      byFile.set(key, [...(byFile.get(key) ?? []), s])
    }
  }
  const result = new Map<string, FileConflict[]>()
  for (const [key, list] of byFile) {
    if (list.length < 2) continue
    const file = key.slice(key.indexOf('\0') + 1)
    const since = await committedAt(file)
    const recent = list.filter((s) => (s.edited.get(file) ?? 0) > since)
    if (recent.length < 2) continue
    for (const s of recent) {
      const others = recent.filter((o) => o !== s)
      const entry: FileConflict = {
        file,
        peerTabIds: others.map((o) => o.tabId),
        peers: others.map((o) => o.name),
      }
      result.set(s.tabId, [...(result.get(s.tabId) ?? []), entry])
    }
  }
  for (const list of result.values()) list.sort((a, b) => a.file.localeCompare(b.file))
  return result
}
