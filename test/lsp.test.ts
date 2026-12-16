import { describe, expect, it } from 'vitest'
import { latestMilestone, parseJavaRelease, pickJava } from '../src/main/lsp/jdtls'
import { encodeMessage, MessageReader } from '../src/main/lsp/rpc'

describe('jdtls', () => {
  it('liest die Java-Version aus release', () => {
    expect(parseJavaRelease('IMPLEMENTOR="x"\nJAVA_VERSION="25.0.1"\n')).toBe(25)
    expect(parseJavaRelease('JAVA_VERSION="1.8.0_402"')).toBe(8)
    expect(parseJavaRelease('nix')).toBeNull()
  })

  it('nimmt das neueste JDK ab 21', () => {
    expect(pickJava([{ home: 'a', version: 17 }])).toBeNull()
    expect(
      pickJava([
        { home: 'a', version: 21 },
        { home: 'b', version: 25 },
        { home: 'c', version: 25 },
      ])?.home,
    ).toBe('b')
  })

  it('findet den höchsten Meilenstein', () => {
    const html = '<a href="milestones/1.9.0/">1.9.0</a><a href="milestones/1.64.0/">x</a><a href="milestones/1.63.0">'
    expect(latestMilestone(html)).toBe('1.64.0')
    expect(latestMilestone('')).toBeNull()
  })
})

describe('JSON-RPC', () => {
  it('setzt Nachrichten aus Bruchstücken zusammen (auch mit Umlauten)', () => {
    const got: unknown[] = []
    const r = new MessageReader((m) => got.push(m))
    const a = encodeMessage({ id: 1, result: 'Grüße' })
    const b = encodeMessage({ method: 'x' })
    const all = Buffer.concat([a, b])
    r.push(all.subarray(0, 10))
    r.push(all.subarray(10, a.length + 3))
    expect(got).toEqual([{ id: 1, result: 'Grüße' }])
    r.push(all.subarray(a.length + 3))
    expect(got).toEqual([{ id: 1, result: 'Grüße' }, { method: 'x' }])
  })
})

describe('Git-Änderungen als Baum', () => {
  it('gruppiert nach Ordnern, fasst Ketten zusammen und zählt Dateien', async () => {
    const { changeRows } = await import('../src/renderer/src/git/util')
    const paths = ['apps/backend/sql/a.sql', 'apps/backend/sql/b.sql', 'apps/backend/docs/x.md', '.sdkmanrc']
    const rows = changeRows(paths, 'tree', new Set())
    expect(rows.map((r) => `${r.depth}:${r.kind === 'dir' ? `${r.name}(${r.files.length})` : r.path}`)).toEqual([
      '0:apps/backend(3)',
      '1:docs(1)',
      '2:apps/backend/docs/x.md',
      '1:sql(2)',
      '2:apps/backend/sql/a.sql',
      '2:apps/backend/sql/b.sql',
      '0:.sdkmanrc',
    ])
    expect(changeRows(paths, 'tree', new Set(['apps/backend'])).map((r) => r.path)).toEqual([
      'apps/backend',
      '.sdkmanrc',
    ])
    expect(changeRows(paths, 'flat', new Set()).map((r) => r.path)[0]).toBe('.sdkmanrc')
  })
})
