import { randomBytes } from 'node:crypto'
import { existsSync } from 'node:fs'
import { lstat, readFile, readlink } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import type {
  ImageFile,
  GitAction,
  GitBlocked,
  GitBranch,
  GitChanges,
  GitCommitDetail,
  GitDiff,
  GitDiffSpec,
  GitHunk,
  GitListExtras,
  GitLocalMode,
  GitLog,
  GitLogOptions,
  GitMergePreview,
  GitOp,
  GitOverview,
  GitRemoteBranch,
  GitTag,
  GitResult,
  GitWorkdir,
} from '@shared/types'
import { t } from '@shared/i18n'
import { isImagePath, isPdfPath } from '@shared/images'
import { MAX_IMAGE_BYTES, toImage } from '../files/image'
import { looksLikePdf, MAX_PDF_DIFF_BYTES } from '../files/pdf'
import { isBroadRoot, isInside, resolveInside } from '../files/guard'
import {
  LOG_FORMAT,
  REF_FORMAT,
  STASH_FORMAT,
  parseBlocked,
  parseLog,
  parseMergeTreeConflicts,
  parseNameStatus,
  parseRecent,
  parseRefs,
  parseStashes,
  parseStatusV2,
  parseWorktrees,
  splitPatch,
  stashMark,
  worktreeDirName,
} from './parse'
import { errorText, git, gitBuffer, type GitOut } from './run'
import { fetchRepo } from './autofetch'
import { dirKey, realDir } from './canon'

/** Build-Dateien, deren Ordner als Modul gilt. */
const MODULE_FILES = [
  'package.json',
  'pom.xml',
  'build.gradle',
  'build.gradle.kts',
  'Cargo.toml',
  'go.mod',
  'pyproject.toml',
  'composer.json',
]
const MAX_IGNORED = 1000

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
const LOG_MAX = 2000
const RECENT_MAX = 5
/** `rebase --continue` & Co. öffnen sonst einen Editor für die Nachricht. */
const NO_EDITOR = ['-c', 'core.editor=true']
const OP_CMD: Record<GitOp, string> = {
  merge: 'merge',
  rebase: 'rebase',
  'cherry-pick': 'cherry-pick',
  revert: 'revert',
}

/** Häufige Fehler von git in einem Satz, der sagt, was zu tun ist; sonst die Ausgabe von git. */
function explain(r: GitOut, fallback: string): string {
  const out = `${r.stderr}\n${r.stdout}`
  if (/non-fast-forward|\(fetch first\)/.test(out)) return t('git:main.pushRejected')
  if (/Not possible to fast-forward|Diverging branches/i.test(out)) return t('git:main.diverged')
  if (/You have unstaged changes|Please commit or stash them|index contains uncommitted changes/.test(out))
    return t('git:main.dirtyTree')
  if (
    /resolve your current index first|you have unmerged files|is not possible because you have unmerged/i.test(
      out,
    )
  )
    return t('git:main.conflictsFirst')
  if (/cannot switch branch while/.test(out)) return t('git:main.opFirst')
  return errorText(r, fallback)
}

const ok = (message: string): GitResult => ({ ok: true, message })
const fail = (message: string): GitResult => ({ ok: false, message })
const cancelled = (): GitResult => ({ ok: false, message: t('git:main.cancelled'), cancelled: true })

const real = (p: string): string => realDir(p)

/**
 * Eintrag zu einem Ordner, den Renderer, Tab oder git nennen. Die Pfade der Einträge sind schon aufgelöst (`real`);
 * der genannte Ordner darf anders geschrieben sein (Windows: Kurzname, `/`, Großschreibung – siehe `canon.ts`).
 */
function findDir<T extends { path: string }>(list: T[], dir: unknown): T | undefined {
  if (typeof dir !== 'string' || !dir) return undefined
  const exact = list.find((x) => x.path === dir)
  if (exact) return exact
  const key = dirKey(real(dir))
  return list.find((x) => dirKey(x.path) === key)
}

/** Eine Seite eines Diffs. */
interface Side {
  text: string
  binary: boolean
  tooLarge: boolean
  /** Bei binären Bildformaten (SVG bleibt Text). */
  image: ImageFile | null
  /** Bei PDF-Dateien die Bytes. */
  pdf: Uint8Array | null
}
const NO_SIDE: Side = { text: '', binary: false, tooLarge: false, image: null, pdf: null }

/** Größte Datei, die als Seite eines Diffs gelesen wird: Bilder und PDF dürfen größer sein als Text. */
const maxSide = (path: string): number =>
  isImagePath(path) ? MAX_IMAGE_BYTES : isPdfPath(path) ? MAX_PDF_DIFF_BYTES : MAX_FILE

function toSide(path: string, buf: Buffer): Side {
  if (isPdfPath(path) && looksLikePdf(buf)) return { ...NO_SIDE, binary: true, pdf: buf }
  if (isBinary(buf)) return { ...NO_SIDE, binary: true, image: toImage(path, buf) }
  return buf.length > MAX_FILE ? { ...NO_SIDE, tooLarge: true } : { ...NO_SIDE, text: buf.toString('utf8') }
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
  /** Sessions, zu denen der Nutzer je Arbeitsordner zuletzt „Trotzdem“ gesagt hat. */
  private busyAccepted = new Map<string, string[]>()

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
      if (!top || findDir(list, top)) continue
      list.push({ path: top, name: basename(top), kind: 'clone', locked: false, prunable: false })
    }
    const v = { at: Date.now(), repo, list }
    this.entries.set(groupId, v)
    return v
  }

  /** Prüft, dass `wd` ein Arbeitsordner der Gruppe ist. */
  private async wd(groupId: string, wd: unknown): Promise<WorkdirEntry> {
    if (typeof wd !== 'string') throw new Error(t('git:main.invalidFolder'))
    let e = findDir((await this.workdirs(groupId)).list, wd)
    e ??= findDir((await this.workdirs(groupId, true)).list, wd)
    if (!e) throw new Error(t('git:main.notAWorkdir', { path: wd }))
    return e
  }

  private async repoOf(groupId: string): Promise<string> {
    const { repo } = await this.workdirs(groupId)
    if (!repo) throw new Error(t('git:main.notARepo'))
    return repo
  }

  /**
   * Ein relativer Pfad, der im Arbeitsordner bleibt. Bewusst ohne Symlinks aufzulösen: git behandelt einen Link als
   * Datei und folgt ihm nicht – ein versionierter Link nach außen muss sich stagen und verwerfen lassen.
   */
  private rel(wd: string, p: unknown): string {
    const s = typeof p === 'string' ? p : ''
    const abs = resolve(wd, s)
    if (!s || s.includes('\0') || abs === wd || !isInside(wd, abs))
      throw new Error(t('editor:errors.outsideProject', { path: s }))
    return s
  }

  /** Relative Pfade prüfen (bleiben im Arbeitsordner). */
  private paths(wd: string, paths: unknown): string[] {
    if (!Array.isArray(paths) || paths.length === 0) throw new Error(t('git:main.noFiles'))
    return paths.map((p) => this.rel(wd, p))
  }

  /**
   * Repo, auf das sich Branch-Aktionen beziehen: das des Projektordners – oder ein Klon der Gruppe, wenn `sel`
   * einer ist (bzw. es kein Repo im Projektordner gibt).
   */
  private async ctx(groupId: string, sel: unknown): Promise<{ repo: string | null; main: boolean }> {
    const { repo, list } = await this.workdirs(groupId)
    const hit = findDir(list, sel)
    if (hit?.kind === 'clone') return { repo: hit.path, main: false }
    if (repo) return { repo, main: true }
    const first = list.find((e) => e.kind === 'clone')
    return { repo: first?.path ?? null, main: false }
  }

  private async ctxRepo(groupId: string, sel: unknown): Promise<string> {
    const { repo } = await this.ctx(groupId, sel)
    if (!repo) throw new Error(t('git:main.notARepo'))
    return repo
  }

  /** Angefangener Vorgang im Arbeitsordner (aus dem git-Verzeichnis dieses Worktrees). */
  private async opState(wd: string): Promise<{ op: GitOp | null; dir: string | null }> {
    const r = await git(wd, ['rev-parse', '--absolute-git-dir'], { timeoutMs: 5000 })
    const dir = r.ok ? r.stdout.trim() : null
    if (!dir) return { op: null, dir }
    const has = (f: string): boolean => existsSync(join(dir, f))
    const op: GitOp | null =
      has('rebase-merge') || has('rebase-apply')
        ? 'rebase'
        : has('MERGE_HEAD')
          ? 'merge'
          : has('CHERRY_PICK_HEAD')
            ? 'cherry-pick'
            : has('REVERT_HEAD')
              ? 'revert'
              : null
    return { op, dir }
  }

  // ---------- Lesen ----------

  async overview(groupId: string, wdSel?: unknown): Promise<GitOverview> {
    const { list } = await this.workdirs(groupId, true)
    const workdirs = await Promise.all(list.map((e) => this.workdirState(e)))
    const { repo, main } = await this.ctx(groupId, wdSel)
    if (!repo)
      return {
        repo: null,
        main: false,
        workdirs,
        branches: [],
        remoteBranches: [],
        remotes: [],
        tags: [],
        recent: [],
        left: [],
      }
    // HEAD und sein Reflog gehören dem einzelnen Arbeitsordner, nicht dem Repo.
    const sel = findDir(workdirs, wdSel)
    const here = sel && !sel.error ? sel : workdirs.find((w) => w.path === repo)
    const [refsOut, remotesOut, tagsOut, reflogOut, stashOut] = await Promise.all([
      git(repo, ['for-each-ref', `--format=${REF_FORMAT}`, 'refs/heads', 'refs/remotes'], {
        timeoutMs: 10_000,
      }),
      git(repo, ['remote'], { timeoutMs: 5000 }),
      git(
        repo,
        [
          'for-each-ref',
          '--sort=-creatordate',
          '--count=200',
          '--format=%(refname:short)%00%(objectname:short)%00%(creatordate:unix)%00%(contents:subject)',
          'refs/tags',
        ],
        { timeoutMs: 10_000 },
      ),
      git(here?.path ?? repo, ['log', '-g', '-n300', '--format=%gs', 'HEAD', '--'], { timeoutMs: 5000 }),
      git(repo, ['stash', 'list', `--format=${STASH_FORMAT}`], { timeoutMs: 5000 }),
    ])
    const tags: GitTag[] = (tagsOut.ok ? tagsOut.stdout.split('\n') : []).filter(Boolean).map((l) => {
      const [name, hash, date, ...subject] = l.split('\0')
      return { name, hash: hash ?? '', date: Number(date) * 1000 || 0, subject: subject.join('\0') }
    })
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
    const recent = (reflogOut.ok ? parseRecent(reflogOut.stdout) : [])
      .filter((n) => n !== here?.branch && branches.some((b) => b.name === n))
      .slice(0, RECENT_MAX)
    const left = (stashOut.ok ? parseStashes(stashOut.stdout) : []).filter((s) => s.auto === 'left')
    return { repo, main, workdirs, branches, remoteBranches, remotes, tags, recent, left }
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
      op: null,
      locked: e.locked,
      prunable: e.prunable,
      error: null,
    }
    if (!existsSync(e.path)) return { ...base, error: t('git:main.folderMissing') }
    const [st, { op }] = await Promise.all([
      git(e.path, ['status', '--porcelain=v2', '-z', '--branch', '--untracked-files=all'], {
        timeoutMs: 10_000,
      }),
      this.opState(e.path),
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
      merging: op === 'merge',
      op,
    }
  }

  async changes(groupId: string, wdPath: string): Promise<GitChanges> {
    const { path: wd } = await this.wd(groupId, wdPath)
    const [st, { op, dir }, stash, last] = await Promise.all([
      git(wd, ['status', '--porcelain=v2', '-z', '--branch', '--untracked-files=all'], { timeoutMs: 10_000 }),
      this.opState(wd),
      git(wd, ['stash', 'list', `--format=${STASH_FORMAT}`], { timeoutMs: 5000 }),
      git(wd, ['log', '-1', '--format=%B'], { timeoutMs: 5000 }),
    ])
    if (!st.ok) throw new Error(errorText(st, t('git:main.statusFailed')))
    const stashes = stash.ok ? parseStashes(stash.stdout) : []
    let opLabel: string | null = null
    if (op === 'rebase' && dir) {
      // Der Branch, der gerade umgesetzt wird (HEAD ist währenddessen losgelöst).
      for (const f of ['rebase-merge/head-name', 'rebase-apply/head-name']) {
        const name = await readFile(join(dir, f), 'utf8').catch(() => '')
        if (name.trim()) opLabel = name.trim().replace(/^refs\/heads\//, '')
      }
    } else if (op) {
      const head = op === 'merge' ? 'MERGE_HEAD' : op === 'cherry-pick' ? 'CHERRY_PICK_HEAD' : 'REVERT_HEAD'
      const hash = await git(wd, ['rev-parse', '-q', '--verify', head], { timeoutMs: 5000 })
      const name =
        op === 'merge'
          ? await git(wd, ['name-rev', '--name-only', '--refs=refs/heads/*', '--refs=refs/remotes/*', head])
          : null
      const n = name?.ok ? name.stdout.trim().replace(/^remotes\//, '') : ''
      opLabel = n && n !== 'undefined' ? n : hash.stdout.trim().slice(0, 8) || null
    }
    return {
      changes: parseStatusV2(st.stdout).changes,
      merging: op === 'merge',
      mergeSource: op === 'merge' ? opLabel : null,
      op,
      opLabel,
      stashes,
      lastMessage: last.ok && last.stdout.trim() ? last.stdout.trim() : null,
    }
  }

  /** Module und ignorierte Dateien für die Änderungsliste. */
  async listExtras(
    groupId: string,
    wdPath: string,
    want: { modules: boolean; ignored: boolean },
  ): Promise<GitListExtras> {
    const { path: wd } = await this.wd(groupId, wdPath)
    const list = async (on: boolean, args: string[]): Promise<string[]> => {
      if (!on) return []
      const r = await git(wd, ['ls-files', '-z', '--others', '--exclude-standard', ...args], {
        timeoutMs: 10_000,
      })
      return r.ok ? r.stdout.split('\0').filter(Boolean) : []
    }
    const [builds, ignored] = await Promise.all([
      list(want.modules, ['--cached', '--', ...MODULE_FILES.map((f) => `:(glob)**/${f}`)]),
      // Das Home (z. B. Dotfiles-Repo) nie durchlaufen: dort fragte macOS je Ordner um Zugriff.
      list(want.ignored && !isBroadRoot(wd), ['--ignored', '--directory']),
    ])
    const dirs = builds.map((f) => (f.includes('/') ? f.slice(0, f.lastIndexOf('/')) : ''))
    return { modules: [...new Set(dirs)], ignored: ignored.slice(0, MAX_IGNORED) }
  }

  /** Diff einer Datei als Patch: Index gegen HEAD (`staged`) oder Arbeitsordner gegen Index. */
  private async patch(wd: string, path: string, staged: boolean): Promise<ReturnType<typeof splitPatch>> {
    const r = await git(
      wd,
      ['diff', '--no-color', '--no-ext-diff', '--no-renames', ...(staged ? ['--cached'] : []), '--', path],
      { timeoutMs: 10_000, maxBytes: MAX_FILE * 2 },
    )
    return r.ok ? splitPatch(r.stdout) : { head: '', hunks: [] }
  }

  async hunks(groupId: string, wdPath: string, pathIn: string, staged: boolean): Promise<GitHunk[]> {
    const { path: wd } = await this.wd(groupId, wdPath)
    const { hunks } = await this.patch(wd, this.rel(wd, pathIn), staged === true)
    return hunks.map(({ header, from, to, added, removed }) => ({ header, from, to, added, removed }))
  }

  /** Nummer eines Stash-Eintrags (`stash@{n}`) zu seinem Commit – die Nummern verschieben sich. */
  private async stashRef(wd: string, hash: unknown): Promise<string | null> {
    const h = plainHash(hash)
    const list = await git(wd, ['stash', 'list', '--format=%H'], { timeoutMs: 5000 })
    const i = list.ok ? list.stdout.split('\n').indexOf(h) : -1
    return i < 0 ? null : `stash@{${i}}`
  }

  private async validTagName(wd: string, name: unknown): Promise<string> {
    const n = typeof name === 'string' ? name.trim() : ''
    const r = n ? await git(wd, ['check-ref-format', `refs/tags/${n}`]) : null
    if (!r?.ok || n.startsWith('-')) throw new Error(t('git:main.invalidTagName', { name: n }))
    return n
  }

  /** Refs, deren Linien der Verlauf zeigt (hinter `--end-of-options`), und Schalter davor. */
  private async logRefs(wd: string, o: GitLogOptions): Promise<{ flags: string[]; refs: string[] } | null> {
    if (o.ref) {
      const ref = plainRef(o.ref)
      const up = await git(wd, [
        'rev-parse',
        '--verify',
        '--quiet',
        '--symbolic-full-name',
        `${ref}@{upstream}`,
      ])
      return { flags: [], refs: [ref, ...(up.ok && up.stdout.trim() ? [up.stdout.trim()] : [])] }
    }
    const [head, ups] = await Promise.all([
      git(wd, ['rev-parse', '--verify', '--quiet', 'HEAD']),
      git(wd, ['for-each-ref', '--format=%(upstream)', 'refs/heads'], { timeoutMs: 5000 }),
    ])
    const upstreams = ups.ok ? [...new Set(ups.stdout.split('\n').filter(Boolean))] : []
    const known: string[] = []
    for (const u of upstreams) if ((await git(wd, ['show-ref', '--verify', '--quiet', u])).ok) known.push(u)
    const flags = ['--branches', ...(o.remotes ? ['--remotes'] : [])]
    const refs = [...(head.ok ? ['HEAD'] : []), ...(o.remotes ? [] : known)]
    if (!head.ok && !(await git(wd, ['for-each-ref', '--count=1', 'refs/heads'])).stdout.trim()) return null
    return { flags, refs }
  }

  /** Verlauf als Liste in Datumsfolge (mit Eltern – daraus zeichnet der Renderer den Graphen). */
  async log(groupId: string, wdPath: string, o: GitLogOptions): Promise<GitLog> {
    const { path: wd } = await this.wd(groupId, wdPath)
    const limit = Math.min(LOG_MAX, Math.max(1, Math.floor(Number(o?.limit) || 200)))
    const sel = await this.logRefs(wd, { ref: o?.ref ?? null, remotes: o?.remotes === true, limit })
    if (!sel) return { commits: [], more: false }
    const query = typeof o?.query === 'string' ? o.query.trim().slice(0, 200) : ''
    if (query) return this.search(wd, sel, query, limit)
    const [out, unpushed, remotes] = await Promise.all([
      git(
        wd,
        [
          'log',
          `--format=${LOG_FORMAT}`,
          '--date-order',
          `-n${limit + 1}`,
          ...sel.flags,
          '--end-of-options',
          ...sel.refs,
          '--',
        ],
        { timeoutMs: 15_000 },
      ),
      // Refs beginnen nie mit '-' (plainRef bzw. volle Namen); --end-of-options ginge hier nicht, danach wäre --not ein Ref-Name.
      git(wd, ['rev-list', '-n2000', ...sel.refs, '--branches', '--not', '--remotes'], { timeoutMs: 15_000 }),
      git(wd, ['remote'], { timeoutMs: 5000 }),
    ])
    if (!out.ok) throw new Error(errorText(out, t('git:main.logFailed')))
    const hasRemote = remotes.ok && remotes.stdout.trim() !== ''
    const open = new Set(unpushed.ok && hasRemote ? unpushed.stdout.split('\n').filter(Boolean) : [])
    const all = parseLog(out.stdout).map((c) => ({ ...c, pushed: !open.has(c.hash) }))
    return { commits: all.slice(0, limit), more: all.length > limit }
  }

  /** Suche in Nachricht und Autor (ohne Groß/Klein), dazu ein Treffer auf den Hash. Liste nach Datum, ohne Linien. */
  private async search(
    wd: string,
    sel: { flags: string[]; refs: string[] },
    query: string,
    limit: number,
  ): Promise<GitLog> {
    const base = ['log', `--format=${LOG_FORMAT}`, `-n${limit}`, '-i', '--fixed-strings']
    const tail = [...sel.flags, '--end-of-options', ...sel.refs, '--']
    const [byMessage, byAuthor, byHash, unpushed] = await Promise.all([
      git(wd, [...base, `--grep=${query}`, ...tail], { timeoutMs: 15_000 }),
      git(wd, [...base, `--author=${query}`, ...tail], { timeoutMs: 15_000 }),
      /^[0-9a-f]{4,64}$/i.test(query)
        ? git(wd, [
            'log',
            `--format=${LOG_FORMAT}`,
            '-n1',
            '--end-of-options',
            `${query.toLowerCase()}^{commit}`,
            '--',
          ])
        : null,
      git(wd, ['rev-list', '-n2000', ...sel.refs, '--branches', '--not', '--remotes'], { timeoutMs: 15_000 }),
    ])
    const open = new Set(unpushed.ok ? unpushed.stdout.split('\n').filter(Boolean) : [])
    const seen = new Map<string, GitLog['commits'][number]>()
    for (const r of [byHash, byMessage, byAuthor])
      if (r?.ok) for (const c of parseLog(r.stdout)) seen.set(c.hash, { ...c, pushed: !open.has(c.hash) })
    const commits = [...seen.values()].sort((a, b) => b.date - a.date).slice(0, limit)
    return { commits, more: false }
  }

  async commitDetail(groupId: string, wdPath: string, hashIn: string): Promise<GitCommitDetail> {
    const { path: wd } = await this.wd(groupId, wdPath)
    const hash = plainHash(hashIn)
    const [meta, parents] = await Promise.all([
      git(wd, ['show', '-s', '--format=%an%x1f%ae%x1f%at%x1f%B', hash], { timeoutMs: 5000 }),
      git(wd, ['rev-list', '--parents', '-n1', hash], { timeoutMs: 5000 }),
    ])
    if (!meta.ok) throw new Error(errorText(meta, t('git:main.commitFilesFailed')))
    const [author, email, at, ...body] = meta.stdout.split('\x1f')
    const parent = parents.ok ? parents.stdout.trim().split(' ')[1] : undefined
    const r = parent
      ? await git(wd, ['diff', '--name-status', '-z', '-M', parent, hash], { timeoutMs: 15_000 })
      : await git(wd, ['diff-tree', '--root', '--no-commit-id', '-r', '--name-status', '-z', '-M', hash], {
          timeoutMs: 15_000,
        })
    if (!r.ok) throw new Error(errorText(r, t('git:main.commitFilesFailed')))
    return {
      message: body.join('\x1f').trim(),
      author: author ?? '',
      email: email ?? '',
      date: Number(at) * 1000 || 0,
      files: parseNameStatus(r.stdout),
    }
  }

  /** Inhalt `rev:path` aus git; '' wenn es ihn nicht gibt. */
  private async blob(wd: string, spec: string): Promise<Side> {
    const size = await git(wd, ['cat-file', '-s', spec], { timeoutMs: 5000 })
    if (!size.ok) return NO_SIDE
    const max = maxSide(spec)
    if (Number(size.stdout.trim()) > max) return { ...NO_SIDE, tooLarge: true }
    const buf = await gitBuffer(wd, ['cat-file', 'blob', spec], max + 1024)
    return buf ? toSide(spec, buf) : NO_SIDE
  }

  /** Inhalt im Arbeitsordner. Ein Symlink zählt wie bei git als sein Ziel-Pfad, nicht als die Datei dahinter. */
  private async file(wd: string, rel: string): Promise<Side> {
    try {
      const dir = dirname(rel)
      const abs = join(dir === '.' ? wd : resolveInside(wd, dir), basename(rel))
      const s = await lstat(abs)
      if (s.isSymbolicLink()) return { ...NO_SIDE, text: await readlink(abs) }
      if (!s.isFile()) return NO_SIDE
      if (s.size > maxSide(rel)) return { ...NO_SIDE, tooLarge: true }
      return toSide(rel, await readFile(abs))
    } catch {
      return NO_SIDE
    }
  }

  async diff(groupId: string, spec: GitDiffSpec): Promise<GitDiff> {
    const { path: wd } = await this.wd(groupId, spec.wd)
    this.rel(wd, spec.path)
    if (spec.origPath) this.rel(wd, spec.origPath)
    const from = spec.origPath ?? spec.path
    let a = NO_SIDE
    let b = NO_SIDE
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
      images: a.image || b.image ? { original: a.image, modified: b.image } : null,
      pdfs: a.pdf || b.pdf ? { original: a.pdf, modified: b.pdf } : null,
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
    // Abrufen fasst weder Index noch Arbeitsordner an – es soll bei langsamem Netz nichts anderes aufhalten.
    if (a?.type === 'fetch')
      return this.run(groupId, a).catch((e: unknown) => fail(e instanceof Error ? e.message : String(e)))
    const prev = this.chains.get(groupId) ?? Promise.resolve()
    const next = prev
      .catch(() => undefined)
      .then(() => this.run(groupId, a))
      .catch((e: unknown) => fail(e instanceof Error ? e.message : String(e)))
    this.chains.set(groupId, next)
    return next
  }

  /**
   * Arbeitet Claude gerade in `wd`? Dann vorher nachfragen. `again`: zweiter Anlauf derselben Aktion (nach der Frage
   * zu den offenen Änderungen) – nur noch fragen, wenn inzwischen eine weitere Session arbeitet.
   */
  private async busyOk(
    wd: string,
    what: 'pull' | 'switch' | 'remove' | 'merge',
    again = false,
  ): Promise<boolean> {
    const names = this.deps.busyIn(wd)
    const accepted = again ? (this.busyAccepted.get(wd) ?? []) : []
    if (names.every((n) => accepted.includes(n))) return true
    const sure = await this.deps.confirm({
      message: t('git:main.busy.message', { folder: basename(wd) }),
      detail: t(`git:main.busy.${what}`, { names: names.join(', ') }),
      ok: t('git:main.busy.ok'),
    })
    if (sure) this.busyAccepted.set(wd, names)
    return sure
  }

  /** Scheitert eine Aktion nur an offenen Änderungen? Dann deren Dateien, sonst null. */
  private async blockedBy(wd: string, r: GitOut): Promise<GitBlocked | null> {
    const b = parseBlocked(`${r.stderr}\n${r.stdout}`)
    // Mitten in einem angefangenen Vorgang hilft Stashen nicht.
    if (!b || (await this.opState(wd)).op) return null
    if (!b.vague) return { files: b.files, untracked: b.untracked }
    const st = await git(wd, ['status', '--porcelain=v2', '-z', '--untracked-files=no'])
    const open = st.ok ? parseStatusV2(st.stdout).changes : []
    if (open.some((c) => c.area === 'conflict')) return null
    return { files: [...new Set([...b.files, ...open.map((c) => c.path)])], untracked: b.untracked }
  }

  private async failed(wd: string, r: GitOut, fallback: string): Promise<GitResult> {
    const blocked = await this.blockedBy(wd, r)
    return blocked ? { ...fail(t('git:main.blocked')), blocked } : fail(explain(r, fallback))
  }

  /**
   * Offene Änderungen beiseitelegen. Liefert den Commit des Eintrags (null: es gab nichts zu stashen). Gesucht wird
   * er über die eigene Marke: den Stash teilen sich alle Worktrees, `stash@{0}` kann schon ein fremder sein.
   */
  private async stashAway(wd: string, kind: 'left' | 'smart'): Promise<string | null> {
    const mark = stashMark(kind, randomBytes(6).toString('hex'))
    const r = await git(wd, [
      'stash',
      'push',
      ...(kind === 'left' ? ['--include-untracked'] : []),
      '-m',
      mark,
    ])
    const list = await git(wd, ['stash', 'list', `--format=${STASH_FORMAT}`], { timeoutMs: 5000 })
    const hit = list.ok ? parseStashes(list.stdout).find((s) => s.message.endsWith(`: ${mark}`)) : undefined
    if (!r.ok) {
      // Ein Eintrag trotz Fehler hieße: gesichert, aber der Arbeitsordner ist nicht sauber. Nicht weitermachen.
      throw new Error(errorText(r, t('git:main.stashFailed')))
    }
    return hit?.hash ?? null
  }

  /** Stash zurückholen, Gestagtes möglichst wieder gestaged. Der Eintrag fällt nur weg, wenn alles geklappt hat. */
  private async stashBack(wd: string, hash: string, drop: boolean): Promise<GitResult> {
    let r = await git(wd, ['stash', 'apply', '--index', hash])
    // Passt der Index nicht auf den neuen Stand, bricht git ab, bevor es etwas anfasst.
    if (!r.ok && /without --index/.test(r.stderr)) r = await git(wd, ['stash', 'apply', hash])
    if (r.ok) {
      const ref = drop ? await this.stashRef(wd, hash) : null
      if (ref) await git(wd, ['stash', 'drop', ref])
      return ok(t('git:main.stashApplied'))
    }
    const n = await this.conflictCount(wd)
    return n
      ? { ...fail(t('git:main.stashConflicts', { count: n })), conflicts: true }
      : fail(t('git:main.stashApplyFailed', { text: errorText(r, '') }))
  }

  /** `git switch` mit dem gewählten Umgang für offene Änderungen; ohne Wahl meldet es nur, was im Weg steht. */
  private async switchWith(
    wd: string,
    args: string[],
    local: GitLocalMode | undefined,
    done: string,
    fallback: string,
  ): Promise<GitResult> {
    const go = (): Promise<GitOut> => git(wd, ['switch', ...args], { timeoutMs: HOOK_TIMEOUT })
    if (local === 'smart' || local === 'leave') {
      const hash = await this.stashAway(wd, local === 'leave' ? 'left' : 'smart')
      const r = await go()
      if (!r.ok) {
        const why = await this.failed(wd, r, fallback)
        const back = hash ? await this.stashBack(wd, hash, true) : null
        return back && !back.ok
          ? { ...fail(`${why.message}\n${back.message}`), conflicts: back.conflicts }
          : why
      }
      if (!hash || local === 'leave') return ok(hash ? `${done}. ${t('git:main.leftBehind')}` : done)
      const back = await this.stashBack(wd, hash, true)
      return back.ok
        ? ok(`${done}. ${t('git:main.carriedOver')}`)
        : { ...back, message: `${done}. ${back.message}` }
    }
    let r = await go()
    if (!r.ok && local === 'discard') {
      const b = await this.blockedBy(wd, r)
      if (b) {
        const all = [...b.files, ...b.untracked]
        const sure = await this.deps.confirm({
          message:
            all.length === 1
              ? t('git:main.discardOne', { name: basename(all[0]) })
              : t('git:main.discardMany', { n: all.length }),
          detail: `${all.slice(0, 15).join('\n')}${all.length > 15 ? '\n…' : ''}\n\n${t('git:main.discardSwitchLost')}`,
          ok: t('git:main.discardOk'),
        })
        if (!sure) return cancelled()
        // Wörtliche Pfade: `[slug].astro` ist für git sonst ein Muster und träfe weitere Dateien.
        if (b.files.length) {
          const args = ['restore', '--source=HEAD', '--staged', '--worktree', '--', ...b.files]
          const d = await git(wd, ['--literal-pathspecs', ...args])
          if (!d.ok) return fail(errorText(d, t('git:main.discardFailed')))
        }
        if (b.untracked.length) {
          const d = await git(wd, ['--literal-pathspecs', 'clean', '-f', '-q', '--', ...b.untracked])
          if (!d.ok) return fail(errorText(d, t('git:main.deleteFailed')))
        }
        r = await go()
      }
    }
    return r.ok ? ok(done) : this.failed(wd, r, fallback)
  }

  /**
   * Ergebnis von Pull, Merge und Rebase. Mit `--autostash` holt git die offenen Änderungen selbst zurück (auch erst
   * nach Fortsetzen oder Abbrechen) und meldet Konflikte dabei nicht über den Exit-Code – deshalb immer nachsehen.
   */
  private async integrated(
    wd: string,
    r: GitOut,
    done: string,
    fallback: string,
    autostash = false,
  ): Promise<GitResult> {
    const n = await this.conflictCount(wd)
    if (r.ok)
      return n
        ? { ...fail(`${done}. ${t('git:main.stashConflicts', { count: n })}`), conflicts: true }
        : ok(done)
    if (!n) return this.failed(wd, r, fallback)
    const later = autostash ? ` ${t('git:main.autostashLater')}` : ''
    return { ...fail(t('git:main.mergeConflicts', { count: n }) + later), conflicts: true }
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

  private async conflictCount(wd: string): Promise<number> {
    const st = await git(wd, ['status', '--porcelain=v2', '-z'])
    return st.ok ? parseStatusV2(st.stdout).changes.filter((c) => c.area === 'conflict').length : 0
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
        // Eine gestagte Umbenennung besteht aus zwei Einträgen: ohne den alten Pfad bliebe „gelöscht“ gestaged.
        const st = await git(wd, ['status', '--porcelain=v2', '-z'])
        for (const c of st.ok ? parseStatusV2(st.stdout).changes : [])
          if (c.area === 'staged' && c.origPath && paths.includes(c.path) && !paths.includes(c.origPath))
            paths.push(c.origPath)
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
        if (a.amend === true) {
          // Liegt der Commit schon auf einem Remote, passt der Branch danach nicht mehr dazu.
          const local = await git(wd, ['rev-list', '-n1', 'HEAD', '--not', '--remotes'])
          const remotes = await git(wd, ['remote'])
          if (local.ok && !local.stdout.trim() && remotes.stdout.trim()) {
            const sure = await this.deps.confirm({
              message: t('git:main.amendPushed'),
              detail: t('git:main.amendPushedDetail'),
              ok: t('git:main.amendPushedOk'),
            })
            if (!sure) return cancelled()
          }
        }
        const r = await git(wd, ['commit', ...(a.amend === true ? ['--amend'] : []), '-F', '-'], {
          input: `${msg}\n`,
          timeoutMs: HOOK_TIMEOUT,
        })
        if (!r.ok) return fail(errorText(r, t('git:main.commitFailed')))
        const head = await git(wd, ['log', '-1', '--format=%h'])
        return ok(
          t(a.amend === true ? 'git:main.amended' : 'git:main.committed', { hash: head.stdout.trim() }),
        )
      }
      case 'hunk': {
        const { path: wd } = await this.wd(groupId, a.wd)
        const path = this.rel(wd, a.path)
        const staged = a.mode === 'unstage'
        const { head, hunks } = await this.patch(wd, path, staged)
        const hunk = hunks.find((h) => h.header === a.header)
        if (!head || !hunk) return fail(t('git:main.hunkGone'))
        if (a.mode === 'discard') {
          const sure = await this.deps.confirm({
            message: t('git:main.discardHunk', { name: basename(path), from: hunk.from, to: hunk.to }),
            detail: t('git:main.discardLost'),
            ok: t('git:main.discardOk'),
          })
          if (!sure) return cancelled()
        }
        // stage: Block in den Index; unstage: Block aus dem Index zurück; discard: Block im Arbeitsordner zurück.
        const flags = a.mode === 'stage' ? ['--cached'] : a.mode === 'unstage' ? ['--cached', '-R'] : ['-R']
        const r = await git(wd, ['apply', '--whitespace=nowarn', ...flags, '-'], { input: head + hunk.text })
        if (!r.ok) return fail(errorText(r, t('git:main.hunkFailed')))
        return ok(
          t(
            a.mode === 'stage'
              ? 'git:main.staged'
              : a.mode === 'unstage'
                ? 'git:main.unstaged'
                : 'git:main.discarded',
          ),
        )
      }
      case 'stash': {
        const { path: wd } = await this.wd(groupId, a.wd)
        const msg = typeof a.message === 'string' ? a.message.trim() : ''
        const r = await git(wd, ['stash', 'push', '--include-untracked', ...(msg ? ['-m', msg] : [])])
        if (!r.ok) return fail(errorText(r, t('git:main.stashFailed')))
        return /No local changes/i.test(r.stdout + r.stderr)
          ? fail(t('git:main.stashNothing'))
          : ok(t('git:main.stashed'))
      }
      case 'stash-apply': {
        const { path: wd } = await this.wd(groupId, a.wd)
        if (!(await this.stashRef(wd, a.hash))) return fail(t('git:main.stashGone'))
        if (!(await this.busyOk(wd, 'pull'))) return cancelled()
        return this.stashBack(wd, a.hash, a.drop === true)
      }
      case 'stash-drop': {
        const { path: wd } = await this.wd(groupId, a.wd)
        const ref = await this.stashRef(wd, a.hash)
        if (!ref) return fail(t('git:main.stashGone'))
        const sure = await this.deps.confirm({
          message: t('git:main.stashDrop'),
          detail: t('git:main.stashDropDetail'),
          ok: t('git:main.discardOk'),
        })
        if (!sure) return cancelled()
        const r = await git(wd, ['stash', 'drop', ref])
        return r.ok ? ok(t('git:main.stashDropped')) : fail(errorText(r, t('git:main.deleteFailed')))
      }
      case 'create-tag': {
        const { path: wd } = await this.wd(groupId, a.wd)
        const name = await this.validTagName(wd, a.name)
        const target = await this.validCommitish(wd, a.target)
        const msg = typeof a.message === 'string' ? a.message.trim() : ''
        const r = msg
          ? await git(wd, ['tag', '-a', '-F', '-', name, target], { input: `${msg}\n` })
          : await git(wd, ['tag', name, target])
        return r.ok ? ok(t('git:main.tagCreated', { name })) : fail(errorText(r, t('git:main.tagFailed')))
      }
      case 'delete-tag': {
        const repo = await this.ctxRepo(groupId, a.repo)
        const name = await this.validTagName(repo, a.name)
        const sure = await this.deps.confirm({
          message: t('git:main.deleteTag', { name }),
          detail: t('git:main.deleteTagDetail'),
          ok: t('git:main.deleteOk'),
        })
        if (!sure) return cancelled()
        const r = await git(repo, ['tag', '-d', name])
        return r.ok ? ok(t('git:main.tagDeleted', { name })) : fail(errorText(r, t('git:main.deleteFailed')))
      }
      case 'push-tag': {
        const repo = await this.ctxRepo(groupId, a.repo)
        const name = await this.validTagName(repo, a.name)
        const remotes = await git(repo, ['remote'])
        const list = remotes.ok ? remotes.stdout.split('\n').filter(Boolean) : []
        const remote = list.includes('origin') ? 'origin' : list[0]
        if (!remote) return fail(t('git:main.noRemote'))
        const r = await git(repo, ['push', remote, `refs/tags/${name}`], { timeoutMs: NET_TIMEOUT })
        return r.ok
          ? ok(t('git:main.tagPushed', { name, remote }))
          : fail(explain(r, t('git:main.pushFailed')))
      }
      case 'push': {
        const { path: wd } = await this.wd(groupId, a.wd)
        const st = parseStatusV2((await git(wd, ['status', '--porcelain=v2', '-z', '--branch'])).stdout)
        if (!st.branch) return fail(t('git:main.detached'))
        // Folgt der Branch einem anders benannten (z. B. von origin/main abgezweigt), lehnt `git push` ab –
        // dann wie bei einem neuen Branch unter dem eigenen Namen veröffentlichen.
        const merge = await git(wd, ['config', '--get', `branch.${st.branch}.merge`])
        const sameName = merge.ok && merge.stdout.trim() === `refs/heads/${st.branch}`
        let r
        if (st.upstream && sameName) r = await git(wd, ['push'], { timeoutMs: NET_TIMEOUT })
        else {
          const remote = await this.remoteFor(wd, st.branch)
          if (!remote || remote === '.') return fail(t('git:main.noRemote'))
          r = await git(wd, ['push', '-u', remote, st.branch], { timeoutMs: NET_TIMEOUT })
        }
        return r.ok
          ? ok(t('git:main.pushed', { branch: st.branch }))
          : fail(explain(r, t('git:main.pushFailed')))
      }
      case 'push-branch': {
        const repo = await this.ctxRepo(groupId, a.repo)
        const branch = plainRef(a.branch)
        if (!(await this.localBranchExists(repo, branch)))
          return fail(t('git:main.branchMissing', { branch }))
        const remote = await this.remoteFor(repo, branch)
        if (!remote || remote === '.') return fail(t('git:main.noRemote'))
        const r = await git(repo, ['push', '-u', remote, branch], { timeoutMs: NET_TIMEOUT })
        return r.ok ? ok(t('git:main.pushed', { branch })) : fail(explain(r, t('git:main.pushFailed')))
      }
      case 'update-branch': {
        // Einen Branch, der nirgends ausgecheckt ist, auf den Stand seines Upstreams bringen (nur Fast-forward).
        const repo = await this.ctxRepo(groupId, a.repo)
        const branch = plainRef(a.branch)
        const info = await git(repo, [
          'for-each-ref',
          '--format=%(worktreepath)%00%(upstream:remotename)%00%(upstream:remoteref)',
          `refs/heads/${branch}`,
        ])
        const [worktree, remote, remoteRef] = info.stdout.trim().split('\0')
        if (!info.ok || !info.stdout.trim()) return fail(t('git:main.branchMissing', { branch }))
        if (worktree) return fail(t('git:main.updateCheckedOut', { branch }))
        if (!remote || !remoteRef || remote === '.') return fail(t('git:main.noUpstream', { branch }))
        const r = await git(repo, ['fetch', remote, `${remoteRef}:refs/heads/${branch}`], {
          timeoutMs: NET_TIMEOUT,
        })
        return r.ok ? ok(t('git:main.branchUpdated', { branch })) : fail(explain(r, t('git:main.pullFailed')))
      }
      case 'pull': {
        const { path: wd } = await this.wd(groupId, a.wd)
        const auto = a.autostash === true
        if (!(await this.busyOk(wd, 'pull', auto))) return cancelled()
        const r = await git(wd, ['pull', '--ff-only', ...(auto ? ['--autostash'] : [])], {
          timeoutMs: NET_TIMEOUT,
        })
        return this.integrated(wd, r, t('git:main.pulled'), t('git:main.pullFailed'))
      }
      case 'pull-rebase': {
        const { path: wd } = await this.wd(groupId, a.wd)
        const auto = a.autostash === true
        if (!(await this.busyOk(wd, 'pull', auto))) return cancelled()
        const r = await git(wd, [...NO_EDITOR, 'pull', '--rebase', ...(auto ? ['--autostash'] : [])], {
          timeoutMs: NET_TIMEOUT,
        })
        return this.integrated(wd, r, t('git:main.rebased'), t('git:main.pullFailed'), auto)
      }
      case 'fetch': {
        const { repo, list } = await this.workdirs(groupId)
        const dirs = [...(repo ? [repo] : []), ...list.filter((e) => e.kind === 'clone').map((e) => e.path)]
        const errors: string[] = []
        await Promise.all(
          dirs.map(async (d) => {
            const r = await fetchRepo(d, false, NET_TIMEOUT)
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
          if (!(await this.busyOk(wd, 'switch', !!a.local))) return cancelled()
          // Ohne Tracking: sonst folgt ein Branch von origin/main eben origin/main, und Push scheitert.
          return this.switchWith(
            wd,
            ['--no-track', '-c', name, from],
            a.local,
            t('git:main.createdCheckedOut', { name }),
            t('git:main.createBranchFailed'),
          )
        }
        const r = await git(wd, ['branch', '--no-track', name, from])
        return r.ok
          ? ok(t('git:main.created', { name }))
          : fail(errorText(r, t('git:main.createBranchFailed')))
      }
      case 'switch': {
        const { path: wd } = await this.wd(groupId, a.wd)
        const branch = plainRef(a.branch)
        if (!(await this.busyOk(wd, 'switch', !!a.local))) return cancelled()
        const go = (args: string[], done: string): Promise<GitResult> =>
          this.switchWith(wd, args, a.local, done, t('git:main.switchFailed'))
        if (await this.localBranchExists(wd, branch)) return go([branch], t('git:main.switched', { branch }))
        // Remote-Branch: lokalen Branch mit Tracking anlegen (oder vorhandenen nutzen).
        const remoteRef = await git(wd, ['show-ref', '--verify', '--quiet', `refs/remotes/${branch}`])
        if (!remoteRef.ok) return fail(t('git:main.branchNotFound', { branch }))
        const local = branch.split('/').slice(1).join('/')
        if (local && (await this.localBranchExists(wd, local)))
          return go([local], t('git:main.switched', { branch: local }))
        return go(['--track', branch], t('git:main.createdTracking', { local, branch }))
      }
      case 'delete-branch': {
        const repo = await this.ctxRepo(groupId, a.repo)
        const branch = plainRef(a.branch)
        if (!(await this.localBranchExists(repo, branch)))
          return fail(t('git:main.branchMissing', { branch }))
        const last = await git(repo, [
          'log',
          '-1',
          '--format=%h %s',
          '--end-of-options',
          `refs/heads/${branch}`,
          '--',
        ])
        const first = await this.deps.confirm({
          message: t('git:main.deleteBranch', { branch }),
          detail: t('git:main.deleteBranchDetail', { commit: last.stdout.trim() }),
          ok: t('git:main.deleteOk'),
        })
        if (!first) return cancelled()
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
        let branch = a.newBranch ? await this.validBranchName(repo, a.branch) : plainRef(a.branch)
        const from = a.newBranch ? await this.validCommitish(repo, a.from) : null
        // Remote-Branch: seinen lokalen Branch nehmen oder mit Tracking anlegen.
        let track: string | null = null
        if (!a.newBranch && !(await this.localBranchExists(repo, branch))) {
          const remote = await git(repo, ['show-ref', '--verify', '--quiet', `refs/remotes/${branch}`])
          const local = branch.split('/').slice(1).join('/')
          if (!remote.ok || !local) return fail(t('git:main.branchMissing', { branch }))
          if (!(await this.localBranchExists(repo, local))) track = branch
          branch = local
        }
        const name = worktreeDirName(basename(repo), branch)
        let target = join(dirname(repo), name)
        for (let i = 2; existsSync(target); i++) target = join(dirname(repo), `${name}-${i}`)
        const args = a.newBranch
          ? ['worktree', 'add', '--no-track', '-b', branch, target, from!]
          : track
            ? ['worktree', 'add', '--track', '-b', branch, target, track]
            : ['worktree', 'add', target, branch]
        const r = await git(repo, args, { timeoutMs: HOOK_TIMEOUT })
        this.entries.delete(groupId)
        return r.ok
          ? { ...ok(t('git:main.worktreeCreated', { path: target })), path: real(target) }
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
        const auto = a.autostash === true
        if (!(await this.busyOk(wd, 'merge', auto))) return cancelled()
        const flags = ['--no-edit', a.ff ? '--ff-only' : '--no-ff', ...(auto ? ['--autostash'] : [])]
        const r = await git(wd, ['merge', ...flags, source], { timeoutMs: HOOK_TIMEOUT })
        return this.integrated(wd, r, t('git:main.merged', { source }), t('git:main.mergeFailed'), auto)
      }
      case 'op-abort': {
        const { path: wd } = await this.wd(groupId, a.wd)
        const { op } = await this.opState(wd)
        if (!op) return fail(t('git:main.nothingRunning'))
        const sure = await this.deps.confirm({
          message: t(`git:main.abort.${op}`),
          detail: t('git:main.abortDetail'),
          ok: t(`git:main.abort.${op}Ok`),
        })
        if (!sure) return cancelled()
        const r = await git(wd, [OP_CMD[op], '--abort'])
        return r.ok
          ? this.integrated(wd, r, t('git:main.aborted'), '')
          : fail(errorText(r, t('git:main.abortFailed')))
      }
      case 'op-continue': {
        const { path: wd } = await this.wd(groupId, a.wd)
        const { op } = await this.opState(wd)
        if (!op) return fail(t('git:main.nothingRunning'))
        const r =
          op === 'merge'
            ? await git(wd, ['commit', '--no-edit'], { timeoutMs: HOOK_TIMEOUT })
            : await git(wd, [...NO_EDITOR, OP_CMD[op], '--continue'], { timeoutMs: HOOK_TIMEOUT })
        // Ein Rebase hält beim nächsten Commit mit Konflikt wieder an.
        return this.integrated(wd, r, t(`git:main.completed.${op}`), t('git:main.completeFailed'))
      }
      case 'resolve': {
        const { path: wd } = await this.wd(groupId, a.wd)
        const [path] = this.paths(wd, [a.path])
        if (a.side === 'ours' || a.side === 'theirs') {
          const r = await git(wd, ['checkout', `--${a.side}`, '--', path])
          if (!r.ok) return fail(errorText(r, t('git:main.resolveFailed')))
        } else if (/^(<{7}|>{7}) /m.test((await this.file(wd, path)).text)) {
          // „Gelöst“ staget die Datei, wie sie ist – mit Markern wäre der Konflikt committet.
          const sure = await this.deps.confirm({
            message: t('git:main.markersLeft', { name: basename(path) }),
            detail: t('git:main.markersLeftDetail'),
            ok: t('git:main.markersLeftOk'),
          })
          if (!sure) return cancelled()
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
