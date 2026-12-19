import { describe, expect, it } from 'vitest'
import { changeSections, checkedOf, listRows } from '../src/renderer/src/git/changesModel'
import type { GitChange } from '../src/shared/types'

const c = (area: GitChange['area'], kind: GitChange['kind'], path: string): GitChange => ({
  area,
  kind,
  path,
  origPath: null,
})

describe('Abschnitte der Änderungsliste', () => {
  const changes = [
    c('staged', 'M', 'a.ts'),
    c('unstaged', 'M', 'a.ts'),
    c('unstaged', 'D', 'b.ts'),
    c('staged', 'A', 'neu.ts'),
    c('untracked', 'U', 'neu2.ts'),
    c('conflict', '!', 'k.ts'),
  ]

  it('mit Häkchen: jede Datei einmal, neue bleiben beim Anhaken unter „Neu“', () => {
    const out = changeSections(changes, 'check').map((s) => [
      s.id,
      s.entries.map((e) => `${e.path}:${e.checked}:${e.change.area}`),
    ])
    expect(out).toEqual([
      ['conflict', ['k.ts:off:conflict']],
      ['changes', ['a.ts:mixed:unstaged', 'b.ts:off:unstaged']],
      ['new', ['neu.ts:on:staged', 'neu2.ts:off:untracked']],
    ])
  })

  it('getrennt: wie git sie kennt, leere Abschnitte fehlen', () => {
    expect(changeSections(changes, 'staging').map((s) => s.id)).toEqual([
      'conflict',
      'staged',
      'unstaged',
      'untracked',
    ])
    expect(changeSections([c('unstaged', 'M', 'a')], 'staging').map((s) => s.id)).toEqual(['unstaged'])
  })

  it('Häkchen einer Gruppe', () => {
    const [, known, fresh] = changeSections(changes, 'check')
    expect(checkedOf(known.entries)).toBe('mixed')
    expect(checkedOf(fresh.entries)).toBe('mixed')
    expect(checkedOf(fresh.entries.slice(0, 1))).toBe('on')
    expect(checkedOf(fresh.entries.slice(1))).toBe('off')
  })
})

describe('Zeilen der Änderungsliste', () => {
  const paths = ['src/z/App.tsx', 'apps/web/src/b.ts', 'apps/web/package.json', 'CLAUDE.md']
  const show = (by: { module: boolean; dir: boolean }, shut: string[] = []): string[] =>
    listRows(paths, { ...by, modules: ['', 'apps/web'], root: 'repo' }, new Set(shut)).map(
      (r) => `${r.depth}:${r.kind === 'file' ? r.path : `${r.kind} ${r.name}(${r.files.length})`}`,
    )

  it('ohne Gruppen nach Dateinamen', () => {
    expect(show({ module: false, dir: false })).toEqual([
      '0:src/z/App.tsx',
      '0:apps/web/src/b.ts',
      '0:CLAUDE.md',
      '0:apps/web/package.json',
    ])
  })

  it('Module und Ordner zusammen, das tiefste Modul gewinnt', () => {
    expect(show({ module: true, dir: true })).toEqual([
      '0:module repo(2)',
      '1:dir src/z(1)',
      '2:src/z/App.tsx',
      '1:CLAUDE.md',
      '0:module web(2)',
      '1:dir src(1)',
      '2:apps/web/src/b.ts',
      '1:apps/web/package.json',
    ])
    expect(show({ module: true, dir: true }, ['m:', 'd:apps/web/src'])).toEqual([
      '0:module repo(2)',
      '0:module web(2)',
      '1:dir src(1)',
      '1:apps/web/package.json',
    ])
  })

  it('nur Module: Dateien als Liste darunter', () => {
    expect(show({ module: true, dir: false })).toHaveLength(6)
  })
})
