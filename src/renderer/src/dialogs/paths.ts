// Pfade im Eingabefeld der Ordnerauswahl (rein, testbar).

/** Pfad statt Suchwort: blättert durch die Ordner. */
export const isPathQuery = (q: string): boolean => q.startsWith('/') || q.startsWith('~/')

/** `~/a/ne` → Ordner `~/a/`, Filter `ne`. */
export function splitQuery(q: string): { dir: string; filter: string } {
  const i = q.lastIndexOf('/')
  return { dir: q.slice(0, i + 1), filter: q.slice(i + 1) }
}

/** Eine Ebene höher: `~/a/b/` → `~/a/`, `~/a/ne` → `~/a/`; über dem Home geht es nur mit vollem Pfad weiter. */
export function parentQuery(q: string): string {
  const { dir, filter } = splitQuery(q)
  if (filter) return dir
  const up = dir.slice(0, -1)
  const i = up.lastIndexOf('/')
  return i < 0 ? dir : up.slice(0, i + 1)
}

/** Home als `~`. */
export const tilde = (path: string, home: string): string =>
  home && path === home ? '~' : home && path.startsWith(`${home}/`) ? `~${path.slice(home.length)}` : path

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
