import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { resolveInside } from '../src/main/files/guard'
import { looksBinary, readTextFile, writeTextFile } from '../src/main/files/fs'
import { detectManager, parseScripts } from '../src/main/files/scripts'
import { buildMatcher, clipLine, parseGitGrep, parseRgJson } from '../src/main/files/search'
import { classify } from '../src/main/files/watch'
import { markFromXY, parseStatusMarks } from '../src/main/inspect/git'
import { buildTree, dirMarks } from '../src/renderer/src/editor/tree'
import { fuzzyFilter, fuzzyMatch } from '../src/renderer/src/editor/fuzzy'

let root: string
let outside: string

beforeAll(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'stellwerk-files-')))
  outside = realpathSync(mkdtempSync(join(tmpdir(), 'stellwerk-out-')))
  mkdirSync(join(root, 'src'))
  writeFileSync(join(root, 'src/a.ts'), 'export const a = 1\n')
  writeFileSync(join(outside, 'secret.txt'), 'geheim')
  symlinkSync(outside, join(root, 'link'))
})

afterAll(() => {
  rmSync(root, { recursive: true, force: true })
  rmSync(outside, { recursive: true, force: true })
})

describe('resolveInside', () => {
  it('erlaubt Pfade im Projekt, auch neue Dateien', () => {
    expect(resolveInside(root, 'src/a.ts')).toBe(join(root, 'src/a.ts'))
    expect(resolveInside(root, 'src/neu/b.ts')).toBe(join(root, 'src/neu/b.ts'))
  })
  it('verbietet Ausbrüche über .. und absolute Pfade', () => {
    expect(() => resolveInside(root, '../x')).toThrow()
    expect(() => resolveInside(root, 'src/../../x')).toThrow()
    expect(() => resolveInside(root, '/etc/passwd')).toThrow()
  })
  it('verbietet Ausbrüche über Symlinks', () => {
    expect(() => resolveInside(root, 'link/secret.txt')).toThrow()
  })
})

describe('Dateien lesen/schreiben', () => {
  it('erkennt Binärdateien', () => {
    expect(looksBinary(new Uint8Array([65, 0, 66]))).toBe(true)
    expect(looksBinary(new TextEncoder().encode('hallo'))).toBe(false)
  })
  it('schreibt atomar und liest Text', async () => {
    const f = join(root, 'src/w.txt')
    await writeTextFile(f, 'eins\nzwei')
    const r = await readTextFile(f)
    expect(r.kind).toBe('text')
    if (r.kind === 'text') expect(r.content).toBe('eins\nzwei')
    expect((await readTextFile(join(root, 'nope'))).kind).toBe('missing')
  })
})

describe('Scripts', () => {
  it('erkennt den Paketmanager', () => {
    expect(detectManager((f) => f === 'pnpm-lock.yaml')).toBe('pnpm')
    expect(detectManager((f) => f === 'yarn.lock')).toBe('yarn')
    expect(detectManager((f) => f === 'bun.lockb')).toBe('bun')
    expect(detectManager(() => false)).toBe('npm')
    expect(detectManager(() => false, 'pnpm@9.1.0')).toBe('pnpm')
  })
  it('liest Scripts aus package.json', () => {
    expect(parseScripts({ scripts: { dev: 'vite', bad: 1 } })).toEqual([{ name: 'dev', command: 'vite' }])
    expect(parseScripts({})).toEqual([])
  })
})

describe('Suche', () => {
  it('wertet rg --json aus (Byte-Offsets → Zeichen)', () => {
    const line = JSON.stringify({
      type: 'match',
      data: {
        path: { text: 'src/ü.ts' },
        lines: { text: 'const ü = foo\n' },
        line_number: 3,
        submatches: [{ match: { text: 'foo' }, start: 11, end: 14 }],
      },
    })
    const [hit] = parseRgJson(`{"type":"begin"}\n${line}\n`)
    expect(hit).toMatchObject({ file: 'src/ü.ts', line: 3, text: 'const ü = foo' })
    expect(hit.text.slice(hit.start, hit.end)).toBe('foo')
  })
  it('wertet git grep -z aus', () => {
    const m = buildMatcher({ query: 'foo', caseSensitive: false, wholeWord: false, regex: false })!
    const [hit] = parseGitGrep('a.txt\x002\x00  bar FOO\n', m)
    expect(hit).toMatchObject({ file: 'a.txt', line: 2 })
    expect(hit.text.slice(hit.start, hit.end)).toBe('FOO')
  })
  it('kürzt lange Zeilen um den Treffer', () => {
    const text = 'x'.repeat(500) + 'TREFFER' + 'y'.repeat(500)
    const c = clipLine(text, 500, 507)
    expect(c.text.length).toBeLessThan(260)
    expect(c.text.slice(c.start, c.end)).toBe('TREFFER')
  })
  it('ungültige Regex → null', () => {
    expect(buildMatcher({ query: '(', caseSensitive: false, wholeWord: false, regex: true })).toBeNull()
  })
})

describe('Watcher', () => {
  it('ordnet Pfade ein', () => {
    expect(classify('src/a.ts')).toBe('file')
    expect(classify('.git/index')).toBe('git')
    expect(classify('.git/objects/ab/cd')).toBe('ignore')
    expect(classify('node_modules/x/index.js')).toBe('ignore')
    expect(classify('src/.a.ts.stellwerk-12-34.tmp')).toBe('ignore')
  })
})

describe('Git-Markierungen', () => {
  it('liest XY-Codes', () => {
    expect(markFromXY('??')).toBe('U')
    expect(markFromXY(' M')).toBe('M')
    expect(markFromXY('A ')).toBe('A')
    expect(markFromXY(' D')).toBe('D')
    expect(markFromXY('UU')).toBe('C')
    expect(markFromXY('R ')).toBe('R')
  })
  it('macht Pfade relativ zum Projektordner (Unterordner eines Repos)', () => {
    const out = [' M app/src/a.ts', '?? app/neu.ts', ' M other/x.ts', 'R  app/b.ts', 'app/alt.ts', ''].join(
      '\0',
    )
    expect(parseStatusMarks('/repo', '/repo/app', out)).toEqual({
      'src/a.ts': 'M',
      'neu.ts': 'U',
      'b.ts': 'R',
    })
  })
})

describe('Baum', () => {
  it('baut Ordner vor Dateien, sortiert', () => {
    const t = buildTree(['b.ts', 'src/z.ts', 'src/lib/a.ts', 'A.md'])
    expect(t.dirs.map((d) => d.name)).toEqual(['src'])
    expect(t.files).toEqual(['A.md', 'b.ts'])
    expect(t.dirs[0].dirs[0].path).toBe('src/lib')
    expect(t.dirs[0].files).toEqual(['src/z.ts'])
  })
  it('vererbt die stärkste Markierung an Ordner', () => {
    const m = dirMarks({ 'src/a/x.ts': 'U', 'src/b.ts': 'M' })
    expect(m.get('src')).toBe('M')
    expect(m.get('src/a')).toBe('U')
  })
})

describe('Fuzzy', () => {
  it('findet Zeichen in Reihenfolge', () => {
    expect(fuzzyMatch('tbm', 'src/main/TabManager.ts')).not.toBeNull()
    expect(fuzzyMatch('xyz', 'src/main/TabManager.ts')).toBeNull()
  })
  it('bevorzugt Treffer im Dateinamen', () => {
    const r = fuzzyFilter('state', ['src/state/index.ts', 'src/editor/state.ts', 'docs/statement.md'])
    expect(r[0].path).toBe('src/editor/state.ts')
  })
})
