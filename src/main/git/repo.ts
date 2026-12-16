import { existsSync, realpathSync } from 'node:fs'
import { readFile, stat } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import type {
  GitAction,
  GitBranch,
  GitChange,
  GitChanges,
  GitCommit,
  GitDiff,
  GitDiffSpec,
  GitMergePreview,
  GitOverview,
  GitRemoteBranch,
  GitResult,
  GitWorkdir,
} from '@shared/types'
import { t } from '@shared/i18n'
import { resolveInside } from '../files/guard'
import {
  LOG_FORMAT,
  REF_FORMAT,
  parseLog,
  parseMergeTreeConflicts,
  parseNameStatus,
  parseRefs,
  parseStatusV2,
  parseWorktrees,
  worktreeDirName,
} from './parse'
import { errorText, git, gitBuffer } from './run'

export interface GitDeps {
  /** Projektordner der Gruppe (wirft, wenn es die Gruppe nicht gibt). */
  groupRoot(groupId: string): string
  /** Ordner der Tabs der Gruppe. */
  tabDirs(groupId: string): string[]
  /** Namen der Claude-Sessions, die gerade in `dir` arbeiten. */
  busyIn(dir: string): string[]
  confirm(o: { message: string; detail: string; ok: string }): Promise<boolean>
  openTerminal(groupId: string, cwd: string): void
}

interface WorkdirEntry {
  path: string
  name: string
  kind: GitWorkdir['kind']
  locked: boolean
  prunable: boolean
}

const MAX_FILE = 3 * 1024 * 1024
const NET_TIMEOUT = 120_000
const HOOK_TIMEOUT = 180_000
const LOG_PAGE = 100

const ok = (message: string): GitResult => ({ ok: true, message })
const fail = (message: string): GitResult => ({ ok: false, message })
const cancelled = (): GitResult => ({ ok: false, message: t('git:main.cancelled'), cancelled: true })

function real(p: string): string {
  try {
    return realpathSync(p)
  } catch {
    return p
  }
}

function isBinary(buf: Buffer): boolean {
  return buf.subarray(0, 8000).includes(0)
}

/** Ein Ref-Name, der nicht wie eine Option aussieht (git bekommt ihn zusätzlich hinter --end-of-options). */
function plainRef(ref: unknown): string {
  if (typeof ref !== 'string' || !ref || ref.startsWith('-') || /[\0\n\r]/.test(ref))
    throw new Error(t('git:main.invalidRef', { ref: String(ref) }))
  return ref
}

function plainHash(h: unknown): string {
  if (typeof h !== 'string' || !/^[0-9a-f]{7,64}$/.test(h)) throw new Error(t('git:main.invalidCommit'))
  return h
}

/** Git-Zugriffe der Git-Ansicht. Arbeitsordner kommen nur aus `workdirs()` – alles andere wird abgelehnt. */
export class GitService {
  private chains = new Map<string, Promise<unknown>>()
  private toplevels = new Map<string, { at: number; top: string | null }>()
  private entries = new Map<string, { at: number; repo: string | null; list: WorkdirEntry[] }>()
  private unpushed = new Map<string, number>()
  private unpushedSig = ''

  constructor(private deps: GitDeps) {}

  // ---------- Arbeitsordner ----------

  private async toplevel(dir: string): Promise<string | null> {
    const hit = this.toplevels.get(dir)
    if (hit && Date.now() - hit.at < 30_000) return hit.top
    const r = await git(dir, ['rev-parse', '--show-toplevel'], { timeoutMs: 5000 })
    const top = r.ok ? real(r.stdout.trim()) : null
    this.toplevels.set(dir, { at: Date.now(), top })
    return top
  }

  /** Worktrees des Repos im Projektordner + Ordner von Tabs der Gruppe, die in einem anderen Repo liegen. */
  private async workdirs(
    groupId: string,
    fresh = false,
  ): Promise<{ repo: string | null; list: WorkdirEntry[] }> {
    const hit = this.entries.get(groupId)
    if (!fresh && hit && Date.now() - hit.at < 3000) return hit
    const root = this.deps.groupRoot(groupId)
    const repo = existsSync(root) ? await this.toplevel(root) : null
    const list: WorkdirEntry[] = []
    if (repo) {
      const r = await git(repo, ['worktree', 'list', '--porcelain'], { timeoutMs: 5000 })
      const wts = r.ok ? parseWorktrees(r.stdout).filter((w) => !w.bare) : []
      wts.forEach((w, i) =>
        list.push({
          path: real(w.path),
          name: basename(w.path),
          kind: i === 0 ? 'main' : 'worktree',
          locked: w.locked,
          prunable: w.prunable,
        }),
      )
      if (list.length === 0)
        list.push({ path: repo, name: basename(repo), kind: 'main', locked: false, prunable: false })
    }
    for (const dir of new Set(this.deps.tabDirs(groupId))) {
      if (!existsSync(dir)) continue
      const top = await this.toplevel(dir)
      if (!top || list.some((e) => e.path === top)) continue
      list.push({ path: top, name: basename(top), kind: 'clone', locked: false, prunable: false })
    }
    const v = { at: Date.now(), repo, list }
    this.entries.set(groupId, v)
    return v
  }

  /** Prüft, dass `wd` ein Arbeitsordner der Gruppe ist. */
  private async wd(groupId: string, wd: unknown): Promise<WorkdirEntry> {
    if (typeof wd !== 'string') throw new Error(t('git:main.invalidFolder'))
    let e = (await this.workdirs(groupId)).list.find((x) => x.path === wd)
    e ??= (await this.workdirs(groupId, true)).list.find((x) => x.path === wd)
    if (!e) throw new Error(t('git:main.notAWorkdir', { path: wd }))
    return e
  }

  private async repoOf(groupId: string): Promise<string> {
    const { repo } = await this.workdirs(groupId)
    if (!repo) throw new Error(t('git:main.notARepo'))
    return repo
  }

  /** Relative Pfade prüfen (bleiben im Arbeitsordner). */
  private paths(wd: string, paths: unknown): string[] {
    if (!Array.isArray(paths) || paths.length === 0) throw new Error(t('git:main.noFiles'))
    return paths.map((p) => {
      resolveInside(wd, String(p))
      return String(p)
    })
  }

  // ---------- Lesen ----------

  async overview(groupId: string): Promise<GitOverview> {
    const { repo, list } = await this.workdirs(groupId, true)
    const workdirs = await Promise.all(list.map((e) => this.workdirState(e)))
    if (!repo) return { repo: null, workdirs, branches: [], remoteBranches: [], remotes: [] }
    const [refsOut, remotesOut] = await Promise.all([
      git(repo, ['for-each-ref', `--format=${REF_FORMAT}`, 'refs/heads', 'refs/remotes'], {
        timeoutMs: 10_000,
      }),
      git(repo, ['remote'], { timeoutMs: 5000 }),
    ])
    const remotes = remotesOut.ok ? remotesOut.stdout.split('\n').filter(Boolean) : []
    const refs = refsOut.ok ? parseRefs(refsOut.stdout) : []
    const local = refs.filter((r) => r.ref.startsWith('refs/heads/'))
    // Ergebnis von „nicht gepusht“ hängt nur am Branch-Stand und den Remote-Refs → zwischenspeichern.
    const remoteSig = refs
      .filter((r) => r.ref.startsWith('refs/remotes/'))
      .map((r) => r.hash)
      .join(',')
    if (remoteSig !== this.unpushedSig) {
      this.unpushedSig = remoteSig
      this.unpushed.clear()
    }
    const branches: GitBranch[] = await Promise.all(
      local.map(async (r, i) => ({
        name: r.name,
        hash: r.hash,
        upstream: r.upstream,
        ahead: r.ahead,
        behind: r.behind,
        gone: r.gone,
        worktree: r.worktree ? real(r.worktree) : null,
        date: r.date,
        subject: r.subject,
        unpushed:
          !r.upstream && remotes.length > 0 && i < 40 ? await this.countUnpushed(repo, r.ref, r.hash) : null,
      })),
    )
    branches.sort((a, b) => b.date - a.date)
    const remoteBranches: GitRemoteBranch[] = refs
      .filter((r) => r.ref.startsWith('refs/remotes/'))
      .map((r) => ({
        name: r.name,
        remote: r.name.split('/')[0] ?? '',
        hash: r.hash,
        date: r.date,
        subject: r.subject,
      }))
      .sort((a, b) => b.date - a.date)
    return { repo, workdirs, branches, remoteBranches, remotes }
  }

  private async countUnpushed(repo: string, ref: string, hash: string): Promise<number | null> {
    const key = `${repo}\0${hash}`
    const hit = this.unpushed.get(key)
    if (hit !== undefined) return hit
    const r = await git(repo, ['rev-list', '--count', ref, '--not', '--remotes'], { timeoutMs: 5000 })
    const n = r.ok ? Number(r.stdout.trim()) || 0 : null
    if (n !== null) this.unpushed.set(key, n)
    return n
  }

  private async workdirState(e: WorkdirEntry): Promise<GitWorkdir> {
    const base: GitWorkdir = {
      path: e.path,
      name: e.name,
      kind: e.kind,
      branch: null,
      head: null,
      upstream: null,
      ahead: 0,
      behind: 0,
      changes: 0,
      conflicts: 0,
      merging: false,
      locked: e.locked,
      prunable: e.prunable,
      error: null,
    }
    if (!existsSync(e.path)) return { ...base, error: t('git:main.folderMissing') }
    const [st, merge] = await Promise.all([
      git(e.path, ['status', '--porcelain=v2', '-z', '--branch', '--untracked-files=all'], {
        timeoutMs: 10_000,
      }),
      git(e.path, ['rev-parse', '-q', '--verify', 'MERGE_HEAD'], { timeoutMs: 5000 }),
    ])
    if (!st.ok) return { ...base, error: errorText(st, t('git:main.statusFailed')) }
    const s = parseStatusV2(st.stdout)
    return {
      ...base,
      branch: s.branch,
      head: s.head,
      upstream: s.upstream,
      ahead: s.ahead,
      behind: s.behind,
      changes: new Set(s.changes.map((c) => c.path)).size,
      conflicts: s.changes.filter((c) => c.area === 'conflict').length,
      merging: merge.ok,
    }
  }

  async changes(groupId: string, wdPath: string): Promise<GitChanges> {
    const { path: wd } = await this.wd(groupId, wdPath)
    const [st, merge] = await Promise.all([
      git(wd, ['status', '--porcelain=v2', '-z', '--branch', '--untracked-files=all'], { timeoutMs: 10_000 }),
      git(wd, ['rev-parse', '-q', '--verify', 'MERGE_HEAD'], { timeoutMs: 5000 }),
    ])
    if (!st.ok) throw new Error(errorText(st, t('git:main.statusFailed')))
    let mergeSource: string | null = null
    if (merge.ok) {
      const name = await git(wd, [
        'name-rev',
        '--name-only',
        '--refs=refs/heads/*',
        '--refs=refs/remotes/*',
        'MERGE_HEAD',
      ])
      const n = name.ok ? name.stdout.trim().replace(/^remotes\//, '') : ''
      mergeSource = n && n !== 'undefined' ? n : merge.stdout.trim().slice(0, 8)
    }
    return { changes: parseStatusV2(st.stdout).changes, merging: merge.ok, mergeSource }
  }

  async log(groupId: string, wdPath: string, refIn: string, skip: number): Promise<GitCommit[]> {
    const { path: wd } = await this.wd(groupId, wdPath)
    const ref = plainRef(refIn)
    const n = Math.max(0, Math.floor(Number(skip) || 0))
    const [out, unpushed, remotes] = await Promise.all([
      git(
        wd,
        ['log', `--format=${LOG_FORMAT}`, `-n${LOG_PAGE}`, `--skip=${n}`, '--end-of-options', ref, '--'],
        {
          timeoutMs: 15_000,
        },
      ),
      // ref beginnt nie mit '-' (plainRef); --end-of-options ginge hier nicht, danach wäre --not ein Ref-Name.
      git(wd, ['rev-list', '-n2000', ref, '--not', '--remotes'], { timeoutMs: 15_000 }),
      git(wd, ['remote'], { timeoutMs: 5000 }),
    ])
    if (!out.ok) throw new Error(errorText(out, t('git:main.logFailed')))
    const hasRemote = remotes.ok && remotes.stdout.trim() !== ''
    const open = new Set(unpushed.ok && hasRemote ? unpushed.stdout.split('\n').filter(Boolean) : [])
    return parseLog(out.stdout).map((c) => ({ ...c, pushed: !open.has(c.hash) }))
  }

  async commitFiles(groupId: string, wdPath: string, hashIn: string): Promise<GitChange[]> {
    const { path: wd } = await this.wd(groupId, wdPath)
    const hash = plainHash(hashIn)
    const parents = await git(wd, ['rev-list', '--parents', '-n1', hash], { timeoutMs: 5000 })
    const parent = parents.ok ? parents.stdout.trim().split(' ')[1] : undefined
    const r = parent
      ? await git(wd, ['diff', '--name-status', '-z', '-M', parent, hash], { timeoutMs: 15_000 })
      : await git(wd, ['diff-tree', '--root', '--no-commit-id', '-r', '--name-status', '-z', '-M', hash], {
          timeoutMs: 15_000,
        })
    if (!r.ok) throw new Error(errorText(r, t('git:main.commitFilesFailed')))
    return parseNameStatus(r.stdout)
  }

  /** Inhalt `rev:path` aus git; '' wenn es ihn nicht gibt. */
  private async blob(
    wd: string,
    spec: string,
  ): Promise<{ text: string; binary: boolean; tooLarge: boolean }> {
    const size = await git(wd, ['cat-file', '-s', spec], { timeoutMs: 5000 })
    if (!size.ok) return { text: '', binary: false, tooLarge: false }
    if (Number(size.stdout.trim()) > MAX_FILE) return { text: '', binary: false, tooLarge: true }
    const buf = await gitBuffer(wd, ['cat-file', 'blob', spec], MAX_FILE + 1024)
    if (!buf) return { text: '', binary: false, tooLarge: false }
    return isBinary(buf)
      ? { text: '', binary: true, tooLarge: false }
      : { text: buf.toString('utf8'), binary: false, tooLarge: false }
  }

  private async file(wd: string, rel: string): Promise<{ text: string; binary: boolean; tooLarge: boolean }> {
    const abs = resolveInside(wd, rel)
    try {
      const s = await stat(abs)
      if (!s.isFile()) return { text: '', binary: false, tooLarge: false }
      if (s.size > MAX_FILE) return { text: '', binary: false, tooLarge: true }
      const buf = await readFile(abs)
      return isBinary(buf)
        ? { text: '', binary: true, tooLarge: false }
        : { text: buf.toString('utf8'), binary: false, tooLarge: false }
    } catch {
      return { text: '', binary: false, tooLarge: false }
    }
  }

  async diff(groupId: string, spec: GitDiffSpec): Promise<GitDiff> {
    const { path: wd } = await this.wd(groupId, spec.wd)
    resolveInside(wd, spec.path)
    if (spec.origPath) resolveInside(wd, spec.origPath)
    const from = spec.origPath ?? spec.path
    const empty = { text: '', binary: false, tooLarge: false }
    let a = empty
    let b = empty
    let originalLabel = t('git:main.label.before')
    let modifiedLabel = t('git:main.label.after')
    if (spec.source === 'commit') {
      const hash = plainHash(spec.hash)
      if (spec.kind !== 'A') a = await this.blob(wd, `${hash}^:${from}`)
      if (spec.kind !== 'D') b = await this.blob(wd, `${hash}:${spec.path}`)
    } else if (spec.area === 'staged') {
      if (spec.kind !== 'A') a = await this.blob(wd, `HEAD:${from}`)
      if (spec.kind !== 'D') b = await this.blob(wd, `:${spec.path}`)
      originalLabel = 'HEAD'
      modifiedLabel = t('git:main.label.staged')
    } else if (spec.area === 'unstaged') {
      a = await this.blob(wd, `:${spec.path}`)
      if (spec.kind !== 'D') b = await this.file(wd, spec.path)
      originalLabel = t('git:main.label.stagedOrHead')
      modifiedLabel = t('git:main.label.workdir')
    } else if (spec.area === 'untracked') {
      b = await this.file(wd, spec.path)
      modifiedLabel = t('git:main.label.untracked')
    } else if (spec.area === 'conflict') {
      a = await this.blob(wd, `:2:${spec.path}`)
      b = await this.blob(wd, `:3:${spec.path}`)
      originalLabel = t('git:main.label.ours')
      modifiedLabel = t('git:main.label.theirs')
    }
    return {
      original: a.text,
      modified: b.text,
      originalLabel,
      modifiedLabel,
      binary: a.binary || b.binary,
      tooLarge: a.tooLarge || b.tooLarge,
    }
  }

  async mergePreview(groupId: string, wdPath: string, sourceIn: string): Promise<GitMergePreview> {
    const { path: wd } = await this.wd(groupId, wdPath)
    const source = plainRef(sourceIn)
    const exists = await git(wd, [
      'rev-parse',
      '--verify',
      '--quiet',
      '--end-of-options',
      `${source}^{commit}`,
    ])
    if (!exists.ok) throw new Error(t('git:main.branchNotFound', { branch: source }))
    const [upToDate, ff] = await Promise.all([
      git(wd, ['merge-base', '--is-ancestor', source, 'HEAD']),
      git(wd, ['merge-base', '--is-ancestor', 'HEAD', source]),
    ])
    if (upToDate.ok) return { commits: [], conflicts: [], fastForward: false, upToDate: true }
    const log = await git(wd, ['log', `--format=${LOG_FORMAT}`, '-n200', `HEAD..${source}`, '--'], {
      timeoutMs: 15_000,
    })
    const commits = log.ok ? parseLog(log.stdout) : []
    let conflicts: string[] = []
    if (!ff.ok) {
      const mt = await git(
        wd,
        ['merge-tree', '--write-tree', '--name-only', '--no-messages', 'HEAD', source],
        {
          timeoutMs: 30_000,
        },
      )
      if (mt.code === 1) conflicts = parseMergeTreeConflicts(mt.stdout)
    }
    return { commits, conflicts, fastForward: ff.ok, upToDate: false }
  }

  // ---------- Aktionen ----------

  /** Aktionen einer Gruppe laufen nacheinander (sonst stolpert git über index.lock). */
  action(groupId: string, a: GitAction): Promise<GitResult> {
    const prev = this.chains.get(groupId) ?? Promise.resolve()
    const next = prev
      .catch(() => undefined)
      .then(() => this.run(groupId, a))
      .catch((e: unknown) => fail(e instanceof Error ? e.message : String(e)))
    this.chains.set(groupId, next)
    return next
  }

  /** Arbeitet Claude gerade in `wd`? Dann vorher nachfragen. */
  private async busyOk(wd: string, what: 'pull' | 'switch' | 'remove' | 'merge'): Promise<boolean> {
    const names = this.deps.busyIn(wd)
    if (names.length === 0) return true
    return this.deps.confirm({
      message: t('git:main.busy.message', { folder: basename(wd) }),
      detail: t(`git:main.busy.${what}`, { names: names.join(', ') }),
      ok: t('git:main.busy.ok'),
    })
  }

  private async validBranchName(wd: string, name: unknown): Promise<string> {
    if (typeof name !== 'string' || !name.trim()) throw new Error(t('git:main.branchNameMissing'))
    const n = name.trim()
    const r = await git(wd, ['check-ref-format', '--branch', n])
    if (!r.ok || n.startsWith('-')) throw new Error(t('git:main.invalidBranchName', { name: n }))
    return n
  }

  private async validCommitish(wd: string, ref: unknown): Promise<string> {
    const r = plainRef(ref)
    const v = await git(wd, ['rev-parse', '--verify', '--quiet', '--end-of-options', `${r}^{commit}`])
    if (!v.ok) throw new Error(t('git:main.notFound', { ref: r }))
    return r
  }

  private async localBranchExists(wd: string, name: string): Promise<boolean> {
    return (await git(wd, ['show-ref', '--verify', '--quiet', `refs/heads/${name}`])).ok
  }

  private async remoteFor(wd: string, branch: string): Promise<string | null> {
    const cfg = await git(wd, ['config', '--get', `branch.${branch}.remote`])
    if (cfg.ok && cfg.stdout.trim()) return cfg.stdout.trim()
    const remotes = await git(wd, ['remote'])
    const list = remotes.ok ? remotes.stdout.split('\n').filter(Boolean) : []
    return list.includes('origin') ? 'origin' : (list[0] ?? null)
  }

  private async run(groupId: string, a: GitAction): Promise<GitResult> {
    switch (a.type) {
      case 'stage': {
        const { path: wd } = await this.wd(groupId, a.wd)
        const r = await git(wd, ['add', '-A', '--', ...this.paths(wd, a.paths)])
        return r.ok ? ok(t('git:main.staged')) : fail(errorText(r, t('git:main.stageFailed')))
      }
      case 'unstage': {
        const { path: wd } = await this.wd(groupId, a.wd)
        const paths = this.paths(wd, a.paths)
        const hasHead = (await git(wd, ['rev-parse', '--verify', '--quiet', 'HEAD'])).ok
        const r = hasHead
          ? await git(wd, ['restore', '--staged', '--', ...paths])
          : await git(wd, ['rm', '--cached', '-r', '-q', '--', ...paths])
        return r.ok ? ok(t('git:main.unstaged')) : fail(errorText(r, t('git:main.unstageFailed')))
      }
      case 'discard': {
        const { path: wd } = await this.wd(groupId, a.wd)
        const paths = this.paths(wd, a.paths)
        const st = await git(wd, ['status', '--porcelain=v2', '-z', '--untracked-files=all', '--', ...paths])
        if (!st.ok) return fail(errorText(st, t('git:main.statusFailed')))
        const changes = parseStatusV2(st.stdout).changes
        const untracked = paths.filter((p) => changes.some((c) => c.path === p && c.area === 'untracked'))
        const tracked = paths.filter((p) => !untracked.includes(p))
        const sure = await this.deps.confirm({
          message:
            paths.length === 1
              ? t('git:main.discardOne', { name: basename(paths[0]) })
              : t('git:main.discardMany', { n: paths.length }),
          detail:
            (untracked.length ? t('git:main.discardNewFiles', { files: untracked.join(', ') }) : '') +
            t('git:main.discardLost'),
          ok: t('git:main.discardOk'),
        })
        if (!sure) return cancelled()
        if (tracked.length) {
          const r = await git(wd, ['restore', '--worktree', '--', ...tracked])
          if (!r.ok) return fail(errorText(r, t('git:main.discardFailed')))
        }
        if (untracked.length) {
          const r = await git(wd, ['clean', '-f', '-q', '--', ...untracked])
          if (!r.ok) return fail(errorText(r, t('git:main.deleteFailed')))
        }
        return ok(t('git:main.discarded'))
      }
      case 'commit': {
        const { path: wd } = await this.wd(groupId, a.wd)
        const msg = typeof a.message === 'string' ? a.message.trim() : ''
        if (!msg) return fail(t('git:main.commitMessageMissing'))
        const r = await git(wd, ['commit', '-F', '-'], { input: `${msg}\n`, timeoutMs: HOOK_TIMEOUT })
        if (!r.ok) return fail(errorText(r, t('git:main.commitFailed')))
        const head = await git(wd, ['log', '-1', '--format=%h'])
        return ok(t('git:main.committed', { hash: head.stdout.trim() }))
      }
      case 'push': {
        const { path: wd } = await this.wd(groupId, a.wd)
        const st = parseStatusV2((await git(wd, ['status', '--porcelain=v2', '-z', '--branch'])).stdout)
        if (!st.branch) return fail(t('git:main.detached'))
        let r
        if (st.upstream) r = await git(wd, ['push'], { timeoutMs: NET_TIMEOUT })
        else {
          const remote = await this.remoteFor(wd, st.branch)
          if (!remote) return fail(t('git:main.noRemote'))
          r = await git(wd, ['push', '-u', remote, st.branch], { timeoutMs: NET_TIMEOUT })
        }
        return r.ok
          ? ok(t('git:main.pushed', { branch: st.branch }))
          : fail(errorText(r, t('git:main.pushFailed')))
      }
      case 'push-branch': {
        const repo = await this.repoOf(groupId)
        const branch = plainRef(a.branch)
        if (!(await this.localBranchExists(repo, branch)))
          return fail(t('git:main.branchMissing', { branch }))
        const remote = await this.remoteFor(repo, branch)
        if (!remote) return fail(t('git:main.noRemote'))
        const r = await git(repo, ['push', '-u', remote, branch], { timeoutMs: NET_TIMEOUT })
        return r.ok ? ok(t('git:main.pushed', { branch })) : fail(errorText(r, t('git:main.pushFailed')))
      }
      case 'pull': {
        const { path: wd } = await this.wd(groupId, a.wd)
        if (!(await this.busyOk(wd, 'pull'))) return cancelled()
        const r = await git(wd, ['pull', '--ff-only'], { timeoutMs: NET_TIMEOUT })
        return r.ok ? ok(t('git:main.pulled')) : fail(errorText(r, t('git:main.pullFailed')))
      }
      case 'fetch': {
        const { repo, list } = await this.workdirs(groupId)
        const dirs = [...(repo ? [repo] : []), ...list.filter((e) => e.kind === 'clone').map((e) => e.path)]
        const errors: string[] = []
        await Promise.all(
          dirs.map(async (d) => {
            const r = await git(d, ['fetch', '--all', '--prune'], { timeoutMs: NET_TIMEOUT })
            if (!r.ok) errors.push(`${basename(d)}: ${errorText(r, t('git:main.fetchFailed'))}`)
          }),
        )
        return errors.length ? fail(errors.join('\n')) : ok(t('git:main.fetched'))
      }
      case 'create-branch': {
        const { path: wd } = await this.wd(groupId, a.wd)
        const name = await this.validBranchName(wd, a.name)
        const from = await this.validCommitish(wd, a.from)
        if (a.checkout) {
          if (!(await this.busyOk(wd, 'switch'))) return cancelled()
          const r = await git(wd, ['switch', '-c', name, from])
          return r.ok
            ? ok(t('git:main.createdCheckedOut', { name }))
            : fail(errorText(r, t('git:main.createBranchFailed')))
        }
        const r = await git(wd, ['branch', name, from])
        return r.ok
          ? ok(t('git:main.created', { name }))
          : fail(errorText(r, t('git:main.createBranchFailed')))
      }
      case 'switch': {
        const { path: wd } = await this.wd(groupId, a.wd)
        const branch = plainRef(a.branch)
        if (!(await this.busyOk(wd, 'switch'))) return cancelled()
        if (await this.localBranchExists(wd, branch)) {
          const r = await git(wd, ['switch', branch])
          return r.ok
            ? ok(t('git:main.switched', { branch }))
            : fail(errorText(r, t('git:main.switchFailed')))
        }
        // Remote-Branch: lokalen Branch mit Tracking anlegen (oder vorhandenen nutzen).
        const remoteRef = await git(wd, ['show-ref', '--verify', '--quiet', `refs/remotes/${branch}`])
        if (!remoteRef.ok) return fail(t('git:main.branchNotFound', { branch }))
        const local = branch.split('/').slice(1).join('/')
        if (local && (await this.localBranchExists(wd, local))) {
          const r = await git(wd, ['switch', local])
          return r.ok
            ? ok(t('git:main.switched', { branch: local }))
            : fail(errorText(r, t('git:main.switchFailed')))
        }
        const r = await git(wd, ['switch', '--track', branch])
        return r.ok
          ? ok(t('git:main.createdTracking', { local, branch }))
          : fail(errorText(r, t('git:main.switchFailed')))
      }
      case 'delete-branch': {
        const repo = await this.repoOf(groupId)
        const branch = plainRef(a.branch)
        if (!(await this.localBranchExists(repo, branch)))
          return fail(t('git:main.branchMissing', { branch }))
        const r = await git(repo, ['branch', '-d', branch])
        if (r.ok) return ok(t('git:main.deleted', { branch }))
        if (!/not fully merged/.test(r.stderr)) return fail(errorText(r, t('git:main.deleteFailed')))
        const sure = await this.deps.confirm({
          message: t('git:main.notMerged', { branch }),
          detail: t('git:main.notMergedDetail'),
          ok: t('git:main.deleteOk'),
        })
        if (!sure) return cancelled()
        const f = await git(repo, ['branch', '-D', branch])
        return f.ok ? ok(t('git:main.deleted', { branch })) : fail(errorText(f, t('git:main.deleteFailed')))
      }
      case 'add-worktree': {
        const repo = await this.repoOf(groupId)
        const branch = a.newBranch ? await this.validBranchName(repo, a.branch) : plainRef(a.branch)
        const from = a.newBranch ? await this.validCommitish(repo, a.from) : null
        if (!a.newBranch && !(await this.localBranchExists(repo, branch)))
          return fail(t('git:main.branchMissing', { branch }))
        const name = worktreeDirName(basename(repo), branch)
        let target = join(dirname(repo), name)
        for (let i = 2; existsSync(target); i++) target = join(dirname(repo), `${name}-${i}`)
        const args = a.newBranch
          ? ['worktree', 'add', '-b', branch, target, from!]
          : ['worktree', 'add', target, branch]
        const r = await git(repo, args, { timeoutMs: HOOK_TIMEOUT })
        this.entries.delete(groupId)
        return r.ok
          ? ok(t('git:main.worktreeCreated', { path: target }))
          : fail(errorText(r, t('git:main.worktreeCreateFailed')))
      }
      case 'remove-worktree': {
        const e = await this.wd(groupId, a.wd)
        if (e.kind !== 'worktree') return fail(t('git:main.onlyLinkedWorktrees'))
        if (!(await this.busyOk(e.path, 'remove'))) return cancelled()
        const sure = await this.deps.confirm({
          message: t('git:main.removeWorktree', { name: e.name }),
          detail: t('git:main.removeWorktreeDetail', { path: e.path }),
          ok: t('git:main.removeOk'),
        })
        if (!sure) return cancelled()
        const repo = await this.repoOf(groupId)
        const r = await git(repo, ['worktree', 'remove', e.path])
        this.entries.delete(groupId)
        return r.ok
          ? ok(t('git:main.removed', { name: e.name }))
          : fail(errorText(r, t('git:main.removeFailed')))
      }
      case 'merge': {
        const { path: wd } = await this.wd(groupId, a.wd)
        const source = await this.validCommitish(wd, a.source)
        if (!(await this.busyOk(wd, 'merge'))) return cancelled()
        const r = await git(wd, ['merge', '--no-edit', a.ff ? '--ff-only' : '--no-ff', source], {
          timeoutMs: HOOK_TIMEOUT,
        })
        if (r.ok) return ok(t('git:main.merged', { source }))
        const conflicts = parseStatusV2(
          (await git(wd, ['status', '--porcelain=v2', '-z'])).stdout,
        ).changes.filter((c) => c.area === 'conflict')
        if (conflicts.length) return fail(t('git:main.mergeConflicts', { count: conflicts.length }))
        return fail(errorText(r, t('git:main.mergeFailed')))
      }
      case 'merge-abort': {
        const { path: wd } = await this.wd(groupId, a.wd)
        const sure = await this.deps.confirm({
          message: t('git:main.abortMerge'),
          detail: t('git:main.abortMergeDetail'),
          ok: t('git:main.abortMergeOk'),
        })
        if (!sure) return cancelled()
        const r = await git(wd, ['merge', '--abort'])
        return r.ok ? ok(t('git:main.mergeAborted')) : fail(errorText(r, t('git:main.abortFailed')))
      }
      case 'merge-continue': {
        const { path: wd } = await this.wd(groupId, a.wd)
        const r = await git(wd, ['commit', '--no-edit'], { timeoutMs: HOOK_TIMEOUT })
        return r.ok ? ok(t('git:main.mergeCompleted')) : fail(errorText(r, t('git:main.completeFailed')))
      }
      case 'resolve': {
        const { path: wd } = await this.wd(groupId, a.wd)
        const [path] = this.paths(wd, [a.path])
        if (a.side === 'ours' || a.side === 'theirs') {
          const r = await git(wd, ['checkout', `--${a.side}`, '--', path])
          if (!r.ok) return fail(errorText(r, t('git:main.resolveFailed')))
        }
        const r = await git(wd, ['add', '--', path])
        return r.ok
          ? ok(t('git:main.resolved', { name: basename(path) }))
          : fail(errorText(r, t('git:main.markFailed')))
      }
      case 'open-terminal': {
        const { path: wd } = await this.wd(groupId, a.wd)
        this.deps.openTerminal(groupId, wd)
        return ok(t('git:main.terminalOpened'))
      }
    }
    return fail(t('git:main.unknownAction'))
  }
}
