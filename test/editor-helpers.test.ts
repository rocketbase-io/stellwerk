import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { contentHash, firstChangedLine, lineChanges, minimalEdit } from '../src/shared/textdiff'
import { editorConfigFor, matchGlob, parseEditorConfig, toEditorConfig } from '../src/main/files/editorconfig'

const apply = (old: string, e: { start: number; end: number; text: string }): string =>
  old.slice(0, e.start) + e.text + old.slice(e.end)

describe('contentHash', () => {
  it('ist stabil und unterscheidet kleine Änderungen', () => {
    expect(contentHash('hallo')).toBe(contentHash('hallo'))
    expect(contentHash('hallo')).toMatch(/^[0-9a-f]{16}$/)
    expect(contentHash('hallo')).not.toBe(contentHash('hallp'))
    expect(contentHash('')).not.toBe(contentHash('\n'))
    expect(contentHash('ab')).not.toBe(contentHash('ba'))
  })
})

describe('minimalEdit', () => {
  const cases: [string, string][] = [
    ['', ''],
    ['', 'neu'],
    ['alt', ''],
    ['abc', 'abcd'],
    ['abc', 'xabc'],
    ['abcabc', 'abc'],
    ['a\r\nb', 'a\nb'],
    ['a\nb', 'a\r\nb'],
    ['a\r\nb', 'a\r\r\nb'],
    ['x😀y', 'x😁y'],
    ['😀', '😀😀'],
    ['eins\nzwei\ndrei', 'eins\nZWEI\ndrei'],
  ]
  it('ergibt angewendet den neuen Text', () => {
    for (const [a, b] of cases) {
      const e = minimalEdit(a, b)
      if (a === b) expect(e).toBeNull()
      else expect(apply(a, e!)).toBe(b)
    }
  })
  it('schneidet Präfix und Suffix ab', () => {
    expect(minimalEdit('abc', 'abcd')).toEqual({ start: 3, end: 3, text: 'd' })
    expect(minimalEdit('eins\nzwei', 'eins\nZwei')).toEqual({ start: 5, end: 6, text: 'Z' })
  })
  it('zerschneidet keine Surrogatpaare', () => {
    // 😀 = D83D DE00, 😁 = D83D DE01 – gemeinsames High-Surrogate darf nicht im Präfix bleiben
    const e = minimalEdit('x😀y', 'x😁y')!
    expect(e).toEqual({ start: 1, end: 3, text: '😁' })
    // gemeinsames Low-Surrogate darf nicht im Suffix bleiben
    const f = minimalEdit('😀', '🨀')!
    expect(f).toEqual({ start: 0, end: 2, text: '🨀' })
  })
  it('zerschneidet kein \\r\\n', () => {
    const e = minimalEdit('a\r\nb', 'a\r\r\nb')!
    expect(e.start).toBeLessThanOrEqual(1)
    expect(apply('a\r\nb', e)).toBe('a\r\r\nb')
    const g = minimalEdit('a\rb', 'a\r\nb')!
    expect(g.start).toBe(1) // \r gehört mit in die Ersetzung
  })
})

describe('lineChanges', () => {
  const L = (s: string): string[] => (s === '' ? [] : s.split('\n'))
  it('gleich → leer', () => {
    expect(lineChanges(L('a\nb'), L('a\nb'))).toEqual([])
    expect(lineChanges([], [])).toEqual([])
  })
  it('Einfügen am Ende und am Anfang', () => {
    expect(lineChanges(L('a\nb'), L('a\nb\nc\nd'))).toEqual([{ kind: 'added', start: 3, end: 4 }])
    expect(lineChanges(L('a'), L('x\na'))).toEqual([{ kind: 'added', start: 1, end: 1 }])
    expect(lineChanges([], L('a\nb'))).toEqual([{ kind: 'added', start: 1, end: 2 }])
  })
  it('Löschen: Marker nach der Zeile davor (0 = vor der ersten)', () => {
    expect(lineChanges(L('a\nb\nc'), L('a\nc'))).toEqual([{ kind: 'deleted', start: 1, end: 1 }])
    expect(lineChanges(L('a\nb'), L('b'))).toEqual([{ kind: 'deleted', start: 0, end: 0 }])
    expect(lineChanges(L('a\nb'), [])).toEqual([{ kind: 'deleted', start: 0, end: 0 }])
  })
  it('Ändern mit Überhang', () => {
    expect(lineChanges(L('a\nb\nc'), L('a\nB\nc'))).toEqual([{ kind: 'modified', start: 2, end: 2 }])
    expect(lineChanges(L('a\nb\nc'), L('a\nB\nB2\nB3\nc'))).toEqual([
      { kind: 'modified', start: 2, end: 2 },
      { kind: 'added', start: 3, end: 4 },
    ])
    expect(lineChanges(L('a\nb\nb2\nb3\nc'), L('a\nB\nc'))).toEqual([
      { kind: 'modified', start: 2, end: 2 },
      { kind: 'deleted', start: 2, end: 2 },
    ])
  })
  it('mehrere Blöcke', () => {
    const a = L('1\n2\n3\n4\n5\n6\n7\n8')
    const b = L('1\nX\n3\n4\n4b\n5\n7\n8')
    expect(lineChanges(a, b)).toEqual([
      { kind: 'modified', start: 2, end: 2 },
      { kind: 'added', start: 5, end: 5 },
      { kind: 'deleted', start: 6, end: 6 },
    ])
  })
  it('große oder teure Diffs → null', () => {
    const big = Array.from({ length: 20001 }, (_, i) => `z${i}`)
    expect(lineChanges(big, ['x'])).toBeNull()
    const a = Array.from({ length: 3000 }, (_, i) => `a${i}`)
    const b = Array.from({ length: 3000 }, (_, i) => `b${i}`)
    expect(lineChanges(a, b)).toBeNull()
    // viele Zeilen, aber kleiner Diff → schnell
    const c = Array.from({ length: 19000 }, (_, i) => `c${i}`)
    const d = [...c]
    d[5000] = 'neu'
    d.splice(12000, 3)
    expect(lineChanges(c, d)).toEqual([
      { kind: 'modified', start: 5001, end: 5001 },
      { kind: 'deleted', start: 12000, end: 12000 },
    ])
  })
  it('stimmt mit einer zufälligen Bearbeitung überein (Zeilenzahl)', () => {
    let seed = 7
    const rnd = (n: number): number => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff
      return seed % n
    }
    for (let round = 0; round < 50; round++) {
      const a = Array.from({ length: 30 }, () => String(rnd(5)))
      const b = a.filter(() => rnd(4) !== 0).map((x) => (rnd(5) === 0 ? 'neu' : x))
      const ch = lineChanges(a, b)!
      // jede neue Zeile ist höchstens einmal markiert, Marker liegen in der neuen Datei
      const seen = new Set<number>()
      for (const c of ch) {
        expect(c.start).toBeGreaterThanOrEqual(c.kind === 'deleted' ? 0 : 1)
        expect(c.end).toBeLessThanOrEqual(b.length)
        if (c.kind === 'deleted') continue
        for (let l = c.start; l <= c.end; l++) {
          expect(seen.has(l)).toBe(false)
          seen.add(l)
        }
      }
    }
  })
})

describe('firstChangedLine', () => {
  it('liefert die erste geänderte Zeile im neuen Text', () => {
    expect(firstChangedLine('a\nb\nc', 'a\nb\nc')).toBeNull()
    expect(firstChangedLine('a\nb\nc', 'a\nB\nc')).toBe(2)
    expect(firstChangedLine('a\nb', 'a\nb\nc')).toBe(2) // Einfügen beginnt am \n nach b
    expect(firstChangedLine('a\nb\n', 'a\nb\nc')).toBe(3)
    expect(firstChangedLine('', 'x')).toBe(1)
  })
})

describe('editorconfig: Parser und Globs', () => {
  it('parst Abschnitte, root und Kommentare', () => {
    const f = parseEditorConfig(
      'root = TRUE\n# Kommentar\n; auch\n[*]\nIndent_Style = Space\nindent_size=2\n\n[*.md]\ntrim_trailing_whitespace = false\n',
    )
    expect(f.root).toBe(true)
    expect(f.sections).toEqual([
      { glob: '*', props: { indent_style: 'space', indent_size: '2' } },
      { glob: '*.md', props: { trim_trailing_whitespace: 'false' } },
    ])
  })
  it('Globs', () => {
    expect(matchGlob('*', 'a.ts')).toBe(true)
    expect(matchGlob('*', 'src/deep/a.ts')).toBe(true)
    expect(matchGlob('*.ts', 'src/a.ts')).toBe(true)
    expect(matchGlob('*.ts', 'src/a.tsx')).toBe(false)
    expect(matchGlob('*.{js,ts}', 'x/a.js')).toBe(true)
    expect(matchGlob('{package.json,.travis.yml}', 'package.json')).toBe(true)
    expect(matchGlob('lib/**.js', 'lib/a/b.js')).toBe(true)
    expect(matchGlob('lib/*.js', 'lib/a/b.js')).toBe(false)
    expect(matchGlob('lib/*.js', 'x/lib/a.js')).toBe(false) // mit `/` relativ zum Ordner
    expect(matchGlob('/lib/*.js', 'lib/a.js')).toBe(true)
    expect(matchGlob('src/**/*.ts', 'src/a.ts')).toBe(true)
    expect(matchGlob('a?.txt', 'ab.txt')).toBe(true)
    expect(matchGlob('[ab].txt', 'b.txt')).toBe(true)
    expect(matchGlob('[!ab].txt', 'b.txt')).toBe(false)
    expect(matchGlob('file{1..3}.txt', 'file2.txt')).toBe(true)
    expect(matchGlob('file{1..3}.txt', 'file4.txt')).toBe(false)
    expect(matchGlob('Makefile', 'sub/Makefile')).toBe(true)
    expect(matchGlob('a.b', 'axb')).toBe(false)
  })
  it('Werte und unset', () => {
    expect(toEditorConfig({ indent_style: 'tab', indent_size: 'tab', tab_width: '4' })).toEqual({
      indentStyle: 'tab',
      indentSize: 4,
      tabWidth: 4,
    })
    expect(toEditorConfig({ indent_size: '2', end_of_line: 'crlf', insert_final_newline: 'true' })).toEqual({
      indentSize: 2,
      tabWidth: 2,
      endOfLine: 'crlf',
      insertFinalNewline: true,
    })
    expect(toEditorConfig({ indent_size: 'unset', charset: 'utf-8' })).toEqual({ charset: 'utf-8' })
  })
})

describe('editorConfigFor', () => {
  let base: string
  let root: string
  beforeAll(() => {
    base = realpathSync(mkdtempSync(join(tmpdir(), 'stellwerk-ec-')))
    root = join(base, 'proj')
    mkdirSync(join(root, 'src/deep'), { recursive: true })
    mkdirSync(join(root, 'other'), { recursive: true })
    // darüber: darf nie gelesen werden
    writeFileSync(join(base, '.editorconfig'), '[*]\ncharset = latin1\nend_of_line = crlf\n')
    writeFileSync(
      join(root, '.editorconfig'),
      '[*]\nindent_style = space\nindent_size = 2\ninsert_final_newline = true\n[*.md]\ntrim_trailing_whitespace = false\n[src/**.go]\nindent_style = tab\n',
    )
    writeFileSync(
      join(root, 'src/.editorconfig'),
      '[*.ts]\nindent_size = 4\n[deep/*]\ninsert_final_newline = unset\n',
    )
    writeFileSync(join(root, 'other/.editorconfig'), 'root = true\n[*]\nindent_size = 8\n')
  })
  afterAll(() => rmSync(base, { recursive: true, force: true }))

  it('liest aufwärts bis zum Projektordner, nähere Dateien gewinnen', async () => {
    expect(await editorConfigFor(root, 'a.js')).toEqual({
      indentStyle: 'space',
      indentSize: 2,
      tabWidth: 2,
      insertFinalNewline: true,
    })
    expect(await editorConfigFor(root, 'src/x.ts')).toMatchObject({ indentSize: 4, tabWidth: 4 })
    expect(await editorConfigFor(root, 'README.md')).toMatchObject({ trimTrailingWhitespace: false })
    expect(await editorConfigFor(root, 'src/deep/a.go')).toEqual({
      indentStyle: 'tab',
      indentSize: 2,
      tabWidth: 2,
    })
  })
  it('stoppt bei root = true und geht nie über den Projektordner hinaus', async () => {
    expect(await editorConfigFor(root, 'other/a.js')).toEqual({ indentSize: 8, tabWidth: 8 })
    const r = await editorConfigFor(root, 'a.js')
    expect(r.charset).toBeUndefined()
    expect(r.endOfLine).toBeUndefined()
    expect(await editorConfigFor(root, '../x.js')).toEqual({})
  })
  it('ohne .editorconfig → leer', async () => {
    const empty = join(base, 'leer')
    mkdirSync(empty, { recursive: true })
    expect(await editorConfigFor(empty, 'a.ts')).toEqual({})
  })
})

// Monarch-Grammatiken mit Monacos eigenem Compiler/Lexer prüfen (beide laufen ohne DOM).
const MONACO = '../node_modules/monaco-editor/esm/vs/'
const MONARCH = `${MONACO}editor/standalone/common/monarch/`

// languages.ts gehört zum Renderer-Projekt (tsconfig.web) – hier nur zur Laufzeit laden, ohne Typprüfung
// (ein statischer Import zöge die Datei in tsconfig.node → TS6307).
interface LanguagesModule {
  EXTRA_ASSOCIATIONS: { id: string; firstLine?: string }[]
  EXTRA_LANGUAGES: { def: { id: string }; language: unknown }[]
  tomlLanguage: unknown
  makefileLanguage: unknown
  registerExtraLanguages(m: unknown): void
}
const LANGUAGES = '../src/renderer/src/editor/languages.ts'
/** `fresh` hängt eine Query an → eigener Modulzustand (registerExtraLanguages läuft nur einmal je Modul). */
const loadLanguages = (fresh = ''): Promise<LanguagesModule> => import(/* @vite-ignore */ LANGUAGES + fresh)

type Tok = { offset: number; type: string }

async function tokenizer(id: string, lang: unknown): Promise<(lines: string[]) => Tok[][]> {
  const { compile } = await import(/* @vite-ignore */ `${MONARCH}monarchCompile.js`)
  const { MonarchTokenizer } = await import(/* @vite-ignore */ `${MONARCH}monarchLexer.js`)
  const config = {
    getValue: () => 20000,
    onDidChangeConfiguration: () => ({ dispose() {} }),
  }
  const t = new MonarchTokenizer({}, {}, id, compile(id, lang), config)
  return (lines) => {
    let state = t.getInitialState()
    return lines.map((line) => {
      const r = t.tokenize(line, true, state)
      state = r.endState
      return r.tokens.map((k: Tok) => ({ offset: k.offset, type: k.type }))
    })
  }
}

/** Token-Typ an Position `col` einer Zeile. */
const at = (toks: Tok[], col: number): string => {
  let type = ''
  for (const t of toks) if (t.offset <= col) type = t.type
  return type
}

describe('languages', () => {
  it('Grammatiken kompilieren und färben', async () => {
    const { tomlLanguage, makefileLanguage, EXTRA_LANGUAGES } = await loadLanguages()
    const toml = await tokenizer('toml', tomlLanguage)
    const [table, arr, kv, ml, , date, num] = toml([
      '[server.http]',
      '[[bin]]',
      'name = "x" # Kommentar',
      's = """eins',
      'zwei"""',
      'd = 1979-05-27T07:32:00Z',
      'n = 0x1F',
    ])
    expect(at(table, 1)).toBe('type.toml')
    expect(at(arr, 2)).toBe('type.toml')
    expect(at(kv, 0)).toBe('key.toml')
    expect(at(kv, 5)).toBe('delimiter.toml')
    expect(at(kv, 7)).toBe('string.toml')
    expect(at(kv, 12)).toBe('comment.toml')
    expect(at(ml, 5)).toBe('string.toml')
    expect(at(date, 6)).toBe('number.date.toml')
    expect(at(num, 5)).toBe('number.toml')

    const make = await tokenizer('makefile', makefileLanguage)
    const [cmt, assign, phony, target, recipe, after, cond] = make([
      '# Kommentar',
      'CC := gcc',
      '.PHONY: all',
      'all: main.o',
      '\t@$(CC) -o $@ $(wildcard *.o)',
      'X = 1',
      'ifeq ($(X),1)',
    ])
    expect(at(cmt, 0)).toBe('comment.makefile')
    expect(at(assign, 0)).toBe('key.makefile')
    expect(at(assign, 3)).toBe('delimiter.makefile')
    expect(at(phony, 0)).toBe('keyword.makefile')
    expect(at(target, 0)).toBe('type.makefile')
    expect(at(recipe, 1)).toBe('keyword.makefile') // @ vor dem Befehl
    expect(at(recipe, 2)).toBe('variable.predefined.makefile')
    expect(at(recipe, 4)).toBe('variable.predefined.makefile') // CC
    expect(at(recipe, 11)).toBe('variable.predefined.makefile') // $@
    expect(at(recipe, 16)).toBe('keyword.makefile') // wildcard
    expect(at(after, 0)).toBe('key.makefile') // Rezept endet mit der Zeile ohne Tab
    expect(at(cond, 0)).toBe('keyword.makefile')

    for (const { def, language } of EXTRA_LANGUAGES) {
      const tok = await tokenizer(def.id, language)
      expect(() => tok(['# x', 'a = b', '!foo/*.log', ''])).not.toThrow()
    }
  })

  it('registriert nur bekannte ids und neue Sprachen samt Grammatik', async () => {
    const { registerExtraLanguages, EXTRA_ASSOCIATIONS } = await loadLanguages()
    const calls: string[] = []
    const fake = {
      languages: {
        getLanguages: () =>
          ['shell', 'ini', 'dockerfile', 'json', 'html', 'javascript', 'typescript'].map((id) => ({ id })),
        register: (d: { id: string }) => calls.push(`register:${d.id}`),
        setMonarchTokensProvider: (id: string) => calls.push(`tokens:${id}`),
        setLanguageConfiguration: (id: string) => calls.push(`conf:${id}`),
      },
    }
    registerExtraLanguages(fake as never)
    expect(calls).toContain('register:shell')
    expect(calls).not.toContain('register:kotlin') // im Fake unbekannt
    expect(calls).toContain('tokens:toml')
    expect(calls).toContain('conf:makefile')
    expect(calls).toContain('register:ignore')
    // Shebang-Erkennung
    const sh = EXTRA_ASSOCIATIONS.find((a) => a.id === 'shell')!
    const re = new RegExp(sh.firstLine!)
    expect(re.test('#!/bin/zsh')).toBe(true)
    expect(re.test('#!/usr/bin/env bash')).toBe(true)
    expect(re.test('#!/usr/bin/env node')).toBe(false)
  })
})

// Erkennung über Monacos echte Registry (ohne DOM): `languages.register` = `ModesRegistry.registerLanguage`,
// LanguagesRegistry führt gleiche ids zusammen. Eingebaute Einträge gespiegelt aus monaco-editor 0.58
// (esm/vs/languages/definitions/*/register.js, languages/features/json/register.js).
const BUILTIN = [
  { id: 'shell', extensions: ['.sh', '.bash'] },
  {
    id: 'ini',
    extensions: ['.ini', '.properties', '.gitconfig'],
    filenames: ['config', '.gitattributes', '.gitconfig', '.editorconfig'],
  },
  { id: 'dockerfile', extensions: ['.dockerfile'], filenames: ['Dockerfile'] },
  { id: 'json', extensions: ['.json', '.bowerrc', '.jshintrc', '.jscsrc', '.eslintrc', '.babelrc', '.har'] },
  { id: 'html', extensions: ['.html', '.htm'] },
  { id: 'javascript', extensions: ['.js', '.es6', '.jsx', '.mjs', '.cjs'], firstLine: '^#!.*\\bnode' },
  { id: 'typescript', extensions: ['.ts', '.tsx', '.cts', '.mts'] },
  { id: 'kotlin', extensions: ['.kt', '.kts'] },
]

describe('languages: Erkennung über Monacos Registry', () => {
  it('Dateiname, Muster, Endung und erste Zeile', async () => {
    const { ModesRegistry } = await import(
      /* @vite-ignore */ `${MONACO}editor/common/languages/modesRegistry.js`
    )
    const { LanguagesRegistry } = await import(
      /* @vite-ignore */ `${MONACO}editor/common/services/languagesRegistry.js`
    )
    const { URI } = await import(/* @vite-ignore */ `${MONACO}base/common/uri.js`)
    for (const d of BUILTIN) ModesRegistry.registerLanguage(d)
    const reg = new LanguagesRegistry()
    const calls: unknown[] = []
    const fake = {
      languages: {
        getLanguages: () => BUILTIN,
        register: (d: unknown) => {
          calls.push(d)
          ModesRegistry.registerLanguage(d)
        },
        setMonarchTokensProvider: () => {},
        setLanguageConfiguration: () => {},
      },
    }
    // `registered` ist im Test davor schon gesetzt → frisches Modul
    ;(await loadLanguages('?frisch')).registerExtraLanguages(fake)
    expect(calls.length).toBeGreaterThan(0)
    const guess = (path: string, first?: string): string =>
      reg.guessLanguageIdByFilepathOrFirstLine(URI.file(path), first)[0]
    expect(guess('/x/Makefile')).toBe('makefile')
    expect(guess('/x/GNUmakefile')).toBe('makefile')
    expect(guess('/x/rules.mk')).toBe('makefile')
    expect(guess('/x/Cargo.toml')).toBe('toml')
    expect(guess('/x/Cargo.lock')).toBe('toml')
    expect(guess('/x/.gitignore')).toBe('ignore')
    expect(guess('/x/.zshrc')).toBe('shell')
    expect(guess('/x/a.zsh')).toBe('shell')
    expect(guess('/x/run', '#!/bin/zsh')).toBe('shell')
    expect(guess('/x/run', '#!/usr/bin/env node')).toBe('javascript')
    expect(guess('/x/.env')).toBe('ini')
    expect(guess('/x/.env.local')).toBe('ini')
    expect(guess('/x/.npmrc')).toBe('ini')
    expect(guess('/x/Dockerfile')).toBe('dockerfile')
    expect(guess('/x/Dockerfile.dev')).toBe('dockerfile')
    expect(guess('/x/Containerfile')).toBe('dockerfile')
    expect(guess('/x/tsconfig.base.json')).toBe('json')
    expect(guess('/x/.prettierrc')).toBe('json')
    expect(guess('/x/a.jsonc')).toBe('json')
    expect(guess('/x/App.vue')).toBe('html')
    // Bestehendes bleibt erhalten (Merge, kein Ersetzen)
    expect(guess('/x/a.sh')).toBe('shell')
    expect(guess('/x/a.json')).toBe('json')
    expect(guess('/x/a.ts')).toBe('typescript')
    reg.dispose()
  })
})

describe('Zeilen auf den letzten Commit zurücksetzen', () => {
  it('setzt nur die Blöcke in der Auswahl zurück', async () => {
    const { revertLines, diffBlocks } = await import('../src/shared/textdiff')
    const head = ['a', 'b', 'c', 'd', 'e'].join('\n')
    const now = ['a', 'B', 'c', 'd2', 'x', 'e'].join('\n')
    expect(diffBlocks(head.split('\n'), now.split('\n'))).toEqual([
      { oldStart: 1, oldEnd: 2, newStart: 1, newEnd: 2 },
      { oldStart: 3, oldEnd: 4, newStart: 3, newEnd: 5 },
    ])
    // Zeile 2 (B) zurück, der zweite Block bleibt
    expect(revertLines(head, now, 2, 2)).toBe(['a', 'b', 'c', 'd2', 'x', 'e'].join('\n'))
    // Zeilen 4–5 zurück
    expect(revertLines(head, now, 5, 5)).toBe(['a', 'B', 'c', 'd', 'e'].join('\n'))
    // Zeile ohne Änderung: nichts zu tun
    expect(revertLines(head, now, 1, 1)).toBeNull()
    // Gelöschte Zeile wiederherstellen (Cursor direkt an der Lücke)
    expect(revertLines('a\nb\nc', 'a\nc', 2, 2)).toBe('a\nb\nc')
  })
})
