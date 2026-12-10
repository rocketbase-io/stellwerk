import { basename, resolve } from 'node:path'
import { run } from './exec'
import type { GitInfo } from '@shared/types'

/**
 * Wertet `git rev-parse --abbrev-ref HEAD --git-dir --git-common-dir --show-toplevel` aus.
 * Ein verknüpfter Worktree hat ein anderes git-dir als das gemeinsame.
 */
export function parseRevParse(cwd: string, output: string): GitInfo | null {
  const [head, gitDir, commonDir, toplevel] = output.trim().split('\n')
  if (!head || !gitDir || !commonDir) return null
  const isWorktree = resolve(cwd, gitDir) !== resolve(cwd, commonDir)
  return {
    branch: head === 'HEAD' ? 'detached' : head,
    worktree: isWorktree && toplevel ? basename(toplevel) : null,
  }
}

export async function readGit(cwd: string): Promise<GitInfo | null> {
  const out = await run('git', [
    '-C',
    cwd,
    'rev-parse',
    '--abbrev-ref',
    'HEAD',
    '--git-dir',
    '--git-common-dir',
    '--show-toplevel',
  ])
  return out === null ? null : parseRevParse(cwd, out)
}

/** Kurzzeit-Cache, damit nicht jeder Poll pro Tab git startet. */
export class GitCache {
  private cache = new Map<string, { at: number; info: GitInfo | null }>()
  constructor(private ttlMs = 3000) {}

  async get(cwd: string): Promise<GitInfo | null> {
    const hit = this.cache.get(cwd)
    if (hit && Date.now() - hit.at < this.ttlMs) return hit.info
    const info = await readGit(cwd)
    this.cache.set(cwd, { at: Date.now(), info })
    return info
  }
}

/**
 * Wertet `git status --porcelain -z` aus: absolute Pfade aller geänderten, neuen oder gelöschten Dateien.
 * Pfade in porcelain sind relativ zur Wurzel des Repos; bei Umbenennungen folgt der alte Pfad als eigener Eintrag.
 */
export function parsePorcelainZ(root: string, output: string): Set<string> {
  const files = new Set<string>()
  const parts = output.split('\0')
  for (let i = 0; i < parts.length; i++) {
    const entry = parts[i]
    if (entry.length < 4) continue
    const xy = entry.slice(0, 2)
    files.add(resolve(root, entry.slice(3)))
    if (xy.includes('R') || xy.includes('C')) {
      const from = parts[i + 1]
      if (from) files.add(resolve(root, from))
      i += 1
    }
  }
  return files
}

export interface DirtyState {
  root: string
  files: Set<string>
}

/** Noch nicht committete Dateien des Repos, in dem `cwd` liegt; null außerhalb von git. */
export async function readDirty(cwd: string): Promise<DirtyState | null> {
  const root = (await run('git', ['-C', cwd, 'rev-parse', '--show-toplevel']))?.trim()
  if (!root) return null
  const out = await run('git', ['-C', root, 'status', '--porcelain', '-z', '--untracked-files=all'], 4000)
  return out === null ? null : { root, files: parsePorcelainZ(root, out) }
}

/** Zeitpunkt (ms) des letzten Commits, der `file` geändert hat; 0, wenn es keinen gibt. */
export async function lastCommitAt(root: string, file: string): Promise<number> {
  const out = await run('git', ['-C', root, 'log', '-1', '--format=%ct', '--', file])
  const s = Number(out?.trim())
  return Number.isFinite(s) && s > 0 ? s * 1000 : 0
}

/** Kurzzeit-Cache für `readDirty` je Ordner. */
export class DirtyCache {
  private cache = new Map<string, { at: number; state: DirtyState | null }>()
  constructor(private ttlMs = 4000) {}

  async get(cwd: string): Promise<DirtyState | null> {
    const hit = this.cache.get(cwd)
    if (hit && Date.now() - hit.at < this.ttlMs) return hit.state
    const state = await readDirty(cwd)
    this.cache.set(cwd, { at: Date.now(), state })
    return state
  }
}
