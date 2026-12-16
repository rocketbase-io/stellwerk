import { readdir } from 'node:fs/promises'
import { join } from 'node:path'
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

/**
 * Alle Dateien des Projekts, relativ und sortiert. In git-Repos über `git ls-files` (respektiert .gitignore,
 * enthält neue Dateien, ohne gelöschte), sonst ein begrenzter Durchlauf mit Standard-Ausnahmen. Im Home und darüber
 * leer (`isBroadRoot`).
 */
export async function listFiles(root: string): Promise<string[]> {
  if (isBroadRoot(root)) return []
  const listed = await run('git', ['-C', root, 'ls-files', '-co', '--exclude-standard', '-z'], 8000)
  if (listed !== null) {
    const deleted = new Set(splitZ((await run('git', ['-C', root, 'ls-files', '-d', '-z'], 8000)) ?? ''))
    return splitZ(listed)
      .filter((f) => !deleted.has(f))
      .slice(0, MAX_FILES)
      .sort()
  }
  return walk(root)
}

async function walk(root: string): Promise<string[]> {
  const out: string[] = []
  const queue = ['']
  while (queue.length && out.length < MAX_FILES) {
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
        if (!SKIP_DIRS.has(e.name) && !isProtectedDir(join(root, rel))) queue.push(rel)
      } else if (e.isFile() || e.isSymbolicLink()) {
        if (e.name !== '.DS_Store') out.push(rel)
      }
    }
  }
  return out.slice(0, MAX_FILES).sort()
}
