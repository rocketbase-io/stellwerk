import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { importEntries } from '../src/main/files/import'

let root: string
let project: string
let outside: string
const bin = (): string => join(root, 'trash')
const trash = async (abs: string): Promise<void> => renameSync(abs, join(bin(), 'old'))

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'stellwerk-import-')))
  project = join(root, 'project')
  outside = join(root, 'outside')
  for (const d of [project, outside, bin(), join(outside, 'docs', 'sub')]) mkdirSync(d, { recursive: true })
  writeFileSync(join(outside, 'a.txt'), 'neu')
  writeFileSync(join(outside, 'docs', 'sub', 'b.txt'), 'b')
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

describe('Dateien aus dem Finder', () => {
  it('kopiert Dateien und ganze Ordner, das Original bleibt', async () => {
    const r = await importEntries(project, [join(outside, 'a.txt'), join(outside, 'docs')], null, trash)
    expect(r).toEqual({
      added: [
        { name: 'a.txt', isDir: false },
        { name: 'docs', isDir: true },
      ],
      exists: [],
    })
    expect(readFileSync(join(project, 'docs', 'sub', 'b.txt'), 'utf8')).toBe('b')
    expect(existsSync(join(outside, 'a.txt'))).toBe(true)
  })

  it('überschreibt nie von selbst: meldet Namen und kopiert dann gar nichts', async () => {
    writeFileSync(join(project, 'a.txt'), 'alt')
    const r = await importEntries(project, [join(outside, 'docs'), join(outside, 'a.txt')], null, trash)
    expect(r).toEqual({ added: [], exists: ['a.txt'] })
    expect(readdirSync(project)).toEqual(['a.txt'])
  })

  it('beide behalten: nächster freier Name', async () => {
    writeFileSync(join(project, 'a.txt'), 'alt')
    writeFileSync(join(project, 'a 2.txt'), 'auch alt')
    const r = await importEntries(project, [join(outside, 'a.txt')], 'both', trash)
    expect(r.added).toEqual([{ name: 'a 3.txt', isDir: false }])
    expect(readFileSync(join(project, 'a.txt'), 'utf8')).toBe('alt')
  })

  it('ersetzen: Altes in den Papierkorb, auch wenn die Quelle darin liegt', async () => {
    mkdirSync(join(project, 'a', 'a'), { recursive: true })
    writeFileSync(join(project, 'a', 'a', 'x'), 'x')
    await importEntries(project, [join(project, 'a', 'a')], 'replace', trash)
    expect(readdirSync(join(project, 'a'))).toEqual(['x'])
    expect(existsSync(join(bin(), 'old', 'a', 'x'))).toBe(true)
    expect(readdirSync(project)).toEqual(['a'])
  })

  it('ersetzt eine Datei nicht durch sich selbst', async () => {
    writeFileSync(join(project, 'a.txt'), 'alt')
    expect((await importEntries(project, [join(project, 'a.txt')], 'replace', trash)).added).toEqual([])
    expect(readFileSync(join(project, 'a.txt'), 'utf8')).toBe('alt')
    expect(readdirSync(bin())).toEqual([])
  })

  it('kopiert einen Ordner nicht in sich selbst und lässt nichts Halbes liegen', async () => {
    await expect(
      importEntries(join(outside, 'docs', 'sub'), [join(outside, 'docs')], null, trash),
    ).rejects.toThrow()
    writeFileSync(join(project, 'a.txt'), 'alt')
    const broken = async (): Promise<void> => Promise.reject(new Error('Papierkorb voll'))
    await expect(importEntries(project, [join(outside, 'a.txt')], 'replace', broken)).rejects.toThrow(
      'Papierkorb',
    )
    expect(readdirSync(project)).toEqual(['a.txt'])
    expect(readFileSync(join(project, 'a.txt'), 'utf8')).toBe('alt')
  })
})
