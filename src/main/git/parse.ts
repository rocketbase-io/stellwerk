import type { GitBlocked, GitChange, GitChangeKind, GitCommit, GitStash } from '@shared/types'

/** Ein Eintrag aus `git worktree list --porcelain`. */
export interface WorktreeEntry {
  path: string
  head: string | null
  /** Kurzname, null bei detached HEAD. */
  branch: string | null
  bare: boolean
  locked: boolean
  prunable: boolean
}

/** Wertet `git worktree list --porcelain` aus (Blöcke durch Leerzeilen getrennt). */
export function parseWorktrees(output: string): WorktreeEntry[] {
  const out: WorktreeEntry[] = []
  for (const block of output.split(/\n\n+/)) {
    const lines = block.split('\n').filter(Boolean)
    const first = lines[0]
    if (!first?.startsWith('worktree ')) continue
    const e: WorktreeEntry = {
      path: first.slice('worktree '.length),
      head: null,
      branch: null,
      bare: false,
      locked: false,
      prunable: false,
    }
    for (const l of lines.slice(1)) {
      if (l.startsWith('HEAD ')) e.head = l.slice(5)
      else if (l.startsWith('branch ')) e.branch = l.slice(7).replace(/^refs\/heads\//, '')
      else if (l === 'bare') e.bare = true
      else if (l === 'locked' || l.startsWith('locked ')) e.locked = true
      else if (l === 'prunable' || l.startsWith('prunable ')) e.prunable = true
    }
    out.push(e)
  }
  return out
}

/** Format für `git for-each-ref`, passend zu `parseRefs`. */
export const REF_FORMAT = [
  '%(refname)',
  '%(refname:short)',
  '%(objectname:short)',
  '%(upstream:short)',
  '%(upstream:track,nobracket)',
  '%(worktreepath)',
  '%(committerdate:unix)',
  '%(contents:subject)',
].join('%00')

export interface RefEntry {
  /** Voller Name, z. B. `refs/heads/main`. */
  ref: string
  name: string
  hash: string
  upstream: string | null
  ahead: number
  behind: number
  /** Upstream existiert nicht mehr. */
  gone: boolean
  worktree: string | null
  date: number
  subject: string
}

/** „ahead 2, behind 1“ / „gone“ / „“ aus `%(upstream:track,nobracket)`. */
export function parseTrack(track: string): { ahead: number; behind: number; gone: boolean } {
  const ahead = /ahead (\d+)/.exec(track)
  const behind = /behind (\d+)/.exec(track)
  return {
    ahead: ahead ? Number(ahead[1]) : 0,
    behind: behind ? Number(behind[1]) : 0,
    gone: track.trim() === 'gone',
  }
}

/** Wertet `git for-each-ref --format=REF_FORMAT` aus; symbolische `…/HEAD`-Refs fallen weg. */
export function parseRefs(output: string): RefEntry[] {
  const out: RefEntry[] = []
  for (const line of output.split('\n')) {
    if (!line) continue
    const [ref, name, hash, upstream, track, worktree, date, ...subject] = line.split('\0')
    if (!ref || ref.endsWith('/HEAD')) continue
    out.push({
      ref,
      name: name ?? ref,
      hash: hash ?? '',
      upstream: upstream || null,
      ...parseTrack(track ?? ''),
      worktree: worktree || null,
      date: Number(date) * 1000 || 0,
      subject: subject.join('\0'),
    })
  }
  return out
}

export interface StatusResult {
  head: string | null
  /** Branch-Name, null bei detached HEAD. */
  branch: string | null
  upstream: string | null
  ahead: number
  behind: number
  changes: GitChange[]
}

/** Status-Buchstabe aus einem XY-Feld von porcelain v2 ('.' = unverändert). */
function kindOf(c: string): GitChangeKind {
  if (c === 'A' || c === 'D' || c === 'R' || c === 'C' || c === 'T') return c
  return 'M'
}

/**
 * Wertet `git status --porcelain=v2 -z --branch --untracked-files=all` aus. Eine Datei kann zweimal vorkommen:
 * gestaged (Index) und ungestaged (Arbeitsordner).
 */
export function parseStatusV2(output: string): StatusResult {
  const r: StatusResult = { head: null, branch: null, upstream: null, ahead: 0, behind: 0, changes: [] }
  const parts = output.split('\0')
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i]
    if (!p) continue
    if (p.startsWith('# ')) {
      const [, key, ...rest] = p.split(' ')
      const val = rest.join(' ')
      if (key === 'branch.oid') r.head = val === '(initial)' ? null : val
      else if (key === 'branch.head') r.branch = val === '(detached)' ? null : val
      else if (key === 'branch.upstream') r.upstream = val
      else if (key === 'branch.ab') {
        const m = /\+(\d+) -(\d+)/.exec(val)
        if (m) {
          r.ahead = Number(m[1])
          r.behind = Number(m[2])
        }
      }
      continue
    }
    const type = p[0]
    if (type === '?') {
      r.changes.push({ path: p.slice(2), origPath: null, kind: 'U', area: 'untracked' })
      continue
    }
    if (type === 'u') {
      // u XY sub m1 m2 m3 mW h1 h2 h3 path
      const path = p.split(' ').slice(10).join(' ')
      r.changes.push({ path, origPath: null, kind: '!', area: 'conflict' })
      continue
    }
    if (type !== '1' && type !== '2') continue
    const fields = p.split(' ')
    const xy = fields[1] ?? '..'
    // 1 XY sub mH mI mW hH hI path   |   2 XY sub mH mI mW hH hI Xscore path \0 origPath
    const path = fields.slice(type === '1' ? 8 : 9).join(' ')
    let origPath: string | null = null
    if (type === '2') {
      origPath = parts[i + 1] ?? null
      i += 1
    }
    if (xy[0] !== '.') r.changes.push({ path, origPath, kind: kindOf(xy[0]), area: 'staged' })
    if (xy[1] !== '.') r.changes.push({ path, origPath, kind: kindOf(xy[1]), area: 'unstaged' })
  }
  return r
}

/** Format für `git log`, passend zu `parseLog` (Felder \x1f, Datensätze \x1e). */
export const LOG_FORMAT = '%H%x1f%h%x1f%an%x1f%at%x1f%P%x1f%D%x1f%s%x1e'

export function parseLog(output: string): GitCommit[] {
  const out: GitCommit[] = []
  for (const rec of output.split('\x1e')) {
    const r = rec.replace(/^\n/, '')
    if (!r) continue
    const [hash, short, author, at, parents, refs, ...subject] = r.split('\x1f')
    if (!hash) continue
    const deco = refs ? refs.split(', ').filter(Boolean) : []
    out.push({
      hash,
      short: short ?? hash.slice(0, 7),
      author: author ?? '',
      date: Number(at) * 1000 || 0,
      parents: parents ? parents.split(' ').filter(Boolean) : [],
      // „origin/HEAD“ ist nur ein Zeiger auf den Standard-Branch des Remotes – kein eigener Branch.
      refs: deco
        .filter((s) => !s.startsWith('tag: '))
        .map((s) => s.replace(/^HEAD -> /, ''))
        .filter((s) => s !== 'HEAD' && !s.endsWith('/HEAD')),
      tags: deco.filter((s) => s.startsWith('tag: ')).map((s) => s.slice(5)),
      head: deco.some((s) => s === 'HEAD' || s.startsWith('HEAD -> ')),
      subject: subject.join('\x1f'),
      pushed: true,
    })
  }
  return out
}

/** Wertet `git diff --name-status -z -M` aus. */
export function parseNameStatus(output: string): GitChange[] {
  const out: GitChange[] = []
  const parts = output.split('\0')
  for (let i = 0; i < parts.length; i++) {
    const st = parts[i]
    if (!st) continue
    const c = st[0]
    if (c === 'R' || c === 'C') {
      const from = parts[i + 1] ?? ''
      const to = parts[i + 2] ?? ''
      out.push({ path: to, origPath: from, kind: c, area: 'commit' })
      i += 2
    } else {
      out.push({ path: parts[i + 1] ?? '', origPath: null, kind: kindOf(c), area: 'commit' })
      i += 1
    }
  }
  return out
}

export interface PatchHunk {
  header: string
  /** Der Block samt `@@`-Zeile, so wie git ihn ausgibt. */
  text: string
  from: number
  to: number
  added: number
  removed: number
}

/** Zerlegt `git diff` einer einzelnen Datei in Kopf (bis zum ersten `@@`) und Blöcke. */
export function splitPatch(diff: string): { head: string; hunks: PatchHunk[] } {
  const lines = diff.split('\n')
  if (lines[lines.length - 1] === '') lines.pop()
  const first = lines.findIndex((l) => l.startsWith('@@ '))
  if (first < 0) return { head: '', hunks: [] }
  const head = `${lines.slice(0, first).join('\n')}\n`
  const hunks: PatchHunk[] = []
  let cur: string[] = []
  const flush = (): void => {
    if (!cur.length) return
    const m = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/.exec(cur[0])
    const start = m ? Number(m[1]) : 0
    const count = m ? (m[2] === undefined ? 1 : Number(m[2])) : 0
    const body = cur.slice(1)
    hunks.push({
      header: cur[0],
      text: `${cur.join('\n')}\n`,
      from: start,
      to: Math.max(start, start + count - 1),
      added: body.filter((l) => l.startsWith('+')).length,
      removed: body.filter((l) => l.startsWith('-')).length,
    })
    cur = []
  }
  for (const l of lines.slice(first)) {
    if (l.startsWith('@@ ')) flush()
    cur.push(l)
  }
  flush()
  return { head, hunks }
}

/** Dateien mit Konflikt aus `git merge-tree --write-tree --name-only --no-messages` (erste Zeile = Tree). */
export function parseMergeTreeConflicts(output: string): string[] {
  const lines = output.split('\n').filter(Boolean)
  return [...new Set(lines.slice(1))]
}

/** Ordnername für einen neuen Worktree neben dem Haupt-Repo: `<repo>-<branch>`. */
export function worktreeDirName(repoName: string, branch: string): string {
  const slug = branch
    .replace(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
  return `${repoName}-${slug || 'worktree'}`
}

/**
 * Stehen offene Änderungen im Weg? Wertet die Meldungen von switch, merge, pull und rebase aus; null = anderer Fehler.
 * `vague`: git nennt die versionierten Dateien nicht oder nicht eindeutig (beim Merge mit Gestagtem stehen sie durch
 * Leerzeichen getrennt in einer Zeile) – dann muss die Liste aus `git status` kommen.
 */
export function parseBlocked(output: string): (GitBlocked & { vague: boolean }) | null {
  const files = new Set<string>()
  const untracked = new Set<string>()
  let vague = false
  let hit = false
  let into: Set<string> | null = null
  for (const l of output.split('\n')) {
    if (/local changes to the following files would be overwritten by/.test(l)) into = files
    else if (/untracked working tree files would be (overwritten|removed) by/.test(l)) into = untracked
    else if (into && l.startsWith('\t')) into.add(l.slice(1))
    else if (into === files && l.startsWith('  ')) vague = true
    else {
      into = null
      if (/You have unstaged changes|index contains uncommitted changes/i.test(l)) vague = true
    }
    if (into || vague) hit = true
  }
  return hit ? { files: [...files], untracked: [...untracked], vague } : null
}

/** Zuletzt verlassene Branches aus dem Reflog von HEAD (`%gs`, neueste zuerst). */
export function parseRecent(output: string): string[] {
  const out = new Set<string>()
  for (const l of output.split('\n')) {
    const m = /^checkout: moving from (\S+) to \S+$/.exec(l)
    if (m) out.add(m[1])
  }
  return [...out]
}

export const STASH_FORMAT = '%H%x1f%ct%x1f%gs'

/** Marke der Stash-Einträge, die stellwerk selbst anlegt; `id` macht den eigenen Eintrag auffindbar. */
export const stashMark = (kind: 'left' | 'smart', id: string): string => `stellwerk-${kind}-${id}`

/** Wertet `git stash list --format=STASH_FORMAT` aus. */
export function parseStashes(output: string): GitStash[] {
  return output
    .split('\n')
    .filter(Boolean)
    .map((l) => {
      const [hash, at, ...msg] = l.split('\x1f')
      const message = msg.join('\x1f')
      // „On <branch>: <Nachricht>“ bzw. „WIP on <branch>: …“; ein Branch-Name enthält nie einen Doppelpunkt.
      const branch = /^(?:WIP on|On) ([^:]+): /.exec(message)?.[1] ?? null
      const auto = /: stellwerk-(left|smart)-[0-9a-f]+$/.exec(message)?.[1] as 'left' | 'smart' | undefined
      return {
        hash,
        date: Number(at) * 1000 || 0,
        message,
        branch: branch === '(no branch)' ? null : branch,
        auto: auto ?? null,
      }
    })
}
