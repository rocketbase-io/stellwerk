import { execFileSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { parseBlocked, parseRecent, parseStashes } from '../src/main/git/parse'
import { GitService } from '../src/main/git/repo'
import { branchSections } from '../src/renderer/src/git/branchList'
import type { GitAction, GitBranch, GitRemoteBranch, GitResult } from '../src/shared/types'

// Git für Windows wandelt beim Auschecken sonst Zeilenenden um (`core.autocrlf=true` in der Konfiguration des Systems);
// hier werden Inhalte verglichen. Gilt für jedes git, das dieser Test oder die App startet.
Object.assign(process.env, {
  GIT_CONFIG_COUNT: '1',
  GIT_CONFIG_KEY_0: 'core.autocrlf',
  GIT_CONFIG_VALUE_0: 'false',
})

let root: string
let repo: string
let confirms: string[]
let confirmAnswer: boolean
let busy: string[]
let svc: GitService

const git = (cwd: string, ...args: string[]): string =>
  execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
const write = (name: string, text: string): void => writeFileSync(join(repo, name), text)
const read = (name: string): string => readFileSync(join(repo, name), 'utf8')
// Scheitert ein Test, zeigt er, was die Aktionen davor geantwortet haben (die Meldung steht sonst nicht im Vergleich).
const trail: string[] = []
const act = async (a: GitAction): Promise<GitResult> => {
  const r = await svc.action('g', a)
  trail.push(`${JSON.stringify(a)} → ${JSON.stringify(r)}`)
  return r
}
const branch = (): string => git(repo, 'branch', '--show-current').trim()
const status = (): string => git(repo, 'status', '--porcelain')
const stashes = (): string[] => git(repo, 'stash', 'list', '--format=%gs').split('\n').filter(Boolean)

/** main und `andere` unterscheiden sich in a.txt (erste Zeile), [slug].txt und neu.txt (nur auf `andere`). */
beforeEach(({ onTestFailed }) => {
  trail.length = 0
  onTestFailed(() => console.log(`Aktionen bis zum Fehler:\n${trail.join('\n')}`))
  // Die Schreibweise, die stellwerk meldet: unter Windows mit langen Namen (der Temp-Ordner hat dort oft Kurznamen).
  root = realpathSync.native(mkdtempSync(join(tmpdir(), 'stellwerk-switch-')))
  repo = join(root, 'proj')
  mkdirSync(repo)
  git(repo, 'init', '-q', '-b', 'main')
  git(repo, 'config', 'user.name', 't')
  git(repo, 'config', 'user.email', 't@t')
  git(repo, 'config', 'commit.gpgsign', 'false')
  write('a.txt', '1\n2\n3\n4\n5\n6\n7\n8\n9\n')
  write('b.txt', 'b\n')
  write('s.txt', 's\n')
  write('[slug].txt', 'slug\n')
  git(repo, 'add', '.')
  git(repo, 'commit', '-q', '-m', 'init')
  git(repo, 'switch', '-q', '-c', 'andere')
  write('a.txt', 'EINS\n2\n3\n4\n5\n6\n7\n8\n9\n')
  write('[slug].txt', 'anders\n')
  write('neu.txt', 'von andere\n')
  git(repo, 'add', '.')
  git(repo, 'commit', '-q', '-m', 'andere')
  git(repo, 'switch', '-q', 'main')
  confirms = []
  confirmAnswer = true
  busy = []
  svc = new GitService({
    groupRoot: () => repo,
    tabDirs: () => [repo],
    busyIn: () => busy,
    confirm: async ({ message }) => {
      confirms.push(message)
      return confirmAnswer
    },
    openTerminal: () => undefined,
  })
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

const own = '1\n2\n3\n4\n5\n6\n7\n8\nNEUN\n'

describe('Wechsel mit offenen Änderungen', () => {
  it('ohne Überschneidung kommen sie einfach mit', async () => {
    write('b.txt', 'meins\n')
    expect(await act({ type: 'switch', wd: repo, branch: 'andere' })).toMatchObject({ ok: true })
    expect(read('b.txt')).toBe('meins\n')
    expect(stashes()).toEqual([])
  })

  it('Überschneidung: meldet die Dateien und fasst nichts an', async () => {
    write('a.txt', own)
    write('neu.txt', 'meins\n')
    const r = await act({ type: 'switch', wd: repo, branch: 'andere' })
    expect(r).toMatchObject({ ok: false, blocked: { files: ['a.txt'], untracked: ['neu.txt'] } })
    expect(branch()).toBe('main')
    expect(read('a.txt')).toBe(own)
    expect(stashes()).toEqual([])
  })

  it('Smart Checkout: Änderungen kommen mit, Gestagtes bleibt gestaged', async () => {
    write('a.txt', own)
    write('b.txt', 'gestaged\n')
    write('lose.txt', 'x\n')
    git(repo, 'add', 'b.txt')
    const r = await act({ type: 'switch', wd: repo, branch: 'andere', local: 'smart' })
    expect(r).toMatchObject({ ok: true })
    expect(branch()).toBe('andere')
    expect(read('a.txt')).toBe('EINS\n2\n3\n4\n5\n6\n7\n8\nNEUN\n')
    expect(status()).toBe(' M a.txt\nM  b.txt\n?? lose.txt\n')
    expect(stashes()).toEqual([])
  })

  it('Smart Checkout mit Konflikt: auf dem neuen Branch lösen, der Stash bleibt', async () => {
    write('a.txt', 'MEINS\n2\n3\n4\n5\n6\n7\n8\n9\n')
    git(repo, 'add', 'a.txt')
    const r = await act({ type: 'switch', wd: repo, branch: 'andere', local: 'smart' })
    expect(r).toMatchObject({ ok: false, conflicts: true })
    expect(branch()).toBe('andere')
    expect(status()).toBe('UU a.txt\n')
    expect((await svc.changes('g', repo)).stashes).toMatchObject([{ auto: 'smart', branch: 'main' }])
    // Weiterwechseln geht erst nach dem Auflösen – mit Meldung statt Stash-Angebot.
    const again = await act({ type: 'switch', wd: repo, branch: 'main' })
    expect(again.blocked).toBeUndefined()
    expect(again.message).toMatch(/unresolved conflicts/)
  })

  it('scheitert der Wechsel, liegt alles wieder da wie vorher', async () => {
    write('a.txt', own)
    write('b.txt', 'gestaged\n')
    git(repo, 'add', 'b.txt')
    write('neu.txt', 'meins\n')
    const before = status()
    // neu.txt blockiert auch nach dem Stashen der versionierten Dateien.
    const r = await act({ type: 'switch', wd: repo, branch: 'andere', local: 'smart' })
    expect(r).toMatchObject({ ok: false, blocked: { untracked: ['neu.txt'] } })
    expect(branch()).toBe('main')
    expect(status()).toBe(before)
    expect(read('a.txt')).toBe(own)
    expect(stashes()).toEqual([])
  })

  it('ein fremder Stash bleibt unberührt', async () => {
    write('b.txt', 'fremd\n')
    git(repo, 'stash', 'push', '-q', '-m', 'fremd')
    write('a.txt', own)
    expect((await act({ type: 'switch', wd: repo, branch: 'andere', local: 'smart' })).ok).toBe(true)
    expect(stashes()).toEqual(['On main: fremd'])
    // Nichts (mehr) zu stashen: der fremde Eintrag darf nicht herhalten.
    git(repo, 'restore', '.')
    expect((await act({ type: 'switch', wd: repo, branch: 'main', local: 'smart' })).ok).toBe(true)
    expect(stashes()).toEqual(['On main: fremd'])
    expect(read('b.txt')).toBe('b\n')
  })

  it('Hier lassen: samt neuer Dateien, bei der Rückkehr wieder da', async () => {
    write('a.txt', own)
    write('neu.txt', 'meins\n')
    expect((await act({ type: 'switch', wd: repo, branch: 'andere', local: 'leave' })).ok).toBe(true)
    expect(status()).toBe('')
    expect(read('neu.txt')).toBe('von andere\n')
    const o = await svc.overview('g', repo)
    expect(o.left).toMatchObject([{ auto: 'left', branch: 'main' }])
    expect(o.recent).toEqual(['main'])
    await act({ type: 'switch', wd: repo, branch: 'main' })
    const back = await act({ type: 'stash-apply', wd: repo, hash: o.left[0].hash, drop: true })
    expect(back).toMatchObject({ ok: true })
    expect(read('a.txt')).toBe(own)
    expect(read('neu.txt')).toBe('meins\n')
    expect((await svc.overview('g', repo)).left).toEqual([])
  })

  it('Verwerfen: erst nach Rückfrage, nur die blockierenden Dateien', async () => {
    write('[slug].txt', 'meins\n')
    write('s.txt', 'bleibt\n') // für git träfe das Muster [slug].txt auch s.txt
    write('b.txt', 'bleibt\n')
    write('neu.txt', 'meins\n')
    const a = { type: 'switch', wd: repo, branch: 'andere', local: 'discard' } as const
    confirmAnswer = false
    expect((await act(a)).cancelled).toBe(true)
    expect(read('[slug].txt')).toBe('meins\n')
    expect(read('neu.txt')).toBe('meins\n')
    confirmAnswer = true
    expect((await act(a)).ok).toBe(true)
    expect(branch()).toBe('andere')
    expect(read('[slug].txt')).toBe('anders\n')
    expect(read('neu.txt')).toBe('von andere\n')
    expect(status()).toBe(' M b.txt\n M s.txt\n')
  })

  it('Verwerfen: auch eine neu gestagte Datei, die es im Ziel gibt', async () => {
    write('neu.txt', 'meins\n')
    git(repo, 'add', 'neu.txt')
    const a = { type: 'switch', wd: repo, branch: 'andere' } as const
    expect((await act(a)).blocked).toBeDefined()
    expect((await act({ ...a, local: 'discard' })).ok).toBe(true)
    expect(read('neu.txt')).toBe('von andere\n')
  })

  it('neuer Branch mit Auschecken: blockiert legt ihn nicht an, smart schon', async () => {
    write('a.txt', own)
    const a = { type: 'create-branch', wd: repo, name: 'feat/x', from: 'andere', checkout: true } as const
    expect((await act(a)).blocked?.files).toEqual(['a.txt'])
    expect(git(repo, 'branch', '--list', 'feat/x')).toBe('')
    expect((await act({ ...a, local: 'smart' })).ok).toBe(true)
    expect(branch()).toBe('feat/x')
    expect(read('a.txt')).toMatch(/^EINS[^]*NEUN\n$/)
  })

  it('Claude arbeitet: die zweite Stufe fragt nur bei einer weiteren Session erneut', async () => {
    write('a.txt', own)
    busy = ['eins']
    const a = { type: 'switch', wd: repo, branch: 'andere' } as const
    expect((await act(a)).blocked).toBeDefined()
    expect(confirms).toHaveLength(1)
    busy = ['eins', 'zwei']
    confirmAnswer = false
    expect((await act({ ...a, local: 'smart' })).cancelled).toBe(true)
    expect(confirms).toHaveLength(2)
    busy = ['eins']
    expect((await act({ ...a, local: 'smart' })).ok).toBe(true)
    expect(confirms).toHaveLength(2)
  })
})

describe('Merge, Pull und Rebase mit offenen Änderungen', () => {
  const merge = { type: 'merge', source: 'andere', ff: false } as const

  it('Merge: blockiert, mit Autostash durch', async () => {
    write('a.txt', own)
    git(repo, 'add', 'a.txt') // gestaged nennt git die Dateien nicht eindeutig
    expect((await act({ ...merge, wd: repo })).blocked).toEqual({ files: ['a.txt'], untracked: [] })
    expect(await act({ ...merge, wd: repo, autostash: true })).toMatchObject({ ok: true })
    expect(read('a.txt')).toMatch(/^EINS[^]*NEUN\n$/)
    expect(stashes()).toEqual([])
  })

  it('Merge: Konflikt beim Zurückholen wird gemeldet, obwohl git Erfolg meldet', async () => {
    write('a.txt', 'MEINS\n')
    const r = await act({ ...merge, wd: repo, autostash: true })
    expect(r).toMatchObject({ ok: false, conflicts: true })
    expect(status()).toBe('UU a.txt\n')
    expect(stashes()).toHaveLength(1)
  })

  it('Merge mit Konflikt: die Änderungen kommen nach Abschluss oder Abbruch zurück', async () => {
    write('[slug].txt', 'haupt\n')
    git(repo, 'commit', '-q', '-am', 'haupt')
    for (const end of ['abort', 'continue'] as const) {
      write('a.txt', own)
      expect(await act({ ...merge, wd: repo, autostash: true })).toMatchObject({ conflicts: true })
      if (end === 'continue') await act({ type: 'resolve', wd: repo, path: '[slug].txt', side: 'theirs' })
      expect((await act({ type: `op-${end}`, wd: repo })).ok).toBe(true)
      expect(read('a.txt')).toMatch(/NEUN\n$/)
      git(repo, 'restore', 'a.txt')
    }
  })

  it('Pull und Pull mit Rebase; Worktree von einem Remote-Branch', async () => {
    const bare = join(root, 'remote.git')
    const other = join(root, 'anderswo')
    git(root, 'init', '-q', '--bare', '-b', 'main', bare)
    git(repo, 'remote', 'add', 'origin', bare)
    git(repo, 'push', '-q', '-u', 'origin', 'main', 'andere')
    git(root, 'clone', '-q', bare, other)
    const remoteCommit = (line: string): void => {
      writeFileSync(join(other, 'a.txt'), `${line}\n2\n3\n4\n5\n6\n7\n8\n9\n`)
      const id = ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false']
      git(other, ...id, 'commit', '-q', '-am', line)
      git(other, 'push', '-q')
    }
    remoteCommit('A')
    write('a.txt', own)
    expect((await act({ type: 'pull', wd: repo })).blocked?.files).toEqual(['a.txt'])
    expect(await act({ type: 'pull', wd: repo, autostash: true })).toMatchObject({ ok: true })
    expect(read('a.txt')).toMatch(/^A\n[^]*NEUN\n$/)

    git(repo, 'stash', '-q')
    write('b.txt', 'lokal\n')
    git(repo, 'commit', '-q', '-am', 'lokal')
    git(repo, 'stash', 'pop', '-q')
    remoteCommit('B')
    expect((await act({ type: 'pull-rebase', wd: repo })).blocked?.files).toEqual(['a.txt'])
    expect(await act({ type: 'pull-rebase', wd: repo, autostash: true })).toMatchObject({ ok: true })
    expect(read('a.txt')).toMatch(/^B\n[^]*NEUN\n$/)

    git(repo, 'branch', '-q', '-D', 'andere')
    const wt = await act({ type: 'add-worktree', branch: 'origin/andere', from: '', newBranch: false })
    expect(wt).toMatchObject({ ok: true, path: join(root, 'proj-andere') })
    expect(existsSync(join(wt.path!, 'neu.txt'))).toBe(true)
    expect(git(wt.path!, 'rev-parse', '--abbrev-ref', '@{u}').trim()).toBe('origin/andere')
  })
})

describe('Parser und Branch-Liste', () => {
  it('parseBlocked', () => {
    expect(parseBlocked('fatal: invalid reference: x\n')).toBeNull()
    const two = 'following files would be overwritten by checkout:\n'
    expect(
      parseBlocked(`error: Your local changes to the ${two}\tä b.txt\n\tc.ts\nPlease commit …\nAborting\n`),
    ).toEqual({ files: ['ä b.txt', 'c.ts'], untracked: [], vague: false })
    expect(
      parseBlocked(
        'error: cannot pull with rebase: You have unstaged changes.\nerror: Please commit or stash them.',
      ),
    ).toEqual({ files: [], untracked: [], vague: true })
  })

  it('parseRecent und parseStashes', () => {
    expect(
      parseRecent(
        'checkout: moving from b to a\ncommit: x\ncheckout: moving from a to b\ncheckout: moving from b to a',
      ),
    ).toEqual(['b', 'a'])
    const line = (msg: string): string => `h\x1f1700000000\x1f${msg}\n`
    const list = parseStashes(
      line('On feat/x: stellwerk-left-0a1b') +
        line('WIP on main: 123 stellwerk-left') +
        line('On (no branch): stellwerk-smart-ff'),
    )
    expect(list.map((s) => [s.branch, s.auto])).toEqual([
      ['feat/x', 'left'],
      ['main', null],
      [null, 'smart'],
    ])
  })

  it('branchSections: zuletzt zuerst und nicht doppelt, Suche über alle Wörter', () => {
    const o = {
      branches: ['main', 'feat/login', 'feat/blog'].map((name) => ({ name }) as GitBranch),
      remoteBranches: [{ name: 'origin/feat/login', remote: 'origin' } as GitRemoteBranch],
      recent: ['feat/blog', 'weg'],
    }
    const names = (q: string): [string, string[]][] =>
      branchSections(o, q).map((s) => [s.id, s.items.map((b) => b.name)])
    expect(names('')).toEqual([
      ['recent', ['feat/blog']],
      ['local', ['main', 'feat/login']],
      ['remote', ['origin/feat/login']],
    ])
    expect(names('LOG feat')).toEqual([
      ['local', ['feat/login', 'feat/blog']],
      ['remote', ['origin/feat/login']],
    ])
    expect(names('nix')).toEqual([])
  })
})
