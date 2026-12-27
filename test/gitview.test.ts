import { execFileSync } from 'node:child_process'
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, sep } from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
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
import { dirKey, realDir } from '../src/main/git/canon'
import { GitService, type GitDeps } from '../src/main/git/repo'
import { layoutGraph } from '../src/shared/gitgraph'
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
      refs: ['main', 'origin/main'],
      tags: ['v1'],
      head: true,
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

describe('Schreibweisen eines Ordners (Windows)', () => {
  const long = 'C:\\Users\\runneradmin\\Temp\\proj'
  // Wie Node unter Windows: nur die native Fassung löst Kurznamen auf und kennt die Großschreibung.
  const fs = {
    plain: (p: string): string => p.replace(/\//g, '\\'),
    native: (p: string): string => {
      if (/^z:/i.test(p)) return '\\\\server\\share\\proj'
      if (/fehlt/i.test(p)) throw new Error('ENOENT')
      return long
    },
  }
  const key = (p: string): string => dirKey(realDir(p, 'win32', fs), 'win32')

  it('kurz und lang, / und \\, groß und klein: ein Schlüssel', () => {
    expect(realDir('C:\\Users\\RUNNER~1\\Temp\\proj', 'win32', fs)).toBe(long)
    expect(
      new Set([long, 'C:/Users/runneradmin/Temp/proj', 'c:\\users\\RUNNER~1\\temp\\PROJ\\'].map(key)).size,
    ).toBe(1)
  })

  it('ein verbundenes Laufwerk bleibt ein Laufwerk, Fehlendes bleibt, wie es ist', () => {
    expect(realDir('Z:/proj', 'win32', fs)).toBe('Z:\\proj')
    expect(realDir('C:/fehlt/proj', 'win32', fs)).toBe('C:/fehlt/proj')
    expect(key('C:/fehlt/proj')).toBe(key('c:\\Fehlt\\proj'))
  })

  it('außerhalb von Windows zählt die Schreibweise', () => {
    expect(dirKey('/r/Proj', 'linux')).not.toBe(dirKey('/r/proj', 'linux'))
  })
})

// ---------- GitService gegen echte Wegwerf-Repos ----------

// Git für Windows wandelt beim Auschecken sonst Zeilenenden um (`core.autocrlf=true` in der Konfiguration des Systems);
// hier werden Inhalte verglichen. Gilt für jedes git, das dieser Test oder die App startet.
Object.assign(process.env, {
  GIT_CONFIG_COUNT: '1',
  GIT_CONFIG_KEY_0: 'core.autocrlf',
  GIT_CONFIG_VALUE_0: 'false',
})

/** Temp-Ordner, wie das System ihn nennt: macOS über einen Link, Windows oft mit Kurznamen (`RUNNER~1`). */
let rawRoot: string
/** Derselbe Ordner in der Schreibweise, die stellwerk meldet (ohne Links, lange Namen, echte Großschreibung). */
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

// Scheitert ein Test, zeigt er, was die Aktionen davor geantwortet haben (die Meldung steht sonst nicht im Vergleich).
const trail: string[] = []
const action = svc.action.bind(svc)
svc.action = async (g, a) => {
  const r = await action(g, a)
  trail.push(`${JSON.stringify(a)} → ${JSON.stringify(r)}`)
  return r
}
beforeEach(({ onTestFailed }) => {
  trail.length = 0
  onTestFailed(() => console.log(`Aktionen bis zum Fehler:\n${trail.join('\n')}`))
})

beforeAll(() => {
  rawRoot = mkdtempSync(join(tmpdir(), 'stellwerk-gitview-'))
  root = realpathSync.native(rawRoot)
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

  it('derselbe Ordner in anderer Schreibweise ist derselbe Arbeitsordner', async () => {
    const spellings = [join(rawRoot, 'proj'), repo + sep]
    // Windows: git nennt Ordner mit `/`, und Großschreibung zählt dort nicht.
    if (process.platform === 'win32')
      spellings.push(repo.replace(/\\/g, '/'), repo.toUpperCase(), repo.toLowerCase())
    opened.length = 0
    for (const wd of spellings) {
      const r = await svc.action('g', { type: 'open-terminal', wd })
      expect(r, `${wd}: ${r.message}`).toMatchObject({ ok: true })
    }
    // Weiter geht es immer mit der einen Schreibweise des Arbeitsordners.
    expect(opened).toEqual(spellings.map(() => repo))
    opened.length = 0
    expect(await svc.overview('g', join(rawRoot, 'proj-klon'))).toMatchObject({ repo: clone, main: false })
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

    const { commits: log, more } = await svc.log('g', repo, { ref: 'HEAD', remotes: false, limit: 50 })
    expect(more).toBe(false)
    expect(log.map((l) => [l.subject, l.pushed, l.head])).toEqual([
      ['Zweite Zeile', false, true],
      ['init', true, false],
    ])
    const detail = await svc.commitDetail('g', repo, log[0].hash)
    expect(detail).toMatchObject({ message: 'Zweite Zeile', author: 't', email: 't@t' })
    expect(detail.files).toEqual([{ path: 'a.txt', origPath: null, kind: 'M', area: 'commit' }])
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
    const log = await svc.log('g', repo, { ref: null, remotes: false, limit: 50 })
    expect(log.commits.every((l) => l.pushed)).toBe(true)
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
    expect(ch).toMatchObject({ merging: true, mergeSource: 'feat/b', op: 'merge', opLabel: 'feat/b' })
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
    expect((await svc.action('g', { type: 'op-continue', wd: repo })).ok).toBe(true)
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
    confirms.length = 0
    expect((await svc.action('g', { type: 'delete-branch', branch: 'lose' })).ok).toBe(true)
    expect(confirms).toHaveLength(2)
  })

  it('gemergter Branch: Löschen fragt trotzdem nach', async () => {
    git(repo, 'branch', 'fertig', 'main')
    confirmAnswer = false
    expect((await svc.action('g', { type: 'delete-branch', branch: 'fertig' })).cancelled).toBe(true)
    expect(confirms.at(-1)).toMatch(/Delete branch fertig/)
    expect(git(repo, 'branch', '--list', 'fertig')).toMatch(/fertig/)
    confirmAnswer = true
    expect((await svc.action('g', { type: 'delete-branch', branch: 'fertig' })).ok).toBe(true)
  })

  it('Branch von origin/main folgt ihm nicht – Push veröffentlicht unter eigenem Namen', async () => {
    const c = await svc.action('g', {
      type: 'create-branch',
      wd: repo,
      name: 'feat/neu',
      from: 'origin/main',
      checkout: true,
    })
    expect(c.ok).toBe(true)
    expect((await svc.overview('g')).workdirs[0]).toMatchObject({ branch: 'feat/neu', upstream: null })
    writeFileSync(join(repo, 'n.txt'), 'n\n')
    await svc.action('g', { type: 'stage', wd: repo, paths: ['n.txt'] })
    await svc.action('g', { type: 'commit', wd: repo, message: 'n' })
    expect((await svc.action('g', { type: 'push', wd: repo })).ok).toBe(true)
    expect((await svc.overview('g')).workdirs[0].upstream).toBe('origin/feat/neu')
    // Auch ein schon falsch verknüpfter Branch (alter Stand) lässt sich pushen.
    git(repo, 'switch', '-q', '-c', 'feat/alt', '--track', 'origin/main')
    expect((await svc.action('g', { type: 'push', wd: repo })).ok).toBe(true)
    expect(git(repo, 'rev-parse', '--abbrev-ref', '@{u}').trim()).toBe('origin/feat/alt')
    git(repo, 'switch', '-q', 'main')
  })

  it('Umbenennung aus dem Index nehmen', async () => {
    renameSync(join(repo, 'b.txt'), join(repo, 'b2.txt'))
    await svc.action('g', { type: 'stage', wd: repo, paths: ['b.txt', 'b2.txt'] })
    const staged = (await svc.changes('g', repo)).changes
    expect(staged).toEqual([{ path: 'b2.txt', origPath: 'b.txt', kind: 'R', area: 'staged' }])
    await svc.action('g', { type: 'unstage', wd: repo, paths: ['b2.txt'] })
    expect((await svc.changes('g', repo)).changes.every((c) => c.area !== 'staged')).toBe(true)
    renameSync(join(repo, 'b2.txt'), join(repo, 'b.txt'))
    expect((await svc.action('g', { type: 'stage', wd: repo, paths: ['../fremd/x'] })).ok).toBe(false)
  })

  // Windows: Git für Windows legt Links ohne `core.symlinks` als Textdatei ab, und Node schreibt das Ziel dort um.
  it.skipIf(process.platform === 'win32')('Symlink nach außen stagen', async () => {
    symlinkSync('/etc/hosts', join(repo, 'link'))
    expect((await svc.action('g', { type: 'stage', wd: repo, paths: ['link'] })).ok).toBe(true)
    const d = await svc.diff('g', {
      source: 'change',
      wd: repo,
      path: 'link',
      origPath: null,
      area: 'staged',
      kind: 'A',
    })
    expect(d.modified).toBe('/etc/hosts')
    git(repo, 'rm', '-q', '--cached', 'link')
    rmSync(join(repo, 'link'))
  })

  it('auseinandergelaufen: Pull erklärt es, Rebase löst es; Update ohne Auschecken', async () => {
    expect((await svc.action('g', { type: 'push', wd: repo })).ok).toBe(true)
    git(clone, 'switch', '-q', 'main')
    git(clone, 'pull', '-q')
    writeFileSync(join(clone, 'remote.txt'), 'r\n')
    git(clone, 'add', '.')
    git(clone, 'commit', '-q', '-m', 'vom Remote')
    git(clone, 'push', '-q')
    await svc.action('g', { type: 'fetch' })
    // main ist nirgends sonst nötig: von einem anderen Branch aus auf den Remote-Stand bringen
    git(repo, 'switch', '-q', 'ff-ziel')
    expect((await svc.action('g', { type: 'update-branch', branch: 'main' })).ok).toBe(true)
    expect(git(repo, 'log', '-1', '--format=%s', 'main').trim()).toBe('vom Remote')
    expect((await svc.action('g', { type: 'update-branch', branch: 'ff-ziel' })).ok).toBe(false)
    git(repo, 'switch', '-q', 'main')

    writeFileSync(join(clone, 'remote2.txt'), 'r\n')
    git(clone, 'add', '.')
    git(clone, 'commit', '-q', '-m', 'noch einer')
    git(clone, 'push', '-q')
    writeFileSync(join(repo, 'lokal.txt'), 'l\n')
    await svc.action('g', { type: 'stage', wd: repo, paths: ['lokal.txt'] })
    await svc.action('g', { type: 'commit', wd: repo, message: 'lokal' })
    await svc.action('g', { type: 'fetch' })
    expect((await svc.overview('g')).workdirs[0]).toMatchObject({ ahead: 1, behind: 1 })
    expect((await svc.action('g', { type: 'pull', wd: repo })).message).toMatch(/have diverged/)
    expect((await svc.action('g', { type: 'push', wd: repo })).message).toMatch(/Push rejected/)
    expect((await svc.action('g', { type: 'pull-rebase', wd: repo })).ok).toBe(true)
    expect((await svc.overview('g')).workdirs[0]).toMatchObject({ ahead: 1, behind: 0, op: null })
    expect((await svc.action('g', { type: 'push', wd: repo })).ok).toBe(true)
  })

  it('Rebase mit Konflikt: erkannt, Marker-Rückfrage, fortsetzen', async () => {
    git(repo, 'switch', '-q', '-c', 'rb', 'HEAD~1')
    writeFileSync(join(repo, 'lokal.txt'), 'anders\n')
    git(repo, 'add', '.')
    git(repo, 'commit', '-q', '-m', 'rb')
    expect(() => git(repo, 'rebase', 'main')).toThrow()
    expect((await svc.overview('g')).workdirs[0]).toMatchObject({ op: 'rebase', branch: null, conflicts: 1 })
    expect(await svc.changes('g', repo)).toMatchObject({ op: 'rebase', opLabel: 'rb', merging: false })
    // Datei enthält noch Marker → Rückfrage
    confirmAnswer = false
    const mark = await svc.action('g', { type: 'resolve', wd: repo, path: 'lokal.txt', side: 'mark' })
    expect(mark.cancelled).toBe(true)
    expect(confirms.at(-1)).toMatch(/conflict markers/)
    confirmAnswer = true
    // „meine“ Version ist im Rebase --theirs
    expect((await svc.action('g', { type: 'resolve', wd: repo, path: 'lokal.txt', side: 'theirs' })).ok).toBe(
      true,
    )
    expect((await svc.action('g', { type: 'op-continue', wd: repo })).ok).toBe(true)
    expect((await svc.overview('g')).workdirs[0]).toMatchObject({ op: null, branch: 'rb' })
    expect(readFileSync(join(repo, 'lokal.txt'), 'utf8')).toBe('anders\n')
    expect((await svc.action('g', { type: 'op-continue', wd: repo })).ok).toBe(false)
    git(repo, 'switch', '-q', 'main')
  })

  it('Verlauf über alle lokalen Branches; Klon hat eigene Branches', async () => {
    const all = await svc.log('g', repo, { ref: null, remotes: false, limit: 100 })
    const subjects = all.commits.map((c) => c.subject)
    expect(subjects).toContain('rb')
    expect(subjects).toContain('lokal')
    expect(all.commits.find((c) => c.head)?.refs).toContain('main')
    const one = await svc.log('g', repo, { ref: 'main', remotes: false, limit: 2 })
    expect(one.commits).toHaveLength(2)
    expect(one.more).toBe(true)
    expect(one.commits.map((c) => c.subject)).not.toContain('rb')

    const o = await svc.overview('g', clone)
    expect(o).toMatchObject({ repo: clone, main: false })
    expect(o.branches.map((b) => b.name).sort()).toEqual(['ff-ziel', 'main'])
    expect((await svc.overview('g', repo)).main).toBe(true)
    expect((await svc.action('g', { type: 'push-branch', branch: 'ff-ziel', repo: clone })).ok).toBe(true)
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

  it('einzelne Blöcke stagen, herausnehmen, verwerfen', async () => {
    const lines = Array.from({ length: 30 }, (_, i) => `zeile ${i + 1}`)
    writeFileSync(join(repo, 'lang.txt'), `${lines.join('\n')}\n`)
    await svc.action('g', { type: 'stage', wd: repo, paths: ['lang.txt'] })
    await svc.action('g', { type: 'commit', wd: repo, message: 'lang' })
    lines[1] = 'OBEN'
    lines[27] = 'UNTEN'
    writeFileSync(join(repo, 'lang.txt'), `${lines.join('\n')}\n`)
    const hunks = await svc.hunks('g', repo, 'lang.txt', false)
    expect(hunks.map((h) => [h.added, h.removed])).toEqual([
      [1, 1],
      [1, 1],
    ])
    expect(hunks[1].from).toBeLessThanOrEqual(28)
    expect(hunks[1].to).toBeGreaterThanOrEqual(28)
    const stage = {
      type: 'hunk',
      wd: repo,
      path: 'lang.txt',
      header: hunks[1].header,
      mode: 'stage',
    } as const
    expect((await svc.action('g', stage)).ok).toBe(true)
    expect(git(repo, 'diff', '--cached')).toMatch(/\+UNTEN/)
    expect(git(repo, 'diff', '--cached')).not.toMatch(/OBEN/)
    // derselbe Block ist jetzt weg → klare Meldung statt eines falschen Blocks
    expect((await svc.action('g', stage)).ok).toBe(false)
    const staged = await svc.hunks('g', repo, 'lang.txt', true)
    expect(staged).toHaveLength(1)
    expect((await svc.action('g', { ...stage, header: staged[0].header, mode: 'unstage' })).ok).toBe(true)
    expect(git(repo, 'diff', '--cached')).toBe('')
    const open = await svc.hunks('g', repo, 'lang.txt', false)
    confirmAnswer = false
    expect((await svc.action('g', { ...stage, header: open[0].header, mode: 'discard' })).cancelled).toBe(
      true,
    )
    confirmAnswer = true
    expect((await svc.action('g', { ...stage, header: open[0].header, mode: 'discard' })).ok).toBe(true)
    expect(readFileSync(join(repo, 'lang.txt'), 'utf8')).toMatch(/zeile 2\n[^]*UNTEN/)
    git(repo, 'checkout', '-q', '--', 'lang.txt')
  })

  it('Stash: beiseitelegen, zurückholen, verwerfen', async () => {
    expect((await svc.action('g', { type: 'stash', wd: repo, message: '' })).ok).toBe(false)
    writeFileSync(join(repo, 'a.txt'), 'stash\n')
    writeFileSync(join(repo, 'neu-im-stash.txt'), 'x\n')
    expect((await svc.action('g', { type: 'stash', wd: repo, message: 'halb fertig' })).ok).toBe(true)
    let ch = await svc.changes('g', repo)
    expect(ch.changes).toEqual([])
    expect(ch.stashes).toHaveLength(1)
    expect(ch.stashes[0].message).toMatch(/halb fertig/)
    const hash = ch.stashes[0].hash
    expect((await svc.action('g', { type: 'stash-apply', wd: repo, hash, drop: false })).ok).toBe(true)
    ch = await svc.changes('g', repo)
    expect(ch.changes.map((c) => c.path).sort()).toEqual(['a.txt', 'neu-im-stash.txt'])
    expect(ch.stashes).toHaveLength(1)
    confirmAnswer = false
    expect((await svc.action('g', { type: 'stash-drop', wd: repo, hash })).cancelled).toBe(true)
    confirmAnswer = true
    expect((await svc.action('g', { type: 'stash-drop', wd: repo, hash })).ok).toBe(true)
    expect((await svc.action('g', { type: 'stash-drop', wd: repo, hash })).ok).toBe(false)
    expect((await svc.changes('g', repo)).stashes).toEqual([])
    git(repo, 'checkout', '-q', '--', 'a.txt')
    rmSync(join(repo, 'neu-im-stash.txt'))
  })

  it('Commit ändern: Nachricht, Rückfrage bei gepushtem Commit', async () => {
    writeFileSync(join(repo, 'amend.txt'), 'a\n')
    await svc.action('g', { type: 'stage', wd: repo, paths: ['amend.txt'] })
    await svc.action('g', { type: 'commit', wd: repo, message: 'tipfehler' })
    expect((await svc.changes('g', repo)).lastMessage).toBe('tipfehler')
    const before = git(repo, 'rev-list', '--count', 'HEAD').trim()
    confirms.length = 0
    const r = await svc.action('g', { type: 'commit', wd: repo, message: 'Tippfehler', amend: true })
    expect(r).toMatchObject({ ok: true })
    expect(confirms).toEqual([])
    expect(git(repo, 'log', '-1', '--format=%s').trim()).toBe('Tippfehler')
    expect(git(repo, 'rev-list', '--count', 'HEAD').trim()).toBe(before)
    await svc.action('g', { type: 'push', wd: repo })
    confirmAnswer = false
    const again = await svc.action('g', { type: 'commit', wd: repo, message: 'nochmal', amend: true })
    expect(again.cancelled).toBe(true)
    expect(confirms.at(-1)).toMatch(/already on the remote/)
    confirmAnswer = true
  })

  it('Tags: setzen, auflisten, pushen, löschen; Suche im Verlauf', async () => {
    const head = git(repo, 'rev-parse', 'HEAD').trim()
    const tag = { type: 'create-tag', wd: repo, target: head } as const
    expect((await svc.action('g', { ...tag, name: 'v 1', message: '' })).ok).toBe(false)
    expect((await svc.action('g', { ...tag, name: 'v1.0.0', message: '' })).ok).toBe(true)
    expect((await svc.action('g', { ...tag, name: 'v1.1.0', message: 'Erste Ausgabe' })).ok).toBe(true)
    expect(git(repo, 'cat-file', '-t', 'v1.1.0').trim()).toBe('tag')
    const o = await svc.overview('g')
    expect(o.tags.map((x) => x.name).sort()).toEqual(['v1.0.0', 'v1.1.0'])
    const log = await svc.log('g', repo, { ref: 'v1.0.0', remotes: false, limit: 5 })
    expect(log.commits[0].tags.sort()).toEqual(['v1.0.0', 'v1.1.0'])
    expect((await svc.action('g', { type: 'push-tag', name: 'v1.0.0' })).ok).toBe(true)
    confirmAnswer = false
    expect((await svc.action('g', { type: 'delete-tag', name: 'v1.0.0' })).cancelled).toBe(true)
    confirmAnswer = true
    expect((await svc.action('g', { type: 'delete-tag', name: 'v1.0.0' })).ok).toBe(true)
    expect((await svc.overview('g')).tags.map((x) => x.name)).toEqual(['v1.1.0'])

    const find = (query: string): Promise<string[]> =>
      svc
        .log('g', repo, { ref: null, remotes: false, limit: 50, query })
        .then((r) => r.commits.map((c) => c.subject))
    expect(await find('tippFEHLER')).toEqual(['Tippfehler'])
    expect(await find(head.slice(0, 8))).toEqual(['Tippfehler'])
    expect(await find('gibt es nicht')).toEqual([])
    expect((await find('t')).length).toBeGreaterThan(3)
  })
})

describe('Graph', () => {
  it('gerade Linie', () => {
    const rows = layoutGraph([
      { hash: 'c', parents: ['b'] },
      { hash: 'b', parents: ['a'] },
      { hash: 'a', parents: [] },
    ])
    expect(rows.map((r) => [r.col, r.top, r.out.map((o) => o.lane), r.lanes])).toEqual([
      [0, false, [0], 1],
      [0, true, [0], 1],
      [0, true, [], 1],
    ])
  })

  it('Abzweig und Merge', () => {
    // m = Merge von f in die Hauptlinie; f zweigt von a ab.
    const rows = layoutGraph([
      { hash: 'm', parents: ['b', 'f'] },
      { hash: 'b', parents: ['a'] },
      { hash: 'f', parents: ['a'] },
      { hash: 'a', parents: [] },
    ])
    expect(rows[0]).toMatchObject({ col: 0, out: [{ lane: 0 }, { lane: 1 }], lanes: 2 })
    expect(rows[0].out[0].color).not.toBe(rows[0].out[1].color)
    expect(rows[1]).toMatchObject({ col: 0, through: [{ lane: 1 }], out: [{ lane: 0 }] })
    // f bleibt in seiner Spur; beide Spuren enden an a – die Hauptlinie gerade, f als Bogen
    expect(rows[2]).toMatchObject({ col: 1, top: true, through: [{ lane: 0 }], out: [{ lane: 1 }] })
    expect(rows[3]).toMatchObject({ col: 0, top: true, joins: [{ lane: 1, color: rows[2].color }] })
    expect(rows[3].lanes).toBe(2)
  })

  it('Merge in eine Linie, die schon läuft: die Hauptlinie bleibt in ihrer Spur', () => {
    // x (anderer Branch) und m hängen beide an b; m merged zusätzlich f.
    const rows = layoutGraph([
      { hash: 'm', parents: ['b', 'f'] },
      { hash: 'x', parents: ['b'] },
      { hash: 'f', parents: ['a'] },
      { hash: 'b', parents: ['a'] },
      { hash: 'a', parents: [] },
    ])
    expect(rows.map((r) => r.col)).toEqual([0, 2, 1, 0, 0])
    expect(rows[3]).toMatchObject({ joins: [{ lane: 2 }], out: [{ lane: 0 }] })
    expect(rows[4]).toMatchObject({ joins: [{ lane: 1 }], out: [] })
  })

  it('zwei Branch-Spitzen ohne gemeinsames Kind', () => {
    const rows = layoutGraph([
      { hash: 'x', parents: ['a'] },
      { hash: 'y', parents: ['a'] },
      { hash: 'a', parents: [] },
    ])
    expect(rows.map((r) => r.col)).toEqual([0, 1, 0])
    expect(rows[1]).toMatchObject({ top: false, out: [{ lane: 1 }] })
    expect(rows[2].joins).toEqual([{ lane: 1, color: rows[1].color }])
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
