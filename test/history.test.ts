import { describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { LocalHistory } from '../src/main/files/history'
import { isSafeRev, parseBlame } from '../src/main/inspect/git'

describe('Lokaler Verlauf', () => {
  it('merkt Stände neueste zuerst, ohne doppelte, und liest sie wieder', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'hist-'))
    try {
      const h = new LocalHistory(dir)
      await h.record('/p', 'a.ts', 'eins', 'save', 1000)
      await h.record('/p', 'a.ts', 'eins', 'save', 2000)
      await h.record('/p', 'a.ts', 'zwei', 'external', 3000)
      const list = await h.list('/p', 'a.ts')
      expect(list.map((v) => [v.time, v.reason])).toEqual([
        [3000, 'external'],
        [1000, 'save'],
      ])
      expect(await h.read('/p', 'a.ts', list[1].id)).toBe('eins')
      expect(await h.read('/p', 'a.ts', '../../etc/passwd')).toBeNull()
      expect(await h.list('/p', 'b.ts')).toEqual([])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('Git im Editor', () => {
  it('liest git blame --porcelain', () => {
    const a = 'a'.repeat(40)
    const b = 'b'.repeat(40)
    const out = [
      `${a} 1 1 2`,
      'author Marten',
      'author-time 1700000000',
      'summary feat: x',
      'filename f.ts',
      '\teins',
      `${a} 2 2`,
      '\tzwei',
      `${b} 5 3 1`,
      'author Claude',
      'author-time 1710000000',
      'summary fix: y',
      'filename f.ts',
      '\tdrei',
    ].join('\n')
    expect(parseBlame(out)).toEqual([
      { line: 1, hash: a, author: 'Marten', time: 1700000000000, summary: 'feat: x' },
      { line: 2, hash: a, author: 'Marten', time: 1700000000000, summary: 'feat: x' },
      { line: 3, hash: b, author: 'Claude', time: 1710000000000, summary: 'fix: y' },
    ])
  })

  it('lässt nur harmlose Revisionen durch', () => {
    expect(isSafeRev('origin/main')).toBe(true)
    expect(isSafeRev('HEAD~2')).toBe(true)
    expect(isSafeRev('--output=/tmp/x')).toBe(false)
    expect(isSafeRev('a..b')).toBe(false)
  })
})
