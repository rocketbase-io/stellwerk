import type { GitMark } from '@shared/types'

export interface TreeDir {
  name: string
  path: string
  dirs: TreeDir[]
  files: string[]
}

/**
 * Baut aus der flachen, sortierten Dateiliste einen Baum (Ordner vor Dateien, jeweils alphabetisch).
 * `dirs`: zusätzliche (leere) Ordner, z. B. eben angelegte – git kennt nur Dateien.
 */
export function buildTree(files: string[], dirs: string[] = []): TreeDir {
  const root: TreeDir = { name: '', path: '', dirs: [], files: [] }
  const index = new Map<string, TreeDir>([['', root]])
  const dirFor = (path: string): TreeDir => {
    const hit = index.get(path)
    if (hit) return hit
    const slash = path.lastIndexOf('/')
    const parent = dirFor(slash < 0 ? '' : path.slice(0, slash))
    const d: TreeDir = { name: path.slice(slash + 1), path, dirs: [], files: [] }
    parent.dirs.push(d)
    index.set(path, d)
    return d
  }
  for (const f of files) {
    const slash = f.lastIndexOf('/')
    dirFor(slash < 0 ? '' : f.slice(0, slash)).files.push(f)
  }
  for (const d of dirs) if (d) dirFor(d)
  const cmp = (a: string, b: string): number => a.localeCompare(b, undefined, { sensitivity: 'base' })
  const sort = (d: TreeDir): void => {
    d.dirs.sort((a, b) => cmp(a.name, b.name))
    d.files.sort((a, b) => cmp(baseName(a), baseName(b)))
    d.dirs.forEach(sort)
  }
  sort(root)
  return root
}

/**
 * Prüfung „von git ignoriert“ für Baumzeilen: `ignored` aus der Dateiliste (Ordner mit `/` am Ende).
 * Ein Eintrag gilt auch für alles darunter.
 */
export function ignoredMatcher(ignored: string[]): (path: string) => boolean {
  const set = new Set(ignored)
  if (!set.size) return () => false
  return (path) => {
    if (set.has(path) || set.has(`${path}/`)) return true
    for (let i = path.indexOf('/'); i > 0; i = path.indexOf('/', i + 1))
      if (set.has(path.slice(0, i + 1))) return true
    return false
  }
}

export const baseName = (p: string): string => p.slice(p.lastIndexOf('/') + 1)
export const dirName = (p: string): string => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '')

const MARK_RANK: Record<GitMark, number> = { C: 5, D: 4, M: 3, R: 2, A: 1, U: 1 }

/** Stärkste Markierung je Ordner (aus den Dateimarkierungen). */
export function dirMarks(marks: Record<string, GitMark>): Map<string, GitMark> {
  const out = new Map<string, GitMark>()
  for (const [file, mark] of Object.entries(marks)) {
    let p = dirName(file)
    while (p) {
      const cur = out.get(p)
      if (!cur || MARK_RANK[mark] > MARK_RANK[cur]) out.set(p, mark)
      p = dirName(p)
    }
  }
  return out
}

/** Ordner, in denen eine der Dateien liegt (alle Ebenen). */
export function ancestorDirs(paths: Iterable<string>): Set<string> {
  const out = new Set<string>()
  for (const f of paths) {
    let p = dirName(f)
    while (p && !out.has(p)) {
      out.add(p)
      p = dirName(p)
    }
  }
  return out
}

export interface TreeRow {
  kind: 'dir' | 'file'
  path: string
  name: string
  depth: number
}

/** Ordner unter einer Quellwurzel von Java & Co. (`src/main/java/…`): Pakete heißen dort `io.foo.bar`. */
const PACKAGE_ROOT = /(^|\/)src\/[^/]+\/(java|kotlin|scala|groovy)\//
export const isPackageDir = (path: string): boolean =>
  PACKAGE_ROOT.test(`${path}/`) && !/\/(java|kotlin|scala|groovy)$/.test(path)

/**
 * Ordner, die nur genau einen Unterordner und keine Dateien haben, zu einer Zeile zusammenfassen
 * (wie „Compact Middle Packages“ in IntelliJ): `io/rocketbase/fkc` → eine Zeile, Pfad = tiefster Ordner.
 */
export function compactDir(d: TreeDir, packages = true): { dir: TreeDir; name: string } {
  let dir = d
  const names = [d.name]
  // Nicht über die Quellwurzel hinweg: `src/main/java` und `io.foo.bar` bleiben getrennte Zeilen.
  const pkg = packages && isPackageDir(d.path)
  while (
    dir.dirs.length === 1 &&
    dir.files.length === 0 &&
    (packages && isPackageDir(dir.dirs[0].path)) === pkg
  ) {
    dir = dir.dirs[0]
    names.push(dir.name)
  }
  return { dir, name: names.join(pkg ? '.' : '/') }
}

/** Sichtbare Zeilen (aufgeklappte Ordner) in Anzeigereihenfolge – für Darstellung und Tastatur. */
export function flattenTree(root: TreeDir, expanded: Set<string>, compact = false): TreeRow[] {
  const out: TreeRow[] = []
  const walk = (d: TreeDir, depth: number): void => {
    for (const s of d.dirs) {
      const { dir, name } = compact ? compactDir(s) : { dir: s, name: s.name }
      out.push({ kind: 'dir', path: dir.path, name, depth })
      if (expanded.has(dir.path)) walk(dir, depth + 1)
    }
    for (const f of d.files) out.push({ kind: 'file', path: f, name: baseName(f), depth })
  }
  walk(root, 0)
  return out
}

/** Nächste sichtbare Zeile über `path` (bei zusammengefassten Ordnern ist der direkte Elternordner keine Zeile). */
export function parentRow(rows: TreeRow[], path: string): string | null {
  let p = dirName(path)
  while (p) {
    if (rows.some((r) => r.path === p)) return p
    p = dirName(p)
  }
  return null
}
