import { describe, expect, it } from 'vitest'
import type { SchemaGraph } from '../plugins/database/shared/protocol'
import { LAYOUTS, layout, placeNew } from '../plugins/database/ui-src/diagram/layout'
import {
  buildModel,
  components,
  DEFAULT_OPTIONS,
  fileName,
  fit,
  neighbors,
  route,
  shelf,
  type Measure,
} from '../plugins/database/ui-src/diagram/model'
import { rgb, textWidth, toPdf, winAnsi } from '../plugins/database/ui-src/diagram/pdf'
import { toSvg, type Palette } from '../plugins/database/ui-src/diagram/scene'

const measure: Measure = (text) => text.length * 7

const col = (name: string, type = 'int', pk = false, nullable = !pk) => ({
  name,
  type,
  pk,
  primaryKey: pk,
  nullable,
})

const graph: SchemaGraph = {
  schema: 'public',
  tables: [
    { name: 'customer', kind: 'table', columns: [col('id', 'int', true), col('name', 'text')] },
    {
      name: 'orders',
      kind: 'table',
      columns: [col('id', 'int', true), col('customer_id'), col('note', 'text'), col('parent_id')],
    },
    { name: 'item', kind: 'table', columns: [col('id', 'int', true), col('order_id', 'int', false, false)] },
    { name: 'lonely', kind: 'table', columns: [col('id', 'int', true)] },
    { name: 'stats', kind: 'view', columns: [col('n')] },
  ],
  foreignKeys: [
    {
      name: 'fk_order_customer',
      table: 'orders',
      columns: ['customer_id'],
      refSchema: null,
      refTable: 'customer',
      refColumns: ['id'],
    },
    {
      name: 'fk_item_order',
      table: 'item',
      columns: ['order_id'],
      refSchema: null,
      refTable: 'orders',
      refColumns: ['id'],
    },
    {
      name: 'fk_order_parent',
      table: 'orders',
      columns: ['parent_id'],
      refSchema: null,
      refTable: 'orders',
      refColumns: ['id'],
    },
    {
      name: 'fk_other',
      table: 'orders',
      columns: ['note'],
      refSchema: 'audit',
      refTable: 'log',
      refColumns: ['id'],
    },
  ],
}
const all = new Set(graph.tables.map((t) => t.name))

describe('ER-Diagramm: Modell', () => {
  it('nimmt Views nur auf Wunsch und Kanten nur zwischen sichtbaren Tabellen', () => {
    const m = buildModel(graph, all, DEFAULT_OPTIONS, measure)
    expect(m.nodes.map((n) => n.id)).toEqual(['customer', 'orders', 'item', 'lonely'])
    expect(m.edges.map((e) => e.fk.name)).toEqual(['fk_order_customer', 'fk_item_order', 'fk_order_parent'])
    const views = buildModel(graph, all, { ...DEFAULT_OPTIONS, views: true }, measure)
    expect(views.nodes.map((n) => n.id)).toContain('stats')
    const part = buildModel(graph, new Set(['orders', 'item']), DEFAULT_OPTIONS, measure)
    expect(part.edges.map((e) => e.fk.name)).toEqual(['fk_item_order', 'fk_order_parent'])
  })

  it('zeigt Spalten je nach Modus und hängt Kanten an die Spalte', () => {
    const keys = buildModel(graph, all, { ...DEFAULT_OPTIONS, columns: 'keys' }, measure)
    expect(keys.byId.get('orders')!.rows.map((r) => r.name)).toEqual([
      'id',
      'customer_id',
      'note',
      'parent_id',
    ])
    expect(keys.byId.get('customer')!.rows.map((r) => r.name)).toEqual(['id'])
    const e = keys.edges.find((x) => x.fk.name === 'fk_order_customer')!
    expect([e.fromRow, e.toRow]).toEqual([1, 0])
    const none = buildModel(graph, all, { ...DEFAULT_OPTIONS, columns: 'none' }, measure)
    expect(none.byId.get('orders')!.rows).toEqual([])
    expect(none.edges[0].fromRow).toBeNull()
  })

  it('erkennt optionale Beziehungen und beschriftet sie', () => {
    const m = buildModel(graph, all, { ...DEFAULT_OPTIONS, edgeLabel: 'columns' }, measure)
    expect(m.edges.find((e) => e.fk.name === 'fk_order_customer')).toMatchObject({
      optional: true,
      label: 'customer_id → id',
    })
    expect(m.edges.find((e) => e.fk.name === 'fk_item_order')!.optional).toBe(false)
    const named = buildModel(graph, all, { ...DEFAULT_OPTIONS, edgeLabel: 'name' }, measure)
    expect(named.edges[0].label).toBe('fk_order_customer')
  })

  it('findet Nachbarn und zusammenhängende Gruppen', () => {
    expect([...neighbors(graph, ['orders'])].sort()).toEqual(['customer', 'item'])
    expect([...neighbors(graph, ['lonely'])]).toEqual([])
    const m = buildModel(graph, all, DEFAULT_OPTIONS, measure)
    expect(
      components(
        m.nodes.map((n) => n.id),
        m.edges,
      ),
    ).toEqual([['customer', 'orders', 'item'], ['lonely']])
  })

  it('kürzt Texte und baut sichere Dateinamen', () => {
    expect(fit('abcdefghij', 50, 'row', measure)).toBe('abcdef…')
    expect(fit('abc', 50, 'row', measure)).toBe('abc')
    expect(fileName('Prod DB', 'public')).toBe('Prod_DB-public')
    expect(fileName('../..', '')).toBe('diagram')
  })
})

describe('ER-Diagramm: Geometrie und Anordnung', () => {
  it('führt Kanten von der Seite, die zum Ziel zeigt', () => {
    const r = route({ x: 0, y: 0, w: 100, h: 100 }, 0, { x: 300, y: 0, w: 100, h: 100 }, 0, true)
    expect(r.from).toMatchObject({ x: 100, side: 'right' })
    expect(r.to).toMatchObject({ x: 300, side: 'left' })
    const back = route({ x: 300, y: 0, w: 100, h: 100 }, null, { x: 0, y: 0, w: 100, h: 100 }, null, true)
    expect([back.from.side, back.to.side]).toEqual(['left', 'right'])
    const below = route({ x: 0, y: 0, w: 100, h: 40 }, null, { x: 0, y: 300, w: 100, h: 40 }, null, false)
    expect([below.from.side, below.to.side]).toEqual(['bottom', 'top'])
  })

  it('legt Regale ohne Überlappung', () => {
    const items = [
      { w: 100, h: 50 },
      { w: 80, h: 120 },
      { w: 300, h: 20 },
      { w: 50, h: 50 },
    ]
    const at = shelf(items, 10)
    for (let i = 0; i < items.length; i++)
      for (let j = i + 1; j < items.length; j++) {
        const a = { ...at[i], ...items[i] }
        const b = { ...at[j], ...items[j] }
        expect(a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y).toBe(true)
      }
  })

  it('ordnet mit jeder Variante alle Tabellen an', () => {
    const m = buildModel(graph, all, DEFAULT_OPTIONS, measure)
    for (const id of LAYOUTS) {
      const pos = layout(m, id)
      expect([...pos.keys()].sort(), id).toEqual(m.nodes.map((n) => n.id).sort())
      for (const p of pos.values()) expect(Number.isFinite(p.x) && Number.isFinite(p.y), id).toBe(true)
    }
    // Ebenen: referenzierte Tabelle links vom Fremdschlüssel.
    const lr = layout(m, 'layered-lr')
    expect(lr.get('customer')!.x).toBeLessThan(lr.get('orders')!.x)
    expect(lr.get('orders')!.x).toBeLessThan(lr.get('item')!.x)
  })

  it('legt neue Tabellen neben die vorhandenen, ohne diese zu verschieben', () => {
    const m = buildModel(graph, all, DEFAULT_OPTIONS, measure)
    const pos = new Map([['customer', { x: 0, y: 0 }]])
    placeNew(m, pos)
    expect(pos.get('customer')).toEqual({ x: 0, y: 0 })
    for (const n of m.nodes.slice(1)) expect(pos.get(n.id)!.x).toBeGreaterThan(m.byId.get('customer')!.w)
  })
})

describe('ER-Diagramm: Export', () => {
  const palette = Object.fromEntries(
    [
      'paper',
      'card',
      'cardLine',
      'head',
      'title',
      'text',
      'muted',
      'key',
      'fkey',
      'edge',
      'edgeLabel',
      'select',
      'hit',
    ].map((r) => [r, '#336699']),
  ) as Palette

  it('schreibt SVG mit maskiertem Text', () => {
    const svg = toSvg([{ t: 'text', x: 1, y: 2, text: 'a<b & "c"', font: 'row', fill: 'text' }], palette, {
      x: 0,
      y: 0,
      w: 10,
      h: 10,
    })
    expect(svg).toContain('a&lt;b &amp; &quot;c&quot;')
    expect(svg).toContain('viewBox="0 0 10 10"')
  })

  it('schreibt ein gültiges PDF mit stimmenden Offsets', () => {
    const pdf = toPdf(
      [
        { t: 'rect', x: 0, y: 0, w: 50, h: 20, r: 4, fill: 'card', stroke: 'cardLine', sw: 1 },
        {
          t: 'text',
          x: 5,
          y: 15,
          text: 'Größe (€) → ✓',
          font: 'title',
          fill: 'title',
          anchor: 'end',
          maxW: 10,
        },
        {
          t: 'path',
          d: [
            ['M', 0, 0],
            ['C', 1, 1, 2, 2, 3, 3],
          ],
          stroke: 'edge',
          sw: 1,
        },
        { t: 'circle', x: 5, y: 5, r: 2, fill: 'paper', stroke: 'edge', sw: 1 },
      ],
      palette,
      { x: -10, y: -10, w: 100, h: 60 },
    )
    expect(pdf.startsWith('%PDF-1.4')).toBe(true)
    expect(pdf.endsWith('%%EOF\n')).toBe(true)
    const xref = Number(/startxref\n(\d+)/.exec(pdf)![1])
    expect(pdf.slice(xref, xref + 4)).toBe('xref')
    const offsets = [...pdf.slice(xref).matchAll(/^(\d{10}) 00000 n $/gm)].map((m) => Number(m[1]))
    offsets.forEach((o, i) => expect(pdf.slice(o, o + 7)).toBe(`${i + 1} 0 obj`))
    const len = Number(/\/Length (\d+)/.exec(pdf)![1])
    const start = pdf.indexOf('stream\n') + 7
    expect(pdf.slice(start + len, start + len + 10)).toBe('\nendstream')
    // Umlaute und € als WinAnsi-Oktal, Pfeil als ->, Unbekanntes als ?
    expect(pdf).toContain('(Gr\\366\\337e \\(\\200\\) -> ?)')
    expect(pdf).toMatch(/ \d+(\.\d+)? Tz /)
  })

  it('rechnet Farben und Breiten wie die Grundschriften', () => {
    expect(rgb('#ffffff')).toEqual([1, 1, 1])
    expect(rgb('rgba(0, 0, 0, 0.5)', [1, 1, 1])).toEqual([0.5, 0.5, 0.5])
    expect(rgb('rgb(255 0 0 / 50%)', [0, 0, 0])).toEqual([0.5, 0, 0])
    expect(textWidth(winAnsi('ii'), 'sans', false, 10)).toBeCloseTo(4.44)
    expect(textWidth(winAnsi('abc'), 'mono', false, 10)).toBeCloseTo(18)
  })
})
