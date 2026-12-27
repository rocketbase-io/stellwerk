import type { FileConflict } from '@shared/types'
import { pathKey } from '@shared/paths'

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
  // Datei → Sessions, die sie noch offen geändert haben (je Gruppe). Schlüssel über `pathKey`: unter Windows nennen
  // zwei Sessions dieselbe Datei auch mal verschieden (`C:\x`, `c:/x`); gemeldet wird die Schreibweise der Session.
  const byFile = new Map<string, { session: ConflictInput; file: string; at: number }[]>()
  for (const s of sessions) {
    for (const [file, at] of s.edited) {
      if (!isDirty(file)) continue
      const key = `${s.groupId}\0${pathKey(file)}`
      const list = byFile.get(key) ?? []
      const own = list.find((e) => e.session === s)
      if (own) own.at = Math.max(own.at, at)
      else list.push({ session: s, file, at })
      byFile.set(key, list)
    }
  }
  const result = new Map<string, FileConflict[]>()
  for (const list of byFile.values()) {
    if (list.length < 2) continue
    const since = await committedAt(list[0].file)
    const recent = list.filter((e) => e.at > since)
    if (recent.length < 2) continue
    for (const e of recent) {
      const others = recent.filter((o) => o !== e)
      const entry: FileConflict = {
        file: e.file,
        peerTabIds: others.map((o) => o.session.tabId),
        peers: others.map((o) => o.session.name),
      }
      result.set(e.session.tabId, [...(result.get(e.session.tabId) ?? []), entry])
    }
  }
  for (const list of result.values()) list.sort((a, b) => a.file.localeCompare(b.file))
  return result
}
