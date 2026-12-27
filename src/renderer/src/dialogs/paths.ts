// Pfade im Eingabefeld der Ordnerauswahl (rein, testbar).

import { isAbsPath, relativeTo, samePath, sepOf } from '@shared/paths'
import { PLATFORM } from '../format'

/**
 * Pfad statt Suchwort: blättert durch die Ordner. Laufwerke (`C:\…`, `C:/…`), `~\` und Freigaben (`\\server`) gelten
 * nur unter Windows als Pfad – woanders bleibt `c:` ein Suchwort.
 */
export const isPathQuery = (q: string, platform: string = PLATFORM): boolean =>
  q.startsWith('/') || q.startsWith('~/') || (platform === 'win32' && (q.startsWith('~\\') || isAbsPath(q)))

/** Letzter Trenner; `\` trennt nur unter Windows (woanders darf er im Namen stehen). */
const lastSep = (q: string, platform: string): number =>
  platform === 'win32' ? Math.max(q.lastIndexOf('/'), q.lastIndexOf('\\')) : q.lastIndexOf('/')

/** `~/a/ne` → Ordner `~/a/`, Filter `ne`. */
export function splitQuery(q: string, platform: string = PLATFORM): { dir: string; filter: string } {
  const i = lastSep(q, platform)
  return { dir: q.slice(0, i + 1), filter: q.slice(i + 1) }
}

/**
 * Eine Ebene höher: `~/a/b/` → `~/a/`, `~/a/ne` → `~/a/`; über dem Home geht es nur mit vollem Pfad weiter.
 * Ganz oben (`/`, `C:\`) bleibt es dabei.
 */
export function parentQuery(q: string, platform: string = PLATFORM): string {
  const { dir, filter } = splitQuery(q, platform)
  if (filter) return dir
  const up = dir.slice(0, -1)
  const i = lastSep(up, platform)
  return i < 0 ? dir : up.slice(0, i + 1)
}

/** Home als `~`, mit dem Trenner des Pfads (`~/a`, `~\a`). */
export function tilde(path: string, home: string): string {
  if (!home) return path
  if (path === home || samePath(path, home)) return '~'
  const rel = relativeTo(home, path)
  if (!rel) return path
  const sep = sepOf(path)
  return `~${sep}${sep === '/' ? rel : rel.replace(/\//g, sep)}`
}

/** Pfad als Eingabe, in der man weiterblättert: endet mit einem Trenner. */
export const asDirQuery = (path: string, sep: '/' | '\\' = sepOf(path)): string =>
  /[\\/]$/.test(path) ? path : `${path}${sep}`

/** Text des Knopfs zum Dialog des Systems: Finder, Explorer oder der Dateimanager. */
export const systemPickerKey = (
  platform: string = PLATFORM,
): 'folder.system' | 'folder.systemWin' | 'folder.systemOther' =>
  platform === 'darwin' ? 'folder.system' : platform === 'win32' ? 'folder.systemWin' : 'folder.systemOther'

/** Filtert nach Namen: Wortanfang vor Treffer im Namen vor Treffer im Pfad; innerhalb bleibt die Reihenfolge. */
export function matchEntries<T extends { name: string; path: string }>(list: T[], query: string): T[] {
  const q = query.trim().toLowerCase()
  if (!q) return list
  const rank = (e: T): number => {
    const n = e.name.toLowerCase()
    if (n.startsWith(q)) return 0
    if (n.includes(q)) return 1
    return e.path.toLowerCase().includes(q) ? 2 : 3
  }
  return list
    .map((e) => ({ e, r: rank(e) }))
    .filter((x) => x.r < 3)
    .sort((a, b) => a.r - b.r)
    .map((x) => x.e)
}
