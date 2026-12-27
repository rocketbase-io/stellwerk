import { basename, posix, resolve, win32 } from 'node:path'
import { toPosix, winNative } from '@shared/paths'
import { run } from './exec'
import { sameDir } from '../git/canon'
import { isBroadRoot } from '../files/guard'
import type { BlameLine, FileCommit, GitInfo, GitMark } from '@shared/types'

/**
 * Wertet `git rev-parse --abbrev-ref HEAD --git-dir --git-common-dir --show-toplevel` aus.
 * Ein verknüpfter Worktree hat ein anderes git-dir als das gemeinsame. git nennt die beiden mal absolut, mal relativ
 * zu `cwd` – unter Windows dann in verschiedener Schreibweise (`cwd` mit Kurznamen, git mit langen), über einen Link
 * auch sonst. Deshalb zählt der Ordner, nicht der Text (`sameDir`).
 */
export function parseRevParse(cwd: string, output: string): Pick<GitInfo, 'branch' | 'worktree'> | null {
  const [head, gitDir, commonDir, toplevel] = output.trim().split(/\r?\n/)
  if (!head || !gitDir || !commonDir) return null
  const isWorktree = !sameDir(resolve(cwd, gitDir), resolve(cwd, commonDir))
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
  const info = out === null ? null : parseRevParse(cwd, out)
  if (!info) return null
  // Scheitert ohne Upstream, also auch ohne Branch.
  const counts = await run('git', ['-C', cwd, 'rev-list', '--left-right', '--count', 'HEAD...@{upstream}'])
  const [ahead, behind] = (counts ?? '').trim().split(/\s+/).map(Number)
  return { ...info, ahead: ahead || 0, behind: behind || 0 }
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

  clear(): void {
    this.cache.clear()
  }
}

/**
 * Wertet `git status --porcelain -z` aus: absolute Pfade aller geänderten, neuen oder gelöschten Dateien.
 * Pfade in porcelain sind relativ zur Wurzel des Repos; bei Umbenennungen folgt der alte Pfad als eigener Eintrag.
 */
export function parsePorcelainZ(
  root: string,
  output: string,
  platform: string = process.platform,
): Set<string> {
  // Windows: git nennt die Wurzel als `C:/x`; hier wie in den Transcripts (`winNative`) gilt `C:\x`.
  const abs = (file: string): string =>
    platform === 'win32' ? winNative(win32.resolve(root, file)) : posix.resolve(root, file)
  const files = new Set<string>()
  const parts = output.split('\0')
  for (let i = 0; i < parts.length; i++) {
    const entry = parts[i]
    if (entry.length < 4) continue
    const xy = entry.slice(0, 2)
    files.add(abs(entry.slice(3)))
    if (xy.includes('R') || xy.includes('C')) {
      const from = parts[i + 1]
      if (from) files.add(abs(from))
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
  if (!root || isBroadRoot(root)) return null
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

/** Git-Markierung aus dem XY-Code von `git status --porcelain`. */
export function markFromXY(xy: string): GitMark {
  if (xy === '??') return 'U'
  if (/^(UU|AA|DD|AU|UA|DU|UD)$/.test(xy)) return 'C'
  if (xy.includes('R') || xy.includes('C')) return 'R'
  if (xy[0] === 'A') return 'A'
  if (xy.includes('D')) return 'D'
  return 'M'
}

/**
 * Markierungen je Datei, Pfade relativ zu `base` (Projektordner) und immer mit `/` – so sucht sie der Renderer.
 * porcelain-Pfade sind relativ zur Repo-Wurzel `toplevel`; Dateien außerhalb von `base` fallen weg.
 */
export function parseStatusMarks(
  toplevel: string,
  base: string,
  output: string,
  platform: string = process.platform,
): Record<string, GitMark> {
  const p = platform === 'win32' ? win32 : posix
  const marks: Record<string, GitMark> = {}
  const parts = output.split('\0')
  for (let i = 0; i < parts.length; i++) {
    const entry = parts[i]
    if (entry.length < 4) continue
    const xy = entry.slice(0, 2)
    const rel = p.relative(base, p.resolve(toplevel, entry.slice(3)))
    if (!rel.startsWith('..') && !p.isAbsolute(rel))
      marks[platform === 'win32' ? toPosix(rel) : rel] = markFromXY(xy)
    if (xy.includes('R') || xy.includes('C')) i += 1
  }
  return marks
}

/** Git-Markierungen für den Projektordner; leer außerhalb von git. */
export async function readStatusMarks(base: string): Promise<Record<string, GitMark>> {
  // Ein Dotfiles-Repo im Home: `--untracked-files=all` ginge durch alle geschützten Ordner.
  if (isBroadRoot(base)) return {}
  const toplevel = (await run('git', ['-C', base, 'rev-parse', '--show-toplevel']))?.trim()
  if (!toplevel) return {}
  const out = await run(
    'git',
    ['-C', base, 'status', '--porcelain=v1', '-z', '--untracked-files=all', '--', '.'],
    6000,
  )
  return out === null ? {} : parseStatusMarks(toplevel, base, out)
}

/** Inhalt einer Datei (relativ zu `base`) im letzten Commit; null, wenn es sie dort nicht gibt. */
export function readHeadFile(base: string, rel: string): Promise<string | null> {
  return run('git', ['-C', base, 'show', `HEAD:./${rel}`], 4000)
}

/** Revision für `git show`/Vergleiche: Hash, Branch, Tag, `HEAD~2` … – nie eine Option. */
export const isSafeRev = (rev: string): boolean => /^[\w][\w./@{}^~-]*$/.test(rev) && !rev.includes('..')

/** Inhalt einer Datei in einer beliebigen Revision; null, wenn es sie dort nicht gibt. */
export function readFileAt(base: string, rel: string, rev: string): Promise<string | null> {
  if (!isSafeRev(rev)) return Promise.resolve(null)
  return run('git', ['-C', base, 'show', `${rev}:./${rel}`], 6000)
}

/** `git blame --porcelain` → je Zeile (ab 1) Commit, Autor, Zeit, Betreff. Nicht eingecheckte Zeilen: hash 0000…. */
export function parseBlame(out: string): BlameLine[] {
  const info = new Map<string, Omit<BlameLine, 'line' | 'hash'>>()
  const lines: BlameLine[] = []
  let cur: { hash: string; line: number } | null = null
  let pending: Partial<Omit<BlameLine, 'line' | 'hash'>> = {}
  for (const l of out.split('\n')) {
    const head = /^([0-9a-f]{40}) \d+ (\d+)/.exec(l)
    if (head) {
      cur = { hash: head[1], line: Number(head[2]) }
      pending = { ...(info.get(head[1]) ?? {}) }
      continue
    }
    if (!cur) continue
    if (l.startsWith('author ')) pending.author = l.slice(7)
    else if (l.startsWith('author-time ')) pending.time = Number(l.slice(12)) * 1000
    else if (l.startsWith('summary ')) pending.summary = l.slice(8)
    else if (l.startsWith('\t')) {
      const meta = { author: pending.author ?? '', time: pending.time ?? 0, summary: pending.summary ?? '' }
      info.set(cur.hash, meta)
      lines.push({ line: cur.line, hash: cur.hash, ...meta })
      cur = null
    }
  }
  return lines
}

export async function blameFile(base: string, rel: string): Promise<BlameLine[] | null> {
  const out = await run('git', ['-C', base, 'blame', '--porcelain', '--', rel], 15000)
  return out === null ? null : parseBlame(out)
}

/** Commits, die eine Datei geändert haben (auch über Umbenennungen), neueste zuerst. */
export async function fileLog(base: string, rel: string, limit = 200): Promise<FileCommit[]> {
  const out = await run(
    'git',
    [
      '-C',
      base,
      'log',
      '--follow',
      `-n${limit}`,
      '--format=%H%x1f%h%x1f%an%x1f%at%x1f%s',
      '--name-only',
      '--',
      rel,
    ],
    15000,
  )
  if (!out) return []
  const res: FileCommit[] = []
  // eslint-disable-next-line no-control-regex -- Trennzeichen aus --format
  for (const block of out.split(/\n(?=[0-9a-f]{40}\x1f)/)) {
    const [head, ...rest] = block.trim().split('\n')
    const [hash, short, author, at, subject] = head.split('\x1f')
    if (!hash) continue
    // Pfad der Datei in diesem Commit (vor Umbenennungen ein anderer), relativ zum Repo.
    const path = rest.find((x) => x.trim())?.trim() ?? null
    res.push({ hash, short, author, date: Number(at) * 1000, subject, path })
  }
  return res
}

/** Lokale und entfernte Branches (für „Mit Branch vergleichen“). */
export async function listBranches(base: string): Promise<string[]> {
  const out = await run('git', [
    '-C',
    base,
    'for-each-ref',
    '--sort=-committerdate',
    '--format=%(refname:short)',
    'refs/heads',
    'refs/remotes',
    'refs/tags',
  ])
  return (out ?? '')
    .split('\n')
    .map((s) => s.trim())
    .filter((s) => s && !s.endsWith('/HEAD'))
}

/** Datei im Stand eines Commits, dessen Pfad relativ zum Repo bekannt ist (Verlauf über Umbenennungen). */
export async function readRepoFileAt(base: string, repoPath: string, rev: string): Promise<string | null> {
  if (!isSafeRev(rev) || repoPath.startsWith('-')) return null
  return run('git', ['-C', base, 'show', `${rev}:${repoPath}`], 6000)
}
