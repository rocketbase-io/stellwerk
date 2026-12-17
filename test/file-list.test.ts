import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { listFiles } from '../src/main/files/list'
import { ignoredMatcher } from '../src/renderer/src/editor/tree'

describe('listFiles mit .gitignore', () => {
  const root = mkdtempSync(join(tmpdir(), 'stellwerk-list-'))
  afterAll(() => rmSync(root, { recursive: true, force: true }))
  const put = (rel: string): void => {
    mkdirSync(join(root, rel, '..'), { recursive: true })
    writeFileSync(join(root, rel), 'x')
  }

  it('zeigt ignorierte Dateien und Ordner, aber keine schweren Ordner', async () => {
    execFileSync('git', ['init', '-q', root])
    writeFileSync(join(root, '.gitignore'), '.env\nlocal/\nnode_modules/\ndist/\n')
    for (const f of [
      'src/a.ts',
      '.env',
      'local/notes.md',
      'node_modules/x/index.js',
      'dist/app.js',
      'pkg/node_modules/y.js',
    ])
      put(f)
    const { files, ignored } = await listFiles(root)
    expect(files).toEqual(['.env', '.gitignore', 'local/notes.md', 'src/a.ts'])
    expect(ignored.sort()).toEqual(['.env', 'local/'])
  })
})

describe('ignoredMatcher', () => {
  it('erkennt Dateien, Ordner und alles darunter', () => {
    const is = ignoredMatcher(['.env', 'local/'])
    expect(is('.env')).toBe(true)
    expect(is('local')).toBe(true)
    expect(is('local/deep/notes.md')).toBe(true)
    expect(is('src/a.ts')).toBe(false)
    expect(is('localx/a')).toBe(false)
  })
})
