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
