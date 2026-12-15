import { execFileSync } from 'node:child_process'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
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
  root = realpathSync(mkdtempSync(join(tmpdir(), 'stellwerk-git-')))
  const repo = join(root, 'repo')
  execFileSync('mkdir', ['-p', repo, join(root, 'plain')])
  git(repo, 'init', '-q')
  git(repo, 'commit', '-q', '--allow-empty', '-m', 'init')
  git(repo, 'worktree', 'add', '-q', '-b', 'feature-x', join(root, 'wt-feature'))
  execFileSync('mkdir', ['-p', join(repo, 'sub')])
})

afterAll(() => rmSync(root, { recursive: true, force: true }))

describe('readGit', () => {
  it('normales Repo: Branch, kein Worktree', async () => {
    expect(await readGit(join(root, 'repo'))).toEqual({ branch: 'main', worktree: null })
    expect(await readGit(join(root, 'repo', 'sub'))).toEqual({ branch: 'main', worktree: null })
  })

  it('verknüpfter Worktree: Name des Worktree-Ordners', async () => {
    expect(await readGit(join(root, 'wt-feature'))).toEqual({ branch: 'feature-x', worktree: 'wt-feature' })
  })

  it('kein Repo: null', async () => {
    expect(await readGit(join(root, 'plain'))).toBeNull()
  })
})
