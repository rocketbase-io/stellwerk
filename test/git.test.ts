import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { AutoFetch, fetchRepo, isDue } from '../src/main/git/autofetch'
import { readGit } from '../src/main/inspect/git'

let root: string
const git = (cwd: string, ...args: string[]): string =>
  execFileSync(
    'git',
    ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'init.defaultBranch=main', ...args],
    {
      cwd,
      encoding: 'utf8',
    },
  )

beforeAll(() => {
  // Bewusst nicht weiter aufgelöst: unter Windows behält der Temp-Ordner so seine Kurznamen (`RUNNER~1`), während git
  // lange nennt – `readGit` muss beides als denselben Ordner erkennen.
  root = realpathSync(mkdtempSync(join(tmpdir(), 'stellwerk-git-')))
  const repo = join(root, 'repo')
  for (const d of [repo, join(root, 'plain')]) mkdirSync(d, { recursive: true })
  git(repo, 'init', '-q')
  git(repo, 'commit', '-q', '--allow-empty', '-m', 'init')
  git(repo, 'worktree', 'add', '-q', '-b', 'feature-x', join(root, 'wt-feature'))
  mkdirSync(join(repo, 'sub'))
})

afterAll(() => rmSync(root, { recursive: true, force: true }))

describe('readGit', () => {
  it('normales Repo: Branch, kein Worktree', async () => {
    expect(await readGit(join(root, 'repo'))).toEqual({ branch: 'main', worktree: null, ahead: 0, behind: 0 })
    expect(await readGit(join(root, 'repo', 'sub'))).toEqual({
      branch: 'main',
      worktree: null,
      ahead: 0,
      behind: 0,
    })
  })

  it('verknüpfter Worktree: Name des Worktree-Ordners', async () => {
    expect(await readGit(join(root, 'wt-feature'))).toEqual({
      branch: 'feature-x',
      worktree: 'wt-feature',
      ahead: 0,
      behind: 0,
    })
  })

  it('kein Repo: null', async () => {
    expect(await readGit(join(root, 'plain'))).toBeNull()
  })
})

describe('Abruf im Hintergrund', () => {
  it('holt neue Commits des Remotes und meldet den Rückstand, ohne den Arbeitsordner zu ändern', async () => {
    const [origin, mine, other] = ['origin.git', 'mine', 'other'].map((d) => join(root, d))
    git(root, 'clone', '-q', '--bare', join(root, 'repo'), origin)
    git(root, 'clone', '-q', origin, mine)
    git(root, 'clone', '-q', origin, other)
    git(other, 'commit', '-q', '--allow-empty', '-m', 'a')
    git(other, 'commit', '-q', '--allow-empty', '-m', 'b')
    git(other, 'push', '-q')
    git(mine, 'commit', '-q', '--allow-empty', '-m', 'c')
    const head = git(mine, 'rev-parse', 'HEAD')
    expect(await readGit(mine)).toMatchObject({ ahead: 1, behind: 0 })

    let fetched = 0
    let on = false
    const auto = new AutoFetch({
      enabled: () => on,
      dirs: () => ({ active: mine, all: [mine, join(root, 'plain')] }),
      onFetched: () => fetched++,
    })
    await auto.check()
    expect(fetched).toBe(0)
    on = true
    await auto.check()
    await auto.check()
    expect(fetched).toBe(1)
    expect(await readGit(mine)).toMatchObject({ ahead: 1, behind: 2 })
    expect(git(mine, 'rev-parse', 'HEAD')).toBe(head)
  })

  it('gleichzeitige Abrufe eines Repos scheitern nicht aneinander', async () => {
    const mine = join(root, 'mine')
    const all = await Promise.all([fetchRepo(mine, true, 20_000), fetchRepo(mine, false, 20_000)])
    expect(all.every((r) => r.ok)).toBe(true)
  })

  it('wartet nach Fehlschlägen länger, höchstens eine Stunde', () => {
    const min = 60_000
    expect(isDue(undefined, 5 * min, 0)).toBe(true)
    expect(isDue({ at: 0, fails: 0 }, 5 * min, 5 * min)).toBe(true)
    expect(isDue({ at: 0, fails: 2 }, 5 * min, 19 * min)).toBe(false)
    expect(isDue({ at: 0, fails: 9 }, 5 * min, 60 * min)).toBe(true)
  })
})
