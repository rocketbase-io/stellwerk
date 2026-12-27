import { mkdir, readdir, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import type { BrowseEntry, BrowseListing, BrowseStart, ProjectKind } from '@shared/dialogs'
import { isWinPath } from '@shared/paths'
import { isBroadRoot, isInside, isProtectedDir, pathOf } from './guard'
import { winNameProblem } from './names'

// Ordner für die eigene Ordnerauswahl. Aufgelistet wird nur, was der Nutzer ansteuert; in Unterordner schaut
// stellwerk von selbst nur, um Projekte zu erkennen – nie in geschützte Ordner (macOS fragte sonst für jeden nach).

const MAX_ENTRIES = 2000
/** So viele Unterordner werden höchstens auf Projekte geprüft. */
const MAX_PROBE = 400

const MARKERS: [string, ProjectKind][] = [
  ['package.json', 'node'],
  ['pom.xml', 'java'],
  ['build.gradle', 'java'],
  ['build.gradle.kts', 'java'],
  ['Cargo.toml', 'rust'],
  ['go.mod', 'go'],
  ['pyproject.toml', 'python'],
  ['composer.json', 'php'],
  ['.git', 'git'],
]

export function projectKind(names: readonly string[]): ProjectKind | null {
  const set = new Set(names)
  return MARKERS.find(([file]) => set.has(file))?.[1] ?? null
}

/** `~` auflösen; sonst nur absolute Pfade (unter Windows mit Laufwerk oder `\\server`). */
export function expandPath(
  path: string,
  home = homedir(),
  platform: string = process.platform,
): string | null {
  const p = path.trim()
  const win = platform === 'win32'
  const { resolve } = pathOf(platform)
  if (p === '~' || p.startsWith('~/') || (win && p.startsWith('~\\'))) return resolve(home, p.slice(2))
  if (!win) return p.startsWith('/') ? resolve(p) : null
  // `C:` allein hieße der Arbeitsordner auf diesem Laufwerk, `\x` der Ordner auf dem des Prozesses – beides nicht gemeint.
  if (/^[A-Za-z]:$/.test(p)) return `${p}\\`
  return isWinPath(p) ? resolve(p) : null
}

/**
 * Vorhandene Laufwerke (`C:\`, `D:\` …). Ein getrenntes Netzlaufwerk antwortet erst nach vielen Sekunden – was nicht
 * binnen `timeoutMs` da ist, fehlt in der Liste.
 */
export async function listDrives(
  timeoutMs = 400,
  probe: (root: string) => Promise<boolean> = (root) =>
    stat(root).then(
      () => true,
      () => false,
    ),
): Promise<string[]> {
  const roots = Array.from({ length: 26 }, (_, i) => `${String.fromCharCode(65 + i)}:\\`)
  const found = await Promise.all(
    roots.map((root) => {
      let timer: NodeJS.Timeout | undefined
      const late = new Promise<boolean>((done) => {
        timer = setTimeout(() => done(false), timeoutMs)
      })
      return Promise.race([probe(root).catch(() => false), late]).finally(() => clearTimeout(timer))
    }),
  )
  return roots.filter((_, i) => found[i])
}

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })

async function probe(path: string, home: string): Promise<ProjectKind | null> {
  if (isProtectedDir(path, home)) return null
  return projectKind(await readdir(path).catch(() => []))
}

/** Unterordner von `input`, nach Namen; Projekte sind erkannt. Versteckte nur, wenn `hidden`. */
export async function browseDir(input: string, hidden = false, home = homedir()): Promise<BrowseListing> {
  const path = expandPath(input, home)
  if (!path) return { path: input, parent: null, entries: [], error: 'missing' }
  const parent = dirname(path) === path ? null : dirname(path)
  let list
  try {
    list = await readdir(path, { withFileTypes: true })
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code
    return { path, parent, entries: [], error: code === 'EPERM' || code === 'EACCES' ? 'denied' : 'missing' }
  }
  const names: string[] = []
  for (const e of list) {
    if (!hidden && e.name.startsWith('.')) continue
    if (e.isDirectory()) names.push(e.name)
    // Verknüpfte Ordner; im Home nicht nachsehen, wohin sie zeigen (könnte geschützt sein).
    else if (e.isSymbolicLink() && path !== resolve(home)) {
      const s = await stat(join(path, e.name)).catch(() => null)
      if (s?.isDirectory()) names.push(e.name)
    }
  }
  names.sort(collator.compare)
  const library = isInside(join(home, 'Library'), path)
  const entries = await Promise.all(
    names.slice(0, MAX_ENTRIES).map(async (name, i): Promise<BrowseEntry> => {
      const abs = join(path, name)
      return { name, path: abs, project: library || i >= MAX_PROBE ? null : await probe(abs, home) }
    }),
  )
  return { path, parent, entries, error: null }
}

/**
 * Anfang der Auswahl: Projekte, die neben den offenen liegen, dazu zuletzt benutzte Ordner. `open` = Ordner der
 * Gruppen, `recent` = Ordner früherer Sessions (neueste zuerst).
 */
export async function browseStart(
  open: string[],
  recent: string[],
  home = homedir(),
  platform: string = process.platform,
): Promise<BrowseStart> {
  const opened = new Set(open.map((p) => resolve(p)))
  const places: string[] = []
  for (const p of [...open, ...recent]) {
    const dir = dirname(resolve(p))
    if (!places.includes(dir) && !isBroadRoot(dir, home) && !isProtectedDir(dir, home)) places.push(dir)
  }
  const found = new Map<string, BrowseEntry & { open: boolean }>()
  const add = (e: BrowseEntry): void => {
    if (!found.has(e.path)) found.set(e.path, { ...e, open: opened.has(e.path) })
  }
  for (const p of recent.slice(0, 30)) {
    const path = resolve(p)
    if (isBroadRoot(path, home)) continue
    const project = await probe(path, home)
    if (project) add({ name: basename(path), path, project })
  }
  for (const dir of places.slice(0, 8))
    for (const e of (await browseDir(dir, false, home)).entries) if (e.project) add(e)
  const all = [...found.values()]
  return {
    home,
    places: places.slice(0, 6),
    // Windows: ohne die Laufwerke käme man nur durch Tippen auf eine andere Platte (es gibt keine gemeinsame Wurzel).
    ...(platform === 'win32' ? { drives: await listDrives() } : {}),
    // Schon offene ans Ende: meist sucht man ein anderes.
    suggestions: [...all.filter((e) => !e.open), ...all.filter((e) => e.open)].slice(0, 500),
  }
}

/** Neuer Ordner in `parent`; liefert seinen Pfad. */
export async function browseCreate(
  parent: string,
  name: string,
  home = homedir(),
  platform: string = process.platform,
): Promise<string> {
  const dir = expandPath(parent, home, platform)
  const clean = name.trim()
  if (!dir || !clean || clean === '.' || clean === '..' || /[/\0]/.test(clean))
    throw new Error('invalid name')
  // Windows legte `a\b` als zwei Ordner an und machte aus `neu.` still `neu`.
  if (platform === 'win32' && winNameProblem(clean)) throw new Error('invalid name')
  const path = join(dir, clean)
  await mkdir(path)
  return path
}
