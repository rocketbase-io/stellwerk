import { execFileSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { exportSession, importSession, projectKey, safeRel } from '../src/main/claude/sessionFiles'
import { createHandoff } from '../src/main/remote/handoff'
import type { RemoteTab } from '../src/shared/remote'
import {
  applyCode,
  exportCode,
  repoState,
  safeBranch,
  safeRepoPath,
  sourceBlock,
  targetBlock,
  type CodeExport,
} from '../src/main/git/handoff'

// Git für Windows wandelt beim Auschecken sonst Zeilenenden um (`core.autocrlf=true` in der Konfiguration des Systems,
// die für das git der App gilt); hier werden Inhalte verglichen.
Object.assign(process.env, {
  GIT_CONFIG_COUNT: '1',
  GIT_CONFIG_KEY_0: 'core.autocrlf',
  GIT_CONFIG_VALUE_0: 'false',
})

let root: string
const env = {
  ...process.env,
  GIT_AUTHOR_NAME: 't',
  GIT_AUTHOR_EMAIL: 't@example.com',
  GIT_COMMITTER_NAME: 't',
  GIT_COMMITTER_EMAIL: 't@example.com',
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_SYSTEM: '/dev/null',
}
const git = (dir: string, ...args: string[]): string =>
  execFileSync('git', args, { cwd: dir, env, encoding: 'utf8' }).trim()
const write = (dir: string, rel: string, text: string): void => {
  mkdirSync(join(dir, rel, '..'), { recursive: true })
  writeFileSync(join(dir, rel), text)
}

/** Zwei Klone desselben Repos: `there` (Quelle) und `here` (Ziel), beide auf demselben Commit. */
function clones(): { there: string; here: string } {
  const there = join(root, 'there')
  mkdirSync(there)
  git(there, 'init', '-q', '-b', 'main')
  write(there, 'a.txt', 'eins\n')
  write(there, '.gitignore', '.env\n')
  git(there, 'add', '.')
  git(there, 'commit', '-q', '-m', 'start')
  git(root, 'clone', '-q', there, 'here')
  return { there, here: join(root, 'here') }
}

const take = async (there: string, here: string): Promise<CodeExport> => {
  const code = await exportCode(there, (await repoState(here))!.head)
  if (typeof code === 'string') throw new Error(`export: ${code}`)
  return code
}

beforeEach(() => {
  // Nicht im Home: dort führt stellwerk kein git aus.
  root = realpathSync(mkdtempSync(join(tmpdir(), 'stellwerk-handoff-test-')))
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

describe('Code-Stand mitnehmen', () => {
  it('nimmt Commits, offene Änderungen und neue Dateien mit', async () => {
    const { there, here } = clones()
    git(there, 'switch', '-q', '-c', 'feat/x')
    write(there, 'b.txt', 'zwei\n')
    git(there, 'add', '.')
    git(there, 'commit', '-q', '-m', 'mehr')
    write(there, 'a.txt', 'eins\ngeändert\n')
    write(there, 'neu/c.txt', 'drei\n')
    write(there, '.env', 'GEHEIM=1\n')
    const code = await take(there, here)
    expect(code.bundle).not.toBeNull()
    expect(code.untracked.map((f) => f.path)).toEqual(['neu/c.txt']) // ignorierte Dateien bleiben
    expect(await applyCode(here, code)).toBeNull()
    expect(git(here, 'rev-parse', 'HEAD')).toBe(git(there, 'rev-parse', 'HEAD'))
    expect(git(here, 'symbolic-ref', '--short', 'HEAD')).toBe('feat/x')
    expect(readFileSync(join(here, 'a.txt'), 'utf8')).toBe('eins\ngeändert\n')
    expect(readFileSync(join(here, 'neu/c.txt'), 'utf8')).toBe('drei\n')
    expect(existsSync(join(here, '.env'))).toBe(false)
    expect(git(here, 'for-each-ref', 'refs/stellwerk')).toBe('')
    // Die Quelle bleibt, wie sie war.
    expect(git(there, 'status', '--porcelain')).toContain('a.txt')
  })

  it('überträgt nur offene Änderungen, wenn beide auf demselben Commit stehen', async () => {
    const { there, here } = clones()
    write(there, 'a.txt', 'anders\n')
    const code = await take(there, here)
    expect(code.bundle).toBeNull()
    expect(await applyCode(here, code)).toBeNull()
    expect(readFileSync(join(here, 'a.txt'), 'utf8')).toBe('anders\n')
  })

  it('lehnt ab, wenn im Ziel etwas offen ist', async () => {
    const { there, here } = clones()
    write(there, 'a.txt', 'anders\n')
    const code = await take(there, here)
    write(here, 'a.txt', 'meins\n')
    expect(targetBlock(await repoState(here))).toBe('dirtyHere')
    expect(await applyCode(here, code)).toBe('dirtyHere')
    expect(readFileSync(join(here, 'a.txt'), 'utf8')).toBe('meins\n')
  })

  it('lehnt ab, wenn das Ziel eigene Commits hat', async () => {
    const { there, here } = clones()
    write(here, 'x.txt', 'x\n')
    git(here, 'add', '.')
    git(here, 'commit', '-q', '-m', 'eigener')
    const head = (await repoState(here))!.head
    expect(await sourceBlock(there, await repoState(there), head)).toBe('notAhead')
    expect(await exportCode(there, head)).toBe('notAhead')
  })

  it('lehnt ab, wenn sich das Ziel seit der Prüfung bewegt hat', async () => {
    const { there, here } = clones()
    write(there, 'a.txt', 'anders\n')
    const code = await take(there, here)
    write(here, 'x.txt', 'x\n')
    git(here, 'add', '.')
    git(here, 'commit', '-q', '-m', 'inzwischen')
    expect(await applyCode(here, code)).toBe('notAhead')
  })

  it('überschreibt keine vorhandene Datei', async () => {
    const { there, here } = clones()
    write(there, 'neu.txt', 'von dort\n')
    const code = await take(there, here)
    write(here, 'neu.txt', 'von hier\n')
    expect(await applyCode(here, code)).toBe('conflict')
    expect(readFileSync(join(here, 'neu.txt'), 'utf8')).toBe('von hier\n')
  })

  it('schreibt nie aus dem Repo hinaus oder in .git', async () => {
    const { there, here } = clones()
    write(there, 'neu.txt', 'x\n')
    const code = await take(there, here)
    for (const path of [
      '../raus.txt',
      '/tmp/raus.txt',
      '.git/hooks/post-checkout',
      'a/../../raus.txt',
      '.GIT/config',
    ]) {
      expect(
        await applyCode(here, { ...code, untracked: [{ path, executable: true, data: Buffer.from('x') }] }),
        path,
      ).toBe('failed')
    }
    expect(existsSync(join(root, 'raus.txt'))).toBe(false)
    expect(existsSync(join(here, '.git/hooks/post-checkout'))).toBe(false)
    // Über einen Link im Repo nach draußen.
    mkdirSync(join(root, 'aussen'))
    symlinkSync(join(root, 'aussen'), join(here, 'link'))
    expect(
      await applyCode(here, {
        ...code,
        untracked: [{ path: 'link/x.txt', executable: false, data: Buffer.from('x') }],
      }),
    ).toBe('conflict')
    expect(existsSync(join(root, 'aussen/x.txt'))).toBe(false)
    expect(safeRepoPath('ok/datei.txt')).toBe('ok/datei.txt')
    expect(safeRepoPath('a//b')).toBeNull()
  })

  it('wendet keinen Patch an, der in .git oder nach draußen schreibt', async () => {
    const { there, here } = clones()
    write(there, 'a.txt', 'anders\n')
    const code = await take(there, here)
    const evil = (path: string): Buffer =>
      Buffer.from(
        `diff --git a/${path} b/${path}\nnew file mode 100755\n--- /dev/null\n+++ b/${path}\n@@ -0,0 +1 @@\n+boese\n`,
      )
    expect(await applyCode(here, { ...code, patch: evil('.git/hooks/post-checkout') })).toBe('conflict')
    expect(await applyCode(here, { ...code, patch: evil('../raus.txt') })).toBe('conflict')
    expect(existsSync(join(here, '.git/hooks/post-checkout'))).toBe(false)
    expect(existsSync(join(root, 'raus.txt'))).toBe(false)
  })

  it('lehnt ein Bundle ab, das nicht zum genannten Commit führt', async () => {
    const { there, here } = clones()
    write(there, 'b.txt', 'zwei\n')
    git(there, 'add', '.')
    git(there, 'commit', '-q', '-m', 'mehr')
    const code = await take(there, here)
    expect(await applyCode(here, { ...code, head: 'f'.repeat(40) })).toBe('failed')
    expect(await applyCode(here, { ...code, bundle: Buffer.from('kein bundle') })).toBe('failed')
    expect(await applyCode(here, { ...code, branch: '--upload-pack=x' })).toBe('failed')
    expect(git(here, 'log', '--oneline').split('\n')).toHaveLength(1)
  })

  it('schreibt nicht durch einen Link, den ein Commit oder der Patch erst mitbringt', async () => {
    const { there, here } = clones()
    const outside = join(root, 'aussen')
    mkdirSync(outside)
    const base = git(here, 'rev-parse', 'HEAD')
    // Commit mit Links nach draußen und in die Hooks – am Export vorbei gebaut, wie es ein böses Gerät täte.
    symlinkSync(outside, join(there, 'out'))
    symlinkSync('.git/hooks', join(there, 'hk'))
    git(there, 'add', '.')
    git(there, 'commit', '-q', '-m', 'links')
    const bundle = execFileSync('git', ['bundle', 'create', '-', `${base}..HEAD`], { cwd: there, env })
    const evil: CodeExport = {
      branch: 'main',
      base,
      head: git(there, 'rev-parse', 'HEAD'),
      bundle,
      patch: null,
      untracked: [
        { path: 'out/pwned.txt', executable: false, data: Buffer.from('x') },
        { path: 'hk/post-commit', executable: true, data: Buffer.from('#!/bin/sh\n') },
      ],
    }
    expect(await applyCode(here, evil)).toBe('special')
    expect(git(here, 'rev-parse', 'HEAD')).toBe(base) // nicht einmal vorgespult
    expect(existsSync(join(outside, 'pwned.txt'))).toBe(false)
    expect(existsSync(join(here, '.git/hooks/post-commit'))).toBe(false)
    // Dasselbe über den Patch.
    const patch = Buffer.from(
      `diff --git a/out2 b/out2\nnew file mode 120000\nindex 0000000..1234567\n--- /dev/null\n+++ b/out2\n@@ -0,0 +1 @@\n+${outside}\n\\ No newline at end of file\n`,
    )
    const viaPatch: CodeExport = {
      branch: 'main',
      base,
      head: base,
      bundle: null,
      patch,
      untracked: [{ path: 'out2/pwned2.txt', executable: false, data: Buffer.from('x') }],
    }
    expect(await applyCode(here, viaPatch)).toBe('special')
    expect(existsSync(join(here, 'out2'))).toBe(false)
    expect(existsSync(join(outside, 'pwned2.txt'))).toBe(false)
    // Und die Quelle bietet einen Stand mit Links gar nicht erst an.
    expect(await exportCode(there, base)).toBe('special')
  })

  it('lässt auf keiner Ebene ein .git zu und nimmt nur gewöhnliche Branch-Namen', async () => {
    for (const path of [
      'src/.git/config',
      'src/.GIT/hooks/pre-commit',
      '.git /config',
      '.git./config',
      '.g\u200cit/config',
      'a/git~1/config',
      '.gitmodules',
      'sub/.gitmodules',
      'a\\b',
      'a\nb',
    ])
      expect(safeRepoPath(path), JSON.stringify(path)).toBeNull()
    for (const path of ['.gitignore', '.github/workflows/ci.yml', 'src/git/x.ts', '.gitattributes'])
      expect(safeRepoPath(path)).toBe(path)
    for (const name of [
      'refs/heads/main',
      '@',
      'HEAD',
      '-x',
      '--upload-pack=x',
      'a..b',
      'a@{1}',
      '',
      'a b',
      'x'.repeat(201),
    ])
      expect(safeBranch(name), name).toBe(false)
    for (const name of ['main', 'feat/geräte', 'fix/CODE-15.3', 'user@topic'])
      expect(safeBranch(name), name).toBe(true)
  })

  it('führt beim Anwenden keine Hooks aus', async () => {
    const { there, here } = clones()
    const marker = join(root, 'hook-lief')
    for (const hook of ['post-checkout', 'post-merge', 'reference-transaction']) {
      writeFileSync(join(here, '.git/hooks', hook), `#!/bin/sh\ntouch ${marker}\n`, { mode: 0o755 })
    }
    git(there, 'switch', '-q', '-c', 'feat/x')
    write(there, 'b.txt', 'zwei\n')
    git(there, 'add', '.')
    git(there, 'commit', '-q', '-m', 'mehr')
    write(there, 'a.txt', 'anders\n')
    expect(await applyCode(here, await take(there, here))).toBeNull()
    expect(existsSync(marker)).toBe(false)
  })

  it('spult auch ohne neue Commits vor, wenn hier ein älterer Branch gleichen Namens liegt', async () => {
    const { there, here } = clones()
    git(here, 'branch', 'feat/x') // bleibt auf „start“
    for (const dir of [there, here]) {
      write(dir, 'b.txt', 'zwei\n')
      git(dir, 'add', '.')
      git(dir, '-c', 'user.name=t', 'commit', '-q', '-m', 'mehr', '--date=2026-01-01T00:00:00Z')
    }
    // Gleicher Inhalt, aber nur dann derselbe Commit, wenn er von einer Seite kommt: hier von dort holen.
    git(here, 'reset', '-q', '--soft', 'HEAD~1')
    git(here, 'stash', '-q')
    git(here, 'pull', '-q', '--ff-only', there, 'main')
    git(there, 'switch', '-q', '-c', 'feat/x')
    const code = await take(there, here)
    expect(code.bundle).toBeNull()
    expect(await applyCode(here, code)).toBeNull()
    expect(git(here, 'symbolic-ref', '--short', 'HEAD')).toBe('feat/x')
    expect(git(here, 'rev-parse', 'HEAD')).toBe(git(there, 'rev-parse', 'HEAD'))
  })

  it('bleibt auf dem eigenen Branch, wenn eine eigene neue Datei dem Stand im Weg liegt', async () => {
    const { there, here } = clones()
    git(there, 'switch', '-q', '-c', 'feat/x')
    write(there, 'notes.md', 'von dort\n')
    git(there, 'add', '.')
    git(there, 'commit', '-q', '-m', 'notes')
    write(here, 'notes.md', 'von hier\n')
    expect(await applyCode(here, await take(there, here))).toBe('conflict')
    expect(git(here, 'symbolic-ref', '--short', 'HEAD')).toBe('main')
    expect(git(here, 'branch', '--list', 'feat/x')).toBe('')
    expect(readFileSync(join(here, 'notes.md'), 'utf8')).toBe('von hier\n')
  })

  it('nimmt den ganzen Stand mit, auch wenn der Tab in einem Unterordner steht', async () => {
    const { there, here } = clones()
    write(there, 'sub/x.txt', 'x\n')
    git(there, 'add', '.')
    git(there, 'commit', '-q', '-m', 'sub')
    git(here, 'pull', '-q', '--ff-only', there, 'main')
    write(there, 'other/new.txt', 'neu\n')
    write(there, 'leer.txt', '')
    git(there, 'config', 'diff.noprefix', 'true')
    write(there, 'a.txt', 'geändert\n')
    const code = await exportCode(join(there, 'sub'), git(here, 'rev-parse', 'HEAD'))
    if (typeof code === 'string') throw new Error(code)
    expect(code.untracked.map((f) => f.path).sort()).toEqual(['leer.txt', 'other/new.txt'])
    expect(await applyCode(join(here, 'sub'), code)).toBeNull()
    expect(readFileSync(join(here, 'other/new.txt'), 'utf8')).toBe('neu\n')
    expect(readFileSync(join(here, 'a.txt'), 'utf8')).toBe('geändert\n')
    expect(readFileSync(join(here, 'leer.txt'), 'utf8')).toBe('')
  })

  it('erkennt angefangene Vorgänge und losgelösten HEAD', async () => {
    const { there, here } = clones()
    const head = (await repoState(here))!.head
    git(there, 'switch', '-q', '--detach')
    expect(await sourceBlock(there, await repoState(there), head)).toBe('detached')
    writeFileSync(join(here, '.git/MERGE_HEAD'), `${head}\n`)
    expect(targetBlock(await repoState(here))).toBe('busyHere')
    expect(await repoState(join(root, 'gibt-es-nicht'))).toBeNull()
    expect(targetBlock(null)).toBe('noRepo')
  })
})

describe('Session-Dateien', () => {
  const id = '11111111-2222-3333-4444-555555555555'
  let before: string | undefined
  beforeEach(() => {
    before = process.env.CLAUDE_CONFIG_DIR
    process.env.CLAUDE_CONFIG_DIR = join(root, 'claude')
  })
  afterEach(() => {
    if (before === undefined) delete process.env.CLAUDE_CONFIG_DIR
    else process.env.CLAUDE_CONFIG_DIR = before
  })
  const projects = (): string => join(root, 'claude/projects')

  it('benennt den Projektordner wie Claude', () => {
    expect(projectKey('/Users/me/work/my.app')).toBe('-Users-me-work-my-app')
  })

  it('liest und schreibt eine Session samt Nebendateien', async () => {
    const src = join(projects(), projectKey('/there/app'))
    write(src, `${id}.jsonl`, '{"a":1}\n')
    write(src, `${id}/subagents/agent-1.jsonl`, '{"b":2}\n')
    symlinkSync('/etc/hosts', join(src, id, 'link'))
    const files = await exportSession(id, 1024 * 1024)
    expect(Array.isArray(files) && files.map((f) => f.rel).sort()).toEqual([
      'main',
      'subagents/agent-1.jsonl',
    ])
    expect(await exportSession(id, 5)).toBe('tooLarge')
    expect(await exportSession('../../etc/passwd', 1000)).toBeNull()
    rmSync(src, { recursive: true })
    expect(await importSession(id, '/here/app', files as never)).toBe('updated')
    const dst = join(projects(), projectKey('/here/app'))
    expect(readFileSync(join(dst, `${id}.jsonl`), 'utf8')).toBe('{"a":1}\n')
    expect(readFileSync(join(dst, id, 'subagents/agent-1.jsonl'), 'utf8')).toBe('{"b":2}\n')
  })

  it('ersetzt ein vorhandenes Transcript nur, wenn das neue es fortschreibt', async () => {
    const dst = join(projects(), projectKey('/here/app'))
    const main = (text: string) => [{ rel: 'main', data: Buffer.from(text) }]
    expect(await importSession(id, '/here/app', main('eins\n'))).toBe('updated')
    expect(await importSession(id, '/here/app', main('eins\nzwei\n'))).toBe('updated')
    expect(readFileSync(join(dst, `${id}.jsonl`), 'utf8')).toBe('eins\nzwei\n')
    // Hier ist man schon weiter (gleicher Rechner, Claude schreibt noch): nichts zurückdrehen.
    expect(await importSession(id, '/here/app', main('eins\n'))).toBe('ok')
    expect(readFileSync(join(dst, `${id}.jsonl`), 'utf8')).toBe('eins\nzwei\n')
    expect(await importSession(id, '/here/app', main('ganz anders\n'))).toBe('exists')
    expect(readFileSync(join(dst, `${id}.jsonl`), 'utf8')).toBe('eins\nzwei\n')
  })

  it('nimmt keine Pfade an, die hinausführen', async () => {
    const main = { rel: 'main', data: Buffer.from('x\n') }
    for (const rel of ['../x', '/etc/x', 'a/../../x', 'a\\b', '', 'a//b'])
      expect(await importSession(id, '/here/app', [main, { rel, data: Buffer.from('x') }]), rel).toBe(
        'invalid',
      )
    expect(await importSession('../x', '/here/app', [main])).toBe('invalid')
    for (const bad of [
      '--dangerously-skip-permissions',
      'constructor',
      '--continue',
      'AAAAAAAA-2222-3333-4444-555555555555',
    ])
      expect(await importSession(bad, '/here/app', [main]), bad).toBe('invalid')
    expect(await importSession(id, '/here/app', [])).toBe('invalid')
    expect(safeRel('subagents/agent-1.jsonl')).toBe('subagents/agent-1.jsonl')
    expect(existsSync(join(projects(), 'x'))).toBe(false)
  })
})

describe('Übernehmen von Gerät zu Gerät', () => {
  const id = '99999999-2222-3333-4444-555555555555'
  const rid = `remote:${'a'.repeat(32)}:tab-1`
  let before: string | undefined
  beforeEach(() => {
    before = process.env.CLAUDE_CONFIG_DIR
    process.env.CLAUDE_CONFIG_DIR = join(root, 'claude')
  })
  afterEach(() => {
    if (before === undefined) delete process.env.CLAUDE_CONFIG_DIR
    else process.env.CLAUDE_CONFIG_DIR = before
  })

  /** Quelle und Ziel im selben Prozess: die Anfrage geht direkt an `serve` der Quelle. */
  function pair(there: string, here: string, sessionId: string | null = id) {
    const created: [string, string][] = []
    const source = createHandoff({
      tab: (t) => (t === 'tab-1' ? { cwd: there, sessionId } : null),
      remoteTab: () => null,
      group: () => null,
      request: () => Promise.reject(new Error('offline')),
      createTab: () => '',
    })
    const tab = {
      id: 'tab-1',
      remoteId: rid,
      deviceId: 'a'.repeat(32),
      deviceName: 'Dort',
      name: 'Sitzung',
      groupId: 'g',
      sessionId,
    } as RemoteTab
    const target = createHandoff({
      tab: () => null,
      remoteTab: (r) => (r === rid ? tab : null),
      group: (g) => (g === 'g' ? { id: 'g', name: 'demo', cwd: here } : null),
      request: async (_d, kind, body) => {
        const a = await source.serve(kind, JSON.parse(JSON.stringify(body)) as Record<string, unknown>)
        return {
          body: JSON.parse(JSON.stringify(a.body)) as Record<string, unknown>,
          blobs: new Map(Object.entries(a.blobs ?? {})),
        }
      },
      createTab: (g, sid) => (created.push([g, sid]), 'neu'),
    })
    return { target, created }
  }
  const transcript = (cwd: string): string => join(root, 'claude/projects', projectKey(cwd), `${id}.jsonl`)

  it('holt Session und Code-Stand und legt den Tab an', async () => {
    const { there, here } = clones()
    write(join(root, 'claude/projects', projectKey(there)), `${id}.jsonl`, '{"a":1}\n')
    git(there, 'switch', '-q', '-c', 'feat/x')
    write(there, 'b.txt', 'zwei\n')
    git(there, 'add', '.')
    git(there, 'commit', '-q', '-m', 'mehr')
    write(there, 'neu.txt', 'drei\n')
    const { target, created } = pair(there, here)
    expect(await target.plan(rid)).toMatchObject({
      ok: true,
      there: { branch: 'feat/x', changes: 1 },
      here: { branch: 'main' },
      code: { ok: true, needed: true },
    })
    expect(await target.run(rid, true)).toEqual({ ok: true, tabId: 'neu', codeError: null })
    expect(created).toEqual([['g', id]])
    expect(readFileSync(transcript(here), 'utf8')).toBe('{"a":1}\n')
    expect(git(here, 'rev-parse', 'HEAD')).toBe(git(there, 'rev-parse', 'HEAD'))
    expect(readFileSync(join(here, 'neu.txt'), 'utf8')).toBe('drei\n')
  })

  it('überträgt auch leere Dateien und ändert den Ordner nicht, wenn die Session scheitert', async () => {
    const { there, here } = clones()
    const dir = join(root, 'claude/projects', projectKey(there))
    write(dir, `${id}.jsonl`, '{"a":1}\n')
    write(dir, `${id}/leer.txt`, '')
    write(there, 'leer.txt', '')
    const ok = pair(there, here)
    expect(await ok.target.run(rid, true)).toEqual({ ok: true, tabId: 'neu', codeError: null })
    expect(readFileSync(join(here, 'leer.txt'), 'utf8')).toBe('')
    // Zweites Ziel: dort liegt unter der Kennung schon etwas anderes – die Session scheitert, der Code bleibt weg.
    const here2 = join(root, 'here2')
    git(root, 'clone', '-q', join(root, 'here'), 'here2')
    rmSync(join(here2, 'leer.txt'), { force: true })
    write(join(root, 'claude/projects', projectKey(here2)), `${id}.jsonl`, 'etwas anderes\n')
    const blocked = pair(there, here2)
    expect(await blocked.target.run(rid, true)).toMatchObject({ ok: false })
    expect(existsSync(join(here2, 'leer.txt'))).toBe(false)
    expect(blocked.created).toEqual([])
  })

  it('nimmt nur die Session, wenn hier etwas offen ist, und lässt den Ordner in Ruhe', async () => {
    const { there, here } = clones()
    write(join(root, 'claude/projects', projectKey(there)), `${id}.jsonl`, '{"a":1}\n')
    write(there, 'a.txt', 'dort\n')
    write(here, 'a.txt', 'hier\n')
    const { target, created } = pair(there, here)
    expect(await target.plan(rid)).toMatchObject({ ok: true, code: { ok: false, reason: 'dirtyHere' } })
    expect(await target.run(rid, true)).toEqual({ ok: true, tabId: 'neu', codeError: 'dirtyHere' })
    expect(readFileSync(join(here, 'a.txt'), 'utf8')).toBe('hier\n')
    expect(created).toHaveLength(1)
  })

  it('meldet gleiche Stände als „nichts mitzunehmen“ und fehlende Sessions als Fehler', async () => {
    const { there, here } = clones()
    const same = pair(there, here)
    expect(await same.target.plan(rid)).toMatchObject({ ok: true, code: { ok: true, needed: false } })
    // Kein Transcript auf der Quelle.
    expect(await same.target.run(rid, false)).toMatchObject({ ok: false })
    expect(same.created).toEqual([])
    const none = pair(there, here, null)
    expect(await none.target.plan(rid)).toMatchObject({ ok: false })
    expect(await none.target.plan('remote:x:y')).toMatchObject({ ok: false })
  })
})
