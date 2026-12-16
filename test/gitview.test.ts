import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  parseLog,
  parseMergeTreeConflicts,
  parseNameStatus,
  parseRefs,
  parseStatusV2,
  parseTrack,
  parseWorktrees,
  worktreeDirName,
} from '../src/main/git/parse'
import { GitService, type GitDeps } from '../src/main/git/repo'
import { setLanguage, t } from '../src/shared/i18n'

describe('Parser', () => {
  it('worktree list --porcelain', () => {
    const out =
      'worktree /r/main\nHEAD abc\nbranch refs/heads/develop\n\n' +
      'worktree /r/wt\nHEAD def\ndetached\nlocked reason\n\n' +
      'worktree /r/gone\nHEAD 123\nbranch refs/heads/feat/x\nprunable gitdir file points to non-existent location\n'
    expect(parseWorktrees(out)).toEqual([
      { path: '/r/main', head: 'abc', branch: 'develop', bare: false, locked: false, prunable: false },
      { path: '/r/wt', head: 'def', branch: null, bare: false, locked: true, prunable: false },
      { path: '/r/gone', head: '123', branch: 'feat/x', bare: false, locked: false, prunable: true },
    ])
  })

  it('track-Angaben', () => {
    expect(parseTrack('ahead 2, behind 1')).toEqual({ ahead: 2, behind: 1, gone: false })
    expect(parseTrack('behind 27')).toEqual({ ahead: 0, behind: 27, gone: false })
    expect(parseTrack('gone')).toEqual({ ahead: 0, behind: 0, gone: true })
    expect(parseTrack('')).toEqual({ ahead: 0, behind: 0, gone: false })
  })

  it('for-each-ref ohne …/HEAD', () => {
    const out =
      [
        'refs/heads/main',
        'main',
        'abc1234',
        'origin/main',
        'ahead 1',
        '/r/main',
        '1700000000',
        'Fix: a',
      ].join('\0') +
      '\n' +
      ['refs/remotes/origin/HEAD', 'origin', 'abc1234', '', '', '', '1700000000', 'x'].join('\0') +
      '\n'
    const refs = parseRefs(out)
    expect(refs).toHaveLength(1)
    expect(refs[0]).toMatchObject({
      name: 'main',
      upstream: 'origin/main',
      ahead: 1,
      worktree: '/r/main',
      date: 1700000000000,
      subject: 'Fix: a',
    })
  })

  it('status v2: gestaged + ungestaged, Umbenennung, Konflikt, neu, Leerzeichen', () => {
    const out = [
      '# branch.oid abc',
      '# branch.head feat/x',
      '# branch.upstream origin/feat/x',
      '# branch.ab +2 -3',
      '1 MM N... 100644 100644 100644 a b src/a b.ts',
      '2 R. N... 100644 100644 100644 a b R100 neu.ts',
      'alt.ts',
      'u UU N... 100644 100644 100644 100644 a b c konflikt.ts',
      '? frisch.txt',
      '',
    ].join('\0')
    const s = parseStatusV2(out)
    expect(s).toMatchObject({ head: 'abc', branch: 'feat/x', upstream: 'origin/feat/x', ahead: 2, behind: 3 })
    expect(s.changes).toEqual([
      { path: 'src/a b.ts', origPath: null, kind: 'M', area: 'staged' },
      { path: 'src/a b.ts', origPath: null, kind: 'M', area: 'unstaged' },
      { path: 'neu.ts', origPath: 'alt.ts', kind: 'R', area: 'staged' },
      { path: 'konflikt.ts', origPath: null, kind: '!', area: 'conflict' },
      { path: 'frisch.txt', origPath: null, kind: 'U', area: 'untracked' },
    ])
  })

  it('status v2: detached, erster Commit fehlt', () => {
    const s = parseStatusV2('# branch.oid (initial)\0# branch.head (detached)\0')
    expect(s.head).toBeNull()
    expect(s.branch).toBeNull()
  })

  it('log, name-status, merge-tree, Worktree-Ordnername', () => {
    const log = parseLog(
      'h1\x1fh\x1fAnna\x1f1700000000\x1fp1 p2\x1fHEAD -> main, origin/main, tag: v1\x1fMerge x\x1e\n',
    )
    expect(log[0]).toMatchObject({
      hash: 'h1',
      parents: ['p1', 'p2'],
      refs: ['main', 'origin/main', 'v1'],
      subject: 'Merge x',
    })
    expect(parseNameStatus('M\0a.ts\0R087\0alt.ts\0neu.ts\0D\0weg.ts\0')).toEqual([
      { path: 'a.ts', origPath: null, kind: 'M', area: 'commit' },
      { path: 'neu.ts', origPath: 'alt.ts', kind: 'R', area: 'commit' },
      { path: 'weg.ts', origPath: null, kind: 'D', area: 'commit' },
    ])
    expect(parseMergeTreeConflicts('treehash\na.ts\nb.ts\na.ts\n')).toEqual(['a.ts', 'b.ts'])
    expect(worktreeDirName('stellwerk', 'feat/Neue Sicht!')).toBe('stellwerk-feat-Neue-Sicht')
  })
})

// ---------- GitService gegen echte Wegwerf-Repos ----------

let root: string
let repo: string
let clone: string
let outside: string
const confirms: string[] = []
let confirmAnswer = true
let busy: string[] = []
const opened: string[] = []

const git = (cwd: string, ...args: string[]): string =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd, encoding: 'utf8' })

const deps: GitDeps = {
  groupRoot: () => repo,
  tabDirs: () => [repo, clone],
  busyIn: () => busy,
  confirm: async ({ message }) => {
    confirms.push(message)
    return confirmAnswer
  },
  openTerminal: (_g, cwd) => opened.push(cwd),
}
const svc = new GitService(deps)

beforeAll(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'stellwerk-gitview-')))
  const bare = join(root, 'remote.git')
  repo = join(root, 'proj')
  clone = join(root, 'proj-klon')
  outside = join(root, 'fremd')
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', bare])
  execFileSync('git', ['init', '-q', '-b', 'main', repo])
  execFileSync('git', ['init', '-q', '-b', 'main', outside])
  for (const d of [repo, outside]) {
    git(d, 'config', 'user.name', 't')
    git(d, 'config', 'user.email', 't@t')
  }
  writeFileSync(join(repo, 'a.txt'), 'eins\n')
  git(repo, 'add', '.')
  git(repo, 'commit', '-q', '-m', 'init')
  git(repo, 'remote', 'add', 'origin', bare)
  git(repo, 'push', '-q', '-u', 'origin', 'main')
  execFileSync('git', ['clone', '-q', bare, clone])
  git(clone, 'config', 'user.name', 't')
  git(clone, 'config', 'user.email', 't@t')
})

afterAll(() => rmSync(root, { recursive: true, force: true }))

describe('GitService', () => {
  it('Übersicht: Haupt-Repo + Klon aus einem Tab-Ordner', async () => {
    const o = await svc.overview('g')
    expect(o.repo).toBe(repo)
    expect(o.workdirs.map((w) => [w.name, w.kind, w.branch])).toEqual([
      ['proj', 'main', 'main'],
      ['proj-klon', 'clone', 'main'],
    ])
    expect(o.branches.map((b) => b.name)).toEqual(['main'])
    expect(o.remoteBranches.map((b) => b.name)).toEqual(['origin/main'])
    expect(o.remotes).toEqual(['origin'])
  })

  it('fremde Ordner werden abgelehnt', async () => {
    await expect(svc.changes('g', outside)).rejects.toThrow(/Not a working folder/)
    const r = await svc.action('g', { type: 'stage', wd: repo, paths: ['../fremd/x'] })
    expect(r.ok).toBe(false)
    expect(r.message).toMatch(/outside|außerhalb/)
  })

  it('ändern, stagen, Diff, committen, Log mit „nicht gepusht“', async () => {
    writeFileSync(join(repo, 'a.txt'), 'eins\nzwei\n')
    writeFileSync(join(repo, 'neu.txt'), 'neu\n')
    let ch = await svc.changes('g', repo)
    expect(ch.changes.map((c) => [c.path, c.area])).toEqual([
      ['a.txt', 'unstaged'],
      ['neu.txt', 'untracked'],
    ])
    const d = await svc.diff('g', {
      source: 'change',
      wd: repo,
      path: 'a.txt',
      origPath: null,
      area: 'unstaged',
      kind: 'M',
    })
    expect(d.original).toBe('eins\n')
    expect(d.modified).toBe('eins\nzwei\n')

    expect((await svc.action('g', { type: 'stage', wd: repo, paths: ['a.txt', 'neu.txt'] })).ok).toBe(true)
    ch = await svc.changes('g', repo)
    expect(ch.changes.every((c) => c.area === 'staged')).toBe(true)
    expect((await svc.action('g', { type: 'unstage', wd: repo, paths: ['neu.txt'] })).ok).toBe(true)
    expect((await svc.action('g', { type: 'commit', wd: repo, message: '  ' })).ok).toBe(false)
    const c = await svc.action('g', { type: 'commit', wd: repo, message: 'Zweite Zeile' })
    expect(c).toMatchObject({ ok: true })

    const log = await svc.log('g', repo, 'HEAD', 0)
    expect(log.map((l) => [l.subject, l.pushed])).toEqual([
      ['Zweite Zeile', false],
      ['init', true],
    ])
    const files = await svc.commitFiles('g', repo, log[0].hash)
    expect(files).toEqual([{ path: 'a.txt', origPath: null, kind: 'M', area: 'commit' }])
    const cd = await svc.diff('g', {
      source: 'commit',
      wd: repo,
      hash: log[0].hash,
      path: 'a.txt',
      origPath: null,
      kind: 'M',
    })
    expect([cd.original, cd.modified]).toEqual(['eins\n', 'eins\nzwei\n'])

    const o = await svc.overview('g')
    expect(o.workdirs[0]).toMatchObject({ ahead: 1, behind: 0, changes: 1 })
  })

  it('verwerfen fragt nach und löscht neue Dateien', async () => {
    confirmAnswer = false
    const no = await svc.action('g', { type: 'discard', wd: repo, paths: ['neu.txt'] })
    expect(no.cancelled).toBe(true)
    expect(existsSync(join(repo, 'neu.txt'))).toBe(true)
    confirmAnswer = true
    expect((await svc.action('g', { type: 'discard', wd: repo, paths: ['neu.txt'] })).ok).toBe(true)
    expect(existsSync(join(repo, 'neu.txt'))).toBe(false)
  })

  it('push ohne Passwortabfrage, danach alles gepusht', async () => {
    const r = await svc.action('g', { type: 'push', wd: repo })
    expect(r).toMatchObject({ ok: true })
    const log = await svc.log('g', repo, 'HEAD', 0)
    expect(log.every((l) => l.pushed)).toBe(true)
  })

  it('Branch anlegen, Worktree anlegen, Merge-Vorschau mit Konflikt, Merge, auflösen', async () => {
    expect(
      (await svc.action('g', { type: 'create-branch', wd: repo, name: '-x', from: 'main', checkout: false }))
        .ok,
    ).toBe(false)
    const wt = await svc.action('g', {
      type: 'add-worktree',
      branch: 'feat/b',
      from: 'main',
      newBranch: true,
    })
    expect(wt.ok).toBe(true)
    const wtPath = join(root, 'proj-feat-b')
    expect(existsSync(wtPath)).toBe(true)
    const o = await svc.overview('g')
    expect(o.workdirs.map((w) => [w.name, w.kind, w.branch])).toContainEqual([
      'proj-feat-b',
      'worktree',
      'feat/b',
    ])
    expect(o.branches.find((b) => b.name === 'feat/b')).toMatchObject({
      worktree: wtPath,
      upstream: null,
      unpushed: 0,
    })

    git(wtPath, 'config', 'user.name', 't')
    writeFileSync(join(wtPath, 'a.txt'), 'eins\nZWEI (feat)\n')
    git(wtPath, 'commit', '-q', '-am', 'feat ändert a')
    writeFileSync(join(repo, 'a.txt'), 'eins\nzwei (main)\n')
    git(repo, 'commit', '-q', '-am', 'main ändert a')

    const p = await svc.mergePreview('g', repo, 'feat/b')
    expect(p).toMatchObject({ fastForward: false, upToDate: false, conflicts: ['a.txt'] })
    expect(p.commits.map((c) => c.subject)).toEqual(['feat ändert a'])
    // Vorschau fasst nichts an
    expect(readFileSync(join(repo, 'a.txt'), 'utf8')).toBe('eins\nzwei (main)\n')

    busy = ['Claude A']
    confirmAnswer = false
    expect((await svc.action('g', { type: 'merge', wd: repo, source: 'feat/b', ff: false })).cancelled).toBe(
      true,
    )
    expect(confirms.at(-1)).toMatch(/Claude is working/)
    busy = []
    confirmAnswer = true

    const m = await svc.action('g', { type: 'merge', wd: repo, source: 'feat/b', ff: false })
    expect(m.ok).toBe(false)
    expect(m.message).toMatch(/Conflicts in 1 file/)
    const ch = await svc.changes('g', repo)
    expect(ch.merging).toBe(true)
    expect(ch.mergeSource).toBe('feat/b')
    expect(ch.changes).toContainEqual({ path: 'a.txt', origPath: null, kind: '!', area: 'conflict' })
    const cd = await svc.diff('g', {
      source: 'change',
      wd: repo,
      path: 'a.txt',
      origPath: null,
      area: 'conflict',
      kind: '!',
    })
    expect([cd.original, cd.modified]).toEqual(['eins\nzwei (main)\n', 'eins\nZWEI (feat)\n'])

    expect((await svc.action('g', { type: 'resolve', wd: repo, path: 'a.txt', side: 'theirs' })).ok).toBe(
      true,
    )
    expect((await svc.action('g', { type: 'merge-continue', wd: repo })).ok).toBe(true)
    expect(readFileSync(join(repo, 'a.txt'), 'utf8')).toBe('eins\nZWEI (feat)\n')
    expect((await svc.changes('g', repo)).merging).toBe(false)
  })

  it('Fast-forward-Vorschau, Branch wechseln, Remote-Branch auschecken, löschen', async () => {
    git(repo, 'branch', 'ff-ziel', 'main')
    git(repo, 'switch', '-q', 'ff-ziel')
    writeFileSync(join(repo, 'b.txt'), 'b\n')
    git(repo, 'add', '.')
    git(repo, 'commit', '-q', '-m', 'b')
    git(repo, 'switch', '-q', 'main')
    expect(await svc.mergePreview('g', repo, 'ff-ziel')).toMatchObject({ fastForward: true, conflicts: [] })
    expect((await svc.action('g', { type: 'merge', wd: repo, source: 'ff-ziel', ff: true })).ok).toBe(true)
    expect(await svc.mergePreview('g', repo, 'ff-ziel')).toMatchObject({ upToDate: true })

    expect((await svc.action('g', { type: 'push-branch', branch: 'ff-ziel' })).ok).toBe(true)
    expect((await svc.action('g', { type: 'fetch' })).ok).toBe(true)
    expect((await svc.action('g', { type: 'switch', wd: clone, branch: 'origin/ff-ziel' })).message).toMatch(
      /ff-ziel/,
    )
    expect(git(clone, 'branch', '--show-current').trim()).toBe('ff-ziel')

    // nicht gemergt → Rückfrage
    git(repo, 'branch', 'lose', 'main')
    git(repo, 'switch', '-q', 'lose')
    writeFileSync(join(repo, 'c.txt'), 'c\n')
    git(repo, 'add', '.')
    git(repo, 'commit', '-q', '-m', 'c')
    git(repo, 'switch', '-q', 'main')
    confirmAnswer = false
    expect((await svc.action('g', { type: 'delete-branch', branch: 'lose' })).cancelled).toBe(true)
    confirmAnswer = true
    expect((await svc.action('g', { type: 'delete-branch', branch: 'lose' })).ok).toBe(true)
  })

  it('Worktree entfernen nur mit Rückfrage; Terminal öffnen', async () => {
    const wtPath = join(root, 'proj-feat-b')
    confirmAnswer = false
    expect((await svc.action('g', { type: 'remove-worktree', wd: wtPath })).cancelled).toBe(true)
    confirmAnswer = true
    expect((await svc.action('g', { type: 'remove-worktree', wd: repo })).ok).toBe(false)
    expect((await svc.action('g', { type: 'remove-worktree', wd: wtPath })).ok).toBe(true)
    expect(existsSync(wtPath)).toBe(false)
    expect((await svc.action('g', { type: 'open-terminal', wd: repo })).ok).toBe(true)
    expect(opened).toEqual([repo])
  })
})

describe('Texte', () => {
  it('Mehrzahl und Deutsch', () => {
    expect(t('git:main.mergeConflicts', { count: 2 })).toBe('Conflicts in 2 files – please resolve.')
    setLanguage('de')
    try {
      expect(t('git:main.mergeConflicts', { count: 1 })).toBe('Konflikte in 1 Datei – bitte auflösen.')
      expect(t('git:main.mergeConflicts', { count: 3 })).toBe('Konflikte in 3 Dateien – bitte auflösen.')
    } finally {
      setLanguage('en')
    }
  })
})
