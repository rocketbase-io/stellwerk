import { describe, expect, it } from 'vitest'
import { CSV_COLUMNS, exportName, exportRows, timeCsv, timeJson } from '../src/shared/timeExport'
import type { TimeBlock } from '../src/shared/types'

const at = (day: number, h: number, m = 0): number => new Date(2026, 11, day, h, m).getTime()

const block = (patch: Partial<TimeBlock>): TimeBlock => ({
  id: 's:1',
  groupId: 'g1',
  sessionId: 's',
  kind: 'build',
  topic: 'CODE-15',
  start: at(1, 9),
  end: at(1, 10, 30),
  agentMs: 45 * 60_000,
  title: 'Export bauen',
  description: 'Zeile eins\nZeile zwei',
  source: 'claude',
  commits: [{ hash: 'abc', subject: 'feat: Export', at: at(1, 10) }],
  files: 3,
  prompts: 4,
  open: false,
  transcript: true,
  ...patch,
})

const name = (id: string): string => (id === 'g1' ? 'stellwerk' : 'Kunde; "A"')

describe('Export der Zeiten', () => {
  it('nimmt Blöcke, die im Zeitraum beginnen, in zeitlicher Folge', () => {
    const blocks = [
      block({ id: 'late', start: at(3, 9), end: at(3, 10) }),
      block({ id: 'before', start: at(1, 8) - 3_600_000 * 24, end: at(1, 9) }),
      block({ id: 'first', start: at(1, 9), end: at(1, 10) }),
      block({ id: 'next', start: at(8, 0), end: at(8, 1) }),
    ]
    const rows = exportRows(blocks, name, at(1, 0), at(8, 0))
    expect(rows.map((r) => r.id)).toEqual(['first', 'late'])
    expect(rows[0].project).toBe('stellwerk')
    expect(rows[0].commits).toEqual(['feat: Export'])
  })

  it('schreibt CSV mit Kopfzeile, Dauer und geschützten Texten', () => {
    const rows = exportRows([block({ groupId: 'g2', title: '=SUM(A1)' })], name, at(1, 0), at(2, 0))
    const csv = timeCsv(rows, false)
    expect(csv.startsWith('\uFEFF')).toBe(true)
    const [head, line] = csv.slice(1).split('\r\n')
    expect(head).toBe(CSV_COLUMNS.join(','))
    expect(line.startsWith('2026-12-01,09:00,10:30,90,1.50,"Kunde; ""A""","CODE-15",build,')).toBe(true)
    expect(line).toContain(`"'=SUM(A1)"`)
    expect(line).toContain('"Zeile eins\nZeile zwei"')
    expect(line.endsWith(',45,4,3,"feat: Export",s')).toBe(true)
  })

  it('nimmt Semikolon und Dezimalkomma für Sprachen mit Komma', () => {
    const csv = timeCsv(exportRows([block({})], name, at(1, 0), at(2, 0)), true)
    const [head, line] = csv.slice(1).split('\r\n')
    expect(head).toBe(CSV_COLUMNS.join(';'))
    expect(line.startsWith('2026-12-01;09:00;10:30;90;1,50;"stellwerk"')).toBe(true)
  })

  it('schreibt JSON mit Zeitpunkten nach ISO', () => {
    const rows = exportRows([block({ sessionId: null, kind: 'manual' })], name, at(1, 0), at(2, 0))
    const data = JSON.parse(timeJson(rows, at(1, 0), at(2, 0), at(5, 12))) as {
      from: string
      blocks: { start: string; minutes: number; kind: string }[]
    }
    expect(data.from).toBe(new Date(at(1, 0)).toISOString())
    expect(data.blocks).toHaveLength(1)
    expect(data.blocks[0]).toMatchObject({
      start: new Date(at(1, 9)).toISOString(),
      minutes: 90,
      kind: 'manual',
    })
  })

  it('benennt die Datei nach Projekt und Zeitraum', () => {
    expect(exportName(null, at(1, 0), at(8, 0), 'csv')).toBe('stellwerk-times-2026-12-01_2026-12-07.csv')
    expect(exportName('Kunde / A & B', at(1, 0), at(2, 0), 'json')).toBe(
      'stellwerk-times-Kunde-A-B-2026-12-01_2026-12-01.json',
    )
  })
})
