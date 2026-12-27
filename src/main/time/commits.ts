import { join } from 'node:path'
import { run } from '../inspect/exec'
import type { TimeCommit } from '@shared/types'

export interface FoundCommit {
  commit: TimeCommit
  /** Geänderte Dateien, absolut. */
  files: string[]
}

const repos = new Map<string, { email: string | null; root: string }>()

/**
 * Eigene Commits (nach `user.email`) aller Branches im Zeitraum, mit ihren Dateien. Läuft dort, wo das Repo liegt:
 * im Hauptprozess oder im Agent auf einem Host.
 */
export async function readCommits(cwd: string, from: number, to: number): Promise<FoundCommit[]> {
  if (!repos.has(cwd)) {
    const email = (await run('git', ['-C', cwd, 'config', 'user.email']))?.trim() || null
    const root = (await run('git', ['-C', cwd, 'rev-parse', '--show-toplevel']))?.trim() || cwd
    repos.set(cwd, { email, root })
    if (repos.size > 200) repos.delete(repos.keys().next().value!)
  }
  const { email, root } = repos.get(cwd)!
  const out = await run(
    'git',
    [
      '-C',
      cwd,
      'log',
      '--all',
      '--name-only',
      `--since=@${Math.floor(from / 1000)}`,
      `--until=@${Math.ceil(to / 1000)}`,
      '--format=%x1e%H%x09%ct%x09%ae%x09%s',
    ],
    5000,
  )
  const seen = new Set<string>()
  const commits: FoundCommit[] = []
  for (const rec of (out ?? '').split('\x1e')) {
    const [head, ...fileLines] = rec.split('\n')
    const [hash, ct, ae, ...rest] = head.split('\t')
    if (!hash || !ct || seen.has(hash) || (email && ae !== email)) continue
    seen.add(hash)
    commits.push({
      commit: { hash, at: Number(ct) * 1000, subject: rest.join('\t') },
      files: fileLines.filter(Boolean).map((f) => join(root, f)),
    })
  }
  return commits
}
