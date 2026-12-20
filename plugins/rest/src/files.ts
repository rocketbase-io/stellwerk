import { createHash, randomBytes } from 'node:crypto'
import { lstat, mkdir, readdir, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, join, relative, sep } from 'node:path'
import { pairsOf, parseBru, valueOf, type Block, type Pair } from '../shared/bru'
import type { Collection, CollectionInfo, Listing, TreeItem } from '../shared/protocol'
import {
  AUTH_MODES,
  authFieldsOf,
  methodOf,
  unknownMode,
  type AuthMode,
  type Defaults,
} from '../shared/request'

// Sammlungen auf der Platte: ein Ordner mit `bruno.json`, darin `.bru`-Dateien in Unterordnern und `environments/`.
// Jeder Pfad aus der Oberfläche läuft durch `inside()`.

const SKIP = new Set(['node_modules', 'dist', 'build', 'out', 'target', 'vendor', 'coverage', 'Library'])
const MAX_DEPTH = 5
const MAX_DIRS = 4000

export const hashOf = (text: string): string => createHash('sha256').update(text).digest('hex')
const isMissing = (e: unknown): boolean => (e as NodeJS.ErrnoException).code === 'ENOENT'

/** Projektordner, der das Home enthält, nie durchsuchen: macOS fragte sonst für jeden geschützten Ordner. */
export const isBroad = (dir: string, home = homedir()): boolean => !relative(dir, home).startsWith('..')

/** Durchläuft ein Projekt ohne Links, versteckte und erzeugte Ordner. */
export async function walk(
  root: string,
  visit: (dir: string, files: string[]) => boolean | void,
): Promise<void> {
  if (isBroad(root)) return
  let left = MAX_DIRS
  let level = [root]
  for (let depth = 0; depth <= MAX_DEPTH && level.length; depth += 1) {
    const next: string[] = []
    for (const dir of level) {
      if ((left -= 1) < 0) return
      const entries = await readdir(dir, { withFileTypes: true }).catch(() => [])
      const files = entries.filter((e) => e.isFile()).map((e) => e.name)
      // `false`: hier nicht tiefer (eine Sammlung enthält keine weiteren).
      if (visit(dir, files) === false) continue
      for (const e of entries)
        if (e.isDirectory() && !e.name.startsWith('.') && !SKIP.has(e.name)) next.push(join(dir, e.name))
    }
    level = next
  }
}

/** Inhalt eines Ordners für die Dateiauswahl. Links fehlen, weil `inside()` sie ablehnt. */
export async function browse(dir: string): Promise<Listing> {
  const entries = await readdir(dir, { withFileTypes: true })
  const names = (ok: (e: (typeof entries)[number]) => boolean): string[] =>
    entries
      .filter(ok)
      .map((e) => e.name)
      .sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' }))
  return {
    dirs: names((e) => e.isDirectory() && e.name !== '.git' && e.name !== 'node_modules'),
    files: names((e) => e.isFile() && /\.(ya?ml|json)$/i.test(e.name)),
  }
}

export async function findCollections(project: string): Promise<Collection[]> {
  const dirs: string[] = []
  await walk(project, (dir, files) => {
    if (!files.includes('bruno.json')) return
    dirs.push(dir)
    return false
  })
  return Promise.all(
    dirs.map(async (dir) => {
      let name = ''
      try {
        const raw = JSON.parse(await readFile(join(dir, 'bruno.json'), 'utf8')) as { name?: unknown }
        if (typeof raw.name === 'string') name = raw.name
      } catch {
        // unlesbar: Name des Ordners
      }
      return { id: relative(project, dir).split(sep).join('/'), name: name || basename(dir) }
    }),
  )
}

/** Absoluter Pfad in `root`; wirft, wenn er hinausführt – auch über Links. */
export async function inside(root: string, rel: string): Promise<string> {
  const parts = rel.split('/').filter(Boolean)
  if (rel.includes('\0') || parts.some((p) => p === '..' || p === '.' || p === '.git'))
    throw new Error('path')
  const base = await realpath(root)
  let cur = base
  for (const p of parts) {
    cur = join(cur, p)
    const st = await lstat(cur).catch((e: unknown) => {
      if (isMissing(e)) return null
      throw e
    })
    if (st?.isSymbolicLink()) throw new Error('path')
  }
  return cur
}

const NOT_REQUESTS = new Set(['collection.bru', 'folder.bru'])

export async function loadCollection(root: string, c: Collection): Promise<CollectionInfo> {
  const folders: string[] = []
  const items: TreeItem[] = []
  const envs: string[] = []
  const visit = async (dir: string, prefix: string, depth: number): Promise<void> => {
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => [])
    for (const e of entries) {
      const path = prefix ? `${prefix}/${e.name}` : e.name
      if (e.isDirectory()) {
        if (e.name.startsWith('.') || e.name === 'node_modules' || depth > 10) continue
        if (path !== 'environments') folders.push(path)
        await visit(join(dir, e.name), path, depth + 1)
      } else if (e.isFile() && e.name.endsWith('.bru')) {
        if (prefix === 'environments') envs.push(e.name.slice(0, -4))
        else if (!NOT_REQUESTS.has(e.name.toLowerCase()))
          items.push(await treeItem(join(dir, e.name), path, prefix))
      }
    }
  }
  await visit(root, '', 0)
  return { ...c, folders: folders.sort(), items, envs: envs.sort(), note: null }
}

async function treeItem(file: string, path: string, folder: string): Promise<TreeItem> {
  const fallback = {
    path,
    folder,
    name: basename(path, '.bru'),
    method: null,
    seq: 0,
    changed: false,
    removable: true,
  }
  try {
    const blocks = parseBru(await readFile(file, 'utf8'))
    const meta = pairsOf(blocks, 'meta')
    return {
      ...fallback,
      name: valueOf(meta, 'name') || fallback.name,
      method: methodOf(blocks),
      seq: Number(valueOf(meta, 'seq')) || 0,
    }
  } catch {
    return fallback
  }
}

/** Schreibt über eine Datei daneben, damit nie eine halbe zurückbleibt. */
export async function writeText(file: string, text: string): Promise<void> {
  await mkdir(dirname(file), { recursive: true })
  const tmp = `${file}.${randomBytes(6).toString('hex')}.tmp`
  try {
    await writeFile(tmp, text, { flag: 'wx' })
    await rename(tmp, file)
  } catch (e) {
    await rm(tmp, { force: true })
    throw e
  }
}

/** Name → Dateiname ohne Zeichen, die auf anderen Systemen Ärger machen. */
export const fileName = (name: string): string =>
  name
    .replace(/[<>:"/\\|?*\p{Cc}]/gu, '-')
    .replace(/^[.\s-]+|[.\s]+$/g, '')
    .slice(0, 100) || 'request'

/** Für Anfragen und Ordner: Namen, die in einer Sammlung etwas anderes bedeuten, bekommen einen Strich dahinter. */
export const requestName = (name: string): string =>
  fileName(name).replace(/^(collection|folder|environments)$/i, '$1_')

/** Erster freier Name im Ordner (`Name.bru`, `Name 2.bru` …). */
export async function freePath(root: string, folder: string, name: string): Promise<string> {
  for (let i = 1; ; i += 1) {
    const path = `${folder ? `${folder}/` : ''}${requestName(name)}${i > 1 ? ` ${i}` : ''}.bru`
    if (!(await lstat(await inside(root, path)).catch(() => null))) return path
  }
}

export const readBlocks = async (file: string): Promise<Block[]> => {
  try {
    return parseBru(await readFile(file, 'utf8'))
  } catch (e) {
    if (isMissing(e)) return []
    throw e
  }
}

/** Was für eine Anfrage aus `collection.bru` und den `folder.bru` darüber gilt; der nähere Ordner gewinnt. */
export async function defaultsFor(root: string, path: string): Promise<Defaults & { vars: Pair[] }> {
  const out: Defaults & { vars: Pair[] } = {
    headers: [],
    auth: 'none',
    authFields: {},
    otherAuth: '',
    vars: [],
  }
  const parts = path.split('/').slice(0, -1)
  const files = ['collection.bru', ...parts.map((_, i) => `${parts.slice(0, i + 1).join('/')}/folder.bru`)]
  for (const f of files) {
    const blocks = await readBlocks(await inside(root, f))
    out.headers.push(...pairsOf(blocks, 'headers'))
    out.vars.push(...pairsOf(blocks, 'vars:pre-request'))
    const mode = valueOf(pairsOf(blocks, 'auth'), 'mode') as AuthMode
    if (!mode || mode === 'inherit') continue
    out.otherAuth = unknownMode(mode, AUTH_MODES)
    out.auth = out.otherAuth ? 'none' : mode
    const fields = pairsOf(blocks, `auth:${mode}`)
    out.authFields = Object.fromEntries(authFieldsOf(mode).map((n) => [n, valueOf(fields, n)]))
  }
  return out
}

/** `.env` der Sammlung, als `process.env.NAME` erreichbar. */
export async function dotEnv(root: string): Promise<Record<string, string>> {
  const text = await inside(root, '.env').then(
    (f) => readFile(f, 'utf8').catch(() => ''),
    () => '',
  )
  const out: Record<string, string> = {}
  for (const line of text.split('\n')) {
    const m = /^\s*(?:export\s+)?([A-Za-z_]\w*)\s*=\s*(.*?)\s*$/.exec(line)
    if (m) out[`process.env.${m[1]}`] = m[2].replace(/^(["'])(.*)\1$/, '$2')
  }
  return out
}
