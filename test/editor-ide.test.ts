import {
  lstatSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createEntry, decodeText, readTextFile, renameEntry, writeTextFile } from '../src/main/files/fs'
import { contentHash } from '../src/shared/textdiff'
import { findFileLinks, normalizePath, resolveLinkPath } from '../src/renderer/src/terminal/fileLinks'
import { replaceAllIn, replaceMatcher } from '../src/renderer/src/editor/replaceText'
import { buildTree, flattenTree, parentRow } from '../src/renderer/src/editor/tree'

let root: string

beforeAll(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'stellwerk-ide-')))
})
afterAll(() => rmSync(root, { recursive: true, force: true }))

describe('Lesen/Schreiben', () => {
  it('erkennt BOM und schreibt sie zurück', async () => {
    const f = join(root, 'bom.txt')
    writeFileSync(f, Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('hällo')]))
    const r = await readTextFile(f)
    expect(r).toMatchObject({ kind: 'text', content: 'hällo', bom: true, encoding: 'utf8' })
    if (r.kind !== 'text') return
    const w = await writeTextFile(f, 'neu', { expectedHash: r.hash, bom: true })
    expect(w.ok).toBe(true)
    expect([...readFileSync(f).subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf])
  })

  it('liest kein UTF-8 als latin1 (nur lesend)', () => {
    const d = decodeText(Buffer.from([0x47, 0x72, 0xfc, 0xdf, 0x65])) // „Grüße“ in Latin-1
    expect(d).toEqual({ content: 'Grüße', bom: false, encoding: 'latin1' })
  })

  it('schreibt nicht, wenn sich die Datei inzwischen geändert hat', async () => {
    const f = join(root, 'race.ts')
    writeFileSync(f, 'von mir')
    const r = await readTextFile(f)
    if (r.kind !== 'text') throw new Error('kein Text')
    writeFileSync(f, 'von Claude')
    const w = await writeTextFile(f, 'meins', { expectedHash: r.hash, bom: false })
    expect(w).toEqual({ ok: false, reason: 'conflict' })
    expect(readFileSync(f, 'utf8')).toBe('von Claude')
    // Bewusst überschreiben
    const forced = await writeTextFile(f, 'meins', { expectedHash: null, bom: false })
    expect(forced).toMatchObject({ ok: true, hash: contentHash('meins') })
  })

  it('schreibt über einen Symlink ins Ziel, der Link bleibt', async () => {
    const target = join(root, 'ziel.txt')
    const link = join(root, 'link.txt')
    writeFileSync(target, 'alt')
    symlinkSync(target, link)
    await writeTextFile(link, 'neu', { expectedHash: contentHash('alt'), bom: false })
    expect(lstatSync(link).isSymbolicLink()).toBe(true)
    expect(readFileSync(target, 'utf8')).toBe('neu')
  })

  it('legt an und benennt um, ohne zu überschreiben', async () => {
    await createEntry(join(root, 'neu/tief/a.ts'), 'file')
    await expect(createEntry(join(root, 'neu/tief/a.ts'), 'file')).rejects.toThrow(/already exists/)
    writeFileSync(join(root, 'b.ts'), 'b')
    await expect(renameEntry(join(root, 'b.ts'), join(root, 'neu/tief/a.ts'))).rejects.toThrow(
      /already exists/,
    )
    await renameEntry(join(root, 'b.ts'), join(root, 'neu/b.ts'))
    expect(readFileSync(join(root, 'neu/b.ts'), 'utf8')).toBe('b')
  })
})

describe('Datei-Links im Terminal', () => {
  it('findet Pfade mit Zeile/Spalte in verschiedenen Formen', () => {
    const links = findFileLinks(
      '⏺ Update(src/main/index.ts) · siehe ./a/b.tsx:12:4 und x.ts#L5-9 und c.ts(3,7)',
    )
    expect(links.map((l) => [l.path, l.line, l.col])).toEqual([
      ['src/main/index.ts', 0, 0],
      ['./a/b.tsx', 12, 4],
      ['x.ts', 5, 0],
      ['c.ts', 3, 7],
    ])
  })

  it('ignoriert URLs', () => {
    expect(findFileLinks('https://example.com/a/b.html')).toEqual([])
  })

  it('löst relativ zum Tab-Ordner und zum Projekt auf', () => {
    const files = new Set(['src/a.ts', 'pkg/x/y.ts'])
    const ctx = { cwd: '/p/pkg/x', root: '/p', home: '/h', files }
    expect(resolveLinkPath('y.ts', ctx)).toBe('pkg/x/y.ts')
    expect(resolveLinkPath('src/a.ts', ctx)).toBe('src/a.ts')
    expect(resolveLinkPath('/p/src/a.ts', ctx)).toBe('src/a.ts')
    expect(resolveLinkPath('../../src/a.ts', ctx)).toBe('src/a.ts')
    expect(resolveLinkPath('/anders/src/a.ts', ctx)).toBeNull()
    expect(resolveLinkPath('fehlt.ts', ctx)).toBeNull()
    expect(normalizePath('/a/./b/../c')).toBe('/a/c')
  })
})

describe('Ersetzen', () => {
  const o = { query: 'foo', caseSensitive: false, wholeWord: false, regex: false }
  it('ersetzt wörtlich ohne Regex ($ ohne Bedeutung)', () => {
    expect(replaceAllIn('Foo foo', replaceMatcher(o)!, '$1', false)).toEqual({ text: '$1 $1', count: 2 })
  })
  it('ersetzt mit Gruppen bei Regex', () => {
    const re = replaceMatcher({ ...o, query: '(\\w+)@(\\w+)', regex: true })!
    expect(replaceAllIn('a@b c@d', re, '$2@$1', true)).toEqual({ text: 'b@a d@c', count: 2 })
  })
  it('ganzes Wort', () => {
    const re = replaceMatcher({ ...o, wholeWord: true, caseSensitive: true })!
    expect(replaceAllIn('foo food foo', re, 'x', false).text).toBe('x food x')
  })
})

describe('Baum', () => {
  it('zeigt leere Ordner und nur aufgeklappte Ebenen', () => {
    const t = buildTree(['src/a.ts', 'README.md'], ['leer'])
    expect(flattenTree(t, new Set()).map((r) => r.path)).toEqual(['leer', 'src', 'README.md'])
    expect(flattenTree(t, new Set(['src'])).map((r) => `${r.depth}:${r.path}`)).toEqual([
      '0:leer',
      '0:src',
      '1:src/a.ts',
      '0:README.md',
    ])
  })

  it('fasst einzelne Ordnerketten zusammen, Pakete mit Punkt', () => {
    const t = buildTree([
      'apps/backend/src/main/java/io/rb/fkc/config/A.java',
      'apps/backend/src/main/java/io/rb/fkc/domain/B.java',
      'apps/backend/pom.xml',
    ])
    const open = new Set([
      'apps/backend',
      'apps/backend/src/main/java',
      'apps/backend/src/main/java/io/rb/fkc',
    ])
    const rows = flattenTree(t, open, true)
    expect(rows.map((r) => `${r.depth}:${r.name}`)).toEqual([
      '0:apps/backend',
      '1:src/main/java',
      '2:io.rb.fkc',
      '3:config',
      '3:domain',
      '1:pom.xml',
    ])
    expect(rows[2].path).toBe('apps/backend/src/main/java/io/rb/fkc')
    expect(parentRow(rows, 'apps/backend/src/main/java/io/rb/fkc')).toBe('apps/backend/src/main/java')
    expect(flattenTree(t, new Set()).map((r) => r.name)).toEqual(['apps'])
  })
})
