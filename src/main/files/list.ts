import { readdir } from 'node:fs/promises'
import { join } from 'node:path'
import type { FileListing } from '@shared/types'
import { run } from '../inspect/exec'
import { isBroadRoot, isProtectedDir } from './guard'

export const MAX_FILES = 50_000
/** Ordner, die ohne git nie gelistet werden. */
const SKIP_DIRS = new Set([
  'node_modules',
  '.git',
  'dist',
  'out',
  'build',
  '.next',
  '.turbo',
  '.cache',
  'target',
])

/** Zerlegt NUL-getrennte git-Ausgabe. */
export const splitZ = (out: string): string[] => out.split('\0').filter(Boolean)

/** Ignorierte Ordner, die nie durchlaufen werden (zu groß, nur Build-Ausgabe/Abhängigkeiten). */
const HEAVY_DIRS = new Set([
  ...SKIP_DIRS,
  '.nuxt',
  '.svelte-kit',
  '.parcel-cache',
  '.gradle',
  '.venv',
  'venv',
  '__pycache__',
  '.pytest_cache',
  '.mypy_cache',
  'coverage',
  'vendor',
  'Pods',
  'DerivedData',
])
/** Höchstens so viele ignorierte Dateien (gegen riesige Ausgabeordner ohne bekannten Namen). */
const MAX_IGNORED = 5_000

/**
 * Alle Dateien des Projekts, relativ und sortiert. In git-Repos über `git ls-files` (enthält neue Dateien, ohne
 * gelöschte) plus ignorierte Dateien wie `.env` – ignorierte Ordner nur, wenn sie nicht nach Build-Ausgabe oder
 * Abhängigkeiten aussehen (`HEAVY_DIRS`). Sonst ein begrenzter Durchlauf mit Standard-Ausnahmen. Im Home und
 * darüber leer (`isBroadRoot`).
 */
export async function listFiles(root: string): Promise<FileListing> {
  if (isBroadRoot(root)) return { files: [], ignored: [] }
  const listed = await run('git', ['-C', root, 'ls-files', '-co', '--exclude-standard', '-z'], 8000)
  if (listed === null) return { files: await walk(root, SKIP_DIRS, MAX_FILES), ignored: [] }
  const deleted = new Set(splitZ((await run('git', ['-C', root, 'ls-files', '-d', '-z'], 8000)) ?? ''))
  const files = splitZ(listed).filter((f) => !deleted.has(f))
  const ignored: string[] = []
  const raw = await run(
    'git',
    ['-C', root, 'ls-files', '-o', '-i', '--exclude-standard', '--directory', '-z'],
    8000,
  )
  let budget = MAX_IGNORED
  for (const entry of splitZ(raw ?? '')) {
    if (budget <= 0) break
    if (!entry.endsWith('/')) {
      if (baseName(entry) === '.DS_Store') continue
      files.push(entry)
      ignored.push(entry)
      budget--
      continue
    }
    const dir = entry.slice(0, -1)
    if (dir.split('/').some((p) => HEAVY_DIRS.has(p)) || isProtectedDir(join(root, dir))) continue
    const inside = await walk(join(root, dir), HEAVY_DIRS, budget)
    if (!inside.length) continue
    budget -= inside.length
    ignored.push(entry)
    for (const f of inside) files.push(`${dir}/${f}`)
  }
  return { files: files.slice(0, MAX_FILES).sort(), ignored }
}

const baseName = (p: string): string => p.slice(p.lastIndexOf('/') + 1)

async function walk(root: string, skip: Set<string>, max: number): Promise<string[]> {
  const out: string[] = []
  const queue = ['']
  while (queue.length && out.length < max) {
    const dir = queue.shift()!
    let entries
    try {
      entries = await readdir(join(root, dir), { withFileTypes: true })
    } catch {
      continue
    }
    for (const e of entries) {
      const rel = dir ? `${dir}/${e.name}` : e.name
      if (e.isDirectory()) {
        if (!skip.has(e.name) && !isProtectedDir(join(root, rel))) queue.push(rel)
      } else if (e.isFile() || e.isSymbolicLink()) {
        if (e.name !== '.DS_Store') out.push(rel)
      }
    }
  }
  return out.slice(0, max).sort()
}
