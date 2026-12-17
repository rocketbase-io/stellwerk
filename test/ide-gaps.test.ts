import { mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { checkProject, findConfigs, parseJsonc, parseTsc } from '../src/main/files/check'
import { searchFiles } from '../src/main/files/search'
import { expandGlobs } from '../src/shared/globs'
import { applyTextEdits, editSteps, globMatches } from '../src/renderer/src/editor/lsp/textEdits'
import { renderMarkdown, resolveRelative, splitFrontMatter } from '../src/renderer/src/editor/markdown'

function project(files: Record<string, string>): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'sw-ide-')))
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true })
    writeFileSync(join(root, path), text)
  }
  return root
}
const edit = (l1: number, c1: number, l2: number, c2: number, newText: string) => ({
  range: { start: { line: l1, character: c1 }, end: { line: l2, character: c2 } },
  newText,
})

describe('Änderungen eines Sprachservers', () => {
  it('beziehen sich alle auf den Text davor, auch unsortiert und mit CRLF', () => {
    expect(applyTextEdits('abc\r\ndef\r\n', [edit(1, 0, 1, 3, 'X'), edit(0, 1, 0, 2, 'YY')])).toBe(
      'aYYc\r\nX\r\n',
    )
  })

  it('Einfügungen an derselben Stelle behalten ihre Reihenfolge', () => {
    expect(applyTextEdits('x', [edit(0, 0, 0, 0, 'a'), edit(0, 0, 0, 0, 'b')])).toBe('abx')
  })

  it('Positionen hinter Zeilen- oder Textende landen am Ende', () => {
    expect(applyTextEdits('a\nb', [edit(0, 99, 0, 99, '!'), edit(9, 0, 9, 0, '\nc')])).toBe('a!\nb\nc')
    expect(applyTextEdits('', [edit(0, 0, 0, 0, 'neu')])).toBe('neu')
  })

  it('behält Anlegen, Umbenennen und Text in ihrer Reihenfolge', () => {
    const steps = editSteps({
      changes: { 'file:///ignoriert': [] },
      documentChanges: [
        { kind: 'create', uri: 'file:///b' },
        { textDocument: { uri: 'file:///b', version: null }, edits: [edit(0, 0, 0, 0, 'x')] },
        { kind: 'rename', oldUri: 'file:///a', newUri: 'file:///c' },
      ],
    })
    expect(steps.map((s) => s.kind)).toEqual(['create', 'text', 'rename'])
    expect(editSteps({ changes: { 'file:///a': [edit(0, 0, 0, 0, '')] } })).toHaveLength(1)
  })

  it('Dateimuster der Server', () => {
    expect(globMatches('**/*.{ts,tsx}', '/p/src/a.tsx')).toBe(true)
    expect(globMatches('**/*.{ts,tsx}', '/p/src/a.js')).toBe(false)
    expect(globMatches('**', '/p/src')).toBe(true)
  })
})

describe('Projektprüfung', () => {
  it('liest tsconfig mit Kommentaren und Komma am Ende', () => {
    expect(parseJsonc('{ // x\n "a": "http://x", /* y */ "b": [1, 2,], }')).toEqual({
      a: 'http://x',
      b: [1, 2],
    })
    expect(parseJsonc('kaputt')).toBeNull()
  })

  it('folgt Verweislisten und überspringt die leere Wurzel', () => {
    const root = project({
      'tsconfig.json':
        '{ "files": [], "references": [{ "path": "./tsconfig.app.json" }, { "path": "lib" }] }',
      'tsconfig.app.json': '{}',
      'lib/tsconfig.json': '{}',
    })
    expect(findConfigs(root, ['tsconfig.json', 'tsconfig.app.json', 'lib/tsconfig.json']).sort()).toEqual([
      join(root, 'lib/tsconfig.json'),
      join(root, 'tsconfig.app.json'),
    ])
  })

  it('liest Meldungen samt Folgezeilen und lässt Dateien außerhalb weg', () => {
    const out = [
      "src/a.ts(3,7): error TS2322: Type 'string' is not assignable.",
      "  Type 'x' is nested.",
      '../../other/b.ts(1,1): error TS1005: x',
      'error TS18003: No inputs were found.',
    ].join('\n')
    expect(parseTsc(out, '/p/web', '/p')).toEqual([
      {
        path: 'web/src/a.ts',
        line: 3,
        col: 7,
        severity: 'error',
        message: "Type 'string' is not assignable.\n  Type 'x' is nested.",
        source: 'TS2322',
      },
    ])
  })

  it('findet Fehler in geschlossenen Dateien mit dem TypeScript des Projekts', async () => {
    const root = project({
      'tsconfig.json': '{ "compilerOptions": { "strict": true, "types": [] }, "include": ["src"] }',
      'src/a.ts': 'export const a: number = 1\n',
      'src/b.ts': "import { a } from './a'\nexport const b: string = a\n",
    })
    symlinkSync(join(__dirname, '../node_modules'), join(root, 'node_modules'))
    const cache = mkdtempSync(join(tmpdir(), 'sw-check-'))
    const first = await checkProject(root, cache)
    expect(first.state).toBe('ok')
    expect(first.problems).toMatchObject([{ path: 'src/b.ts', line: 2, source: 'TS2322' }])
    writeFileSync(join(root, 'src/b.ts'), "import { a } from './a'\nexport const b: number = a\n")
    expect((await checkProject(root, cache)).problems).toEqual([])
  }, 60_000)

  it('ohne TypeScript nichts zu tun', async () => {
    const root = project({ 'a.txt': 'x' })
    expect(await checkProject(root, root)).toEqual({ state: 'none', problems: [] })
  })
})

describe('Dateifilter der Suche', () => {
  it('Muster gelten in jeder Tiefe, Pfade ab dem Projektordner', () => {
    expect(expandGlobs('*.ts, src/')).toEqual(['**/*.ts', '**/*.ts/**', '**/src/**'])
    expect(expandGlobs('apps/web, /lib')).toEqual(['apps/web', 'apps/web/**', 'lib', 'lib/**'])
    expect(expandGlobs(' , /')).toEqual([])
  })

  it('schränkt die Suche ein, ohne .gitignore aufzuheben', async () => {
    const root = project({
      '.gitignore': 'node_modules\n',
      'src/a.ts': 'Treffer\n',
      'src/a.spec.ts': 'Treffer\n',
      'src/a.css': 'Treffer\n',
      'test/b.ts': 'Treffer\n',
      'src/node_modules/c.ts': 'Treffer\n',
    })
    execFileSync('git', ['init', '-q'], { cwd: root })
    const find = async (include: string, exclude: string): Promise<string[]> => {
      const o = { query: 'treffer', caseSensitive: false, wholeWord: false, regex: false }
      const r = await searchFiles(root, { ...o, include, exclude })
      expect(r.error).toBeNull()
      return r.hits.map((h) => h.file).sort()
    }
    expect(await find('', '')).toEqual(['src/a.css', 'src/a.spec.ts', 'src/a.ts', 'test/b.ts'])
    expect(await find('*.ts', '')).toEqual(['src/a.spec.ts', 'src/a.ts', 'test/b.ts'])
    expect(await find('src', '*.spec.ts')).toEqual(['src/a.css', 'src/a.ts'])
    expect(await find('', 'test/, *.css')).toEqual(['src/a.spec.ts', 'src/a.ts'])
  })

  it('filtert auch ohne git-Repo', async () => {
    const root = project({ 'a.ts': 'Treffer\n', 'b.css': 'Treffer\n' })
    const o = { query: 'Treffer', caseSensitive: true, wholeWord: false, regex: false }
    expect((await searchFiles(root, { ...o, include: '*.ts' })).hits.map((h) => h.file)).toEqual(['a.ts'])
  })
})

describe('Markdown-Vorschau', () => {
  it('Überschriften mit eindeutigen Sprungmarken, Code maskiert', () => {
    const html = renderMarkdown('# Über `uns`\n\n# Über uns\n\n```ts\nconst a = "<b>"\n```')
    expect(html).toContain('<h1 id="md-über-uns">Über <code>uns</code></h1>')
    expect(html).toContain('id="md-über-uns-1"')
    expect(html).toContain('<pre data-lang="ts"><code>const a = &quot;&lt;b&gt;&quot;</code></pre>')
  })

  it('YAML-Kopf wird ein eigener Block', () => {
    expect(splitFrontMatter('---\na: 1\n---\n# T')).toEqual({ front: 'a: 1', body: '# T' })
    expect(splitFrontMatter('Text\n\n---\n').front).toBeNull()
  })

  it('löst Verweise relativ zur Datei auf, nie aus dem Projekt hinaus', () => {
    expect(resolveRelative('docs/a.md', '../img/x%20y.png#l')).toBe('img/x y.png')
    expect(resolveRelative('docs/a.md', '/README.md')).toBe('README.md')
    expect(resolveRelative('a.md', '../../etc/passwd')).toBeNull()
    expect(resolveRelative('a.md', 'https://x.y/z.png')).toBeNull()
  })
})
