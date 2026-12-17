// ER-Diagramm: aus dem Schema-Graphen werden Knoten (Tabellen mit Größe und Zeilen) und Kanten (Fremdschlüssel).
// Rein und ohne DOM – Textbreiten kommen über `Measure`, damit Tests ohne Browser laufen.
import type { GraphForeignKey, GraphTable, SchemaGraph } from '../../shared/protocol'

/** Welche Spalten eine Tabelle zeigt: keine (nur Name), Schlüssel (PK, FK, Ziel eines FK) oder alle. */
export type ColumnMode = 'none' | 'keys' | 'all'
/** Beschriftung der Beziehungen. */
export type EdgeLabel = 'none' | 'name' | 'columns'

export interface DiagramOptions {
  columns: ColumnMode
  edgeLabel: EdgeLabel
  types: boolean
  views: boolean
}

export const DEFAULT_OPTIONS: DiagramOptions = {
  columns: 'all',
  edgeLabel: 'none',
  types: true,
  views: false,
}

export type Font = 'title' | 'row' | 'type' | 'label' | 'badge'
export type Measure = (text: string, font: Font) => number

/** Schriften – gleich in Ansicht, SVG und PNG; das PDF nimmt Helvetica/Courier. */
export const FONTS: Record<Font, { family: 'sans' | 'mono'; size: number; bold: boolean }> = {
  title: { family: 'sans', size: 12.5, bold: true },
  row: { family: 'sans', size: 12, bold: false },
  type: { family: 'mono', size: 11, bold: false },
  label: { family: 'sans', size: 10.5, bold: false },
  badge: { family: 'sans', size: 8.5, bold: true },
}
export const SANS = "-apple-system, BlinkMacSystemFont, 'Helvetica Neue', Helvetica, Arial, sans-serif"
export const MONO = "'SF Mono', Menlo, Monaco, 'Courier New', monospace"
export const cssFont = (f: Font): string =>
  `${FONTS[f].bold ? '600 ' : ''}${FONTS[f].size}px ${FONTS[f].family === 'mono' ? MONO : SANS}`

export const HEAD_H = 30
export const ROW_H = 20
export const PAD_X = 10
const BADGE_W = 22
const TYPE_GAP = 18
const MIN_W = 140
export const MAX_W = 460

export interface Row {
  name: string
  type: string
  pk: boolean
  fk: boolean
  nullable: boolean
}

export interface DiagramNode {
  id: string
  table: GraphTable
  rows: Row[]
  /** Breite der Schlüssel-Spalte (0 = keine Schlüssel in den Zeilen). */
  badgeW: number
  w: number
  h: number
}

export interface DiagramEdge {
  id: string
  fk: GraphForeignKey
  /** Tabelle mit dem Fremdschlüssel. */
  from: string
  /** Referenzierte Tabelle. */
  to: string
  /** Spalte, an der die Kante beginnt/endet; null = Kopf der Tabelle. */
  fromRow: number | null
  toRow: number | null
  /** Fremdschlüssel darf NULL sein (optionale Beziehung). */
  optional: boolean
  label: string
}

export interface DiagramModel {
  nodes: DiagramNode[]
  edges: DiagramEdge[]
  byId: Map<string, DiagramNode>
}

/** Tabellen, die im Diagramm vorkommen können (Views nur auf Wunsch). */
export function candidates(graph: SchemaGraph, opts: Pick<DiagramOptions, 'views'>): GraphTable[] {
  return graph.tables.filter((t) => opts.views || t.kind === 'table' || t.kind === 'foreign')
}

/** Fremdschlüssel innerhalb des Schemas (Ziele in anderen Schemas haben keinen Knoten). */
export function localKeys(graph: SchemaGraph): GraphForeignKey[] {
  const names = new Set(graph.tables.map((t) => t.name))
  return graph.foreignKeys.filter((fk) => fk.refSchema === null && names.has(fk.refTable))
}

/** Tabellen, die mit einer der genannten direkt über einen Fremdschlüssel verbunden sind (ohne sie selbst). */
export function neighbors(graph: SchemaGraph, names: Iterable<string>): Set<string> {
  const set = new Set(names)
  const out = new Set<string>()
  for (const fk of localKeys(graph)) {
    if (set.has(fk.table) && !set.has(fk.refTable)) out.add(fk.refTable)
    if (set.has(fk.refTable) && !set.has(fk.table)) out.add(fk.table)
  }
  return out
}

/** Text so kürzen, dass er in `max` passt (mit „…“). */
export function fit(text: string, max: number, font: Font, measure: Measure): string {
  if (measure(text, font) <= max) return text
  let lo = 0
  let hi = text.length
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2)
    if (measure(`${text.slice(0, mid)}…`, font) <= max) lo = mid
    else hi = mid - 1
  }
  return `${text.slice(0, lo)}…`
}

export function buildModel(
  graph: SchemaGraph,
  visible: ReadonlySet<string>,
  opts: DiagramOptions,
  measure: Measure,
): DiagramModel {
  const tables = candidates(graph, opts).filter((t) => visible.has(t.name))
  const shown = new Set(tables.map((t) => t.name))
  const keys = localKeys(graph)
  const fkCols = new Map<string, Set<string>>()
  const refCols = new Map<string, Set<string>>()
  const add = (m: Map<string, Set<string>>, table: string, cols: string[]): void => {
    const s = m.get(table) ?? new Set<string>()
    for (const c of cols) s.add(c)
    m.set(table, s)
  }
  for (const fk of graph.foreignKeys) add(fkCols, fk.table, fk.columns)
  for (const fk of keys) add(refCols, fk.refTable, fk.refColumns)

  const nodes = tables.map((table): DiagramNode => {
    const fks = fkCols.get(table.name) ?? new Set<string>()
    const refs = refCols.get(table.name) ?? new Set<string>()
    const rows = table.columns
      .map((c): Row => ({
        name: c.name,
        type: c.type,
        pk: c.primaryKey,
        fk: fks.has(c.name),
        nullable: c.nullable,
      }))
      .filter((r) =>
        opts.columns === 'all' ? true : opts.columns === 'keys' ? r.pk || r.fk || refs.has(r.name) : false,
      )
    const badgeW = rows.some((r) => r.pk || r.fk) ? BADGE_W : 0
    let w = measure(table.name, 'title') + PAD_X * 2 + (table.kind === 'table' ? 0 : 40)
    for (const r of rows) {
      const type = opts.types ? measure(r.type, 'type') + TYPE_GAP : 0
      w = Math.max(w, PAD_X * 2 + badgeW + measure(r.name, 'row') + type)
    }
    w = Math.ceil(Math.min(MAX_W, Math.max(MIN_W, w)))
    const h = HEAD_H + (rows.length ? rows.length * ROW_H + 6 : 0)
    return { id: table.name, table, rows, badgeW, w, h }
  })
  const byId = new Map(nodes.map((n) => [n.id, n]))

  const rowOf = (node: DiagramNode, col: string | undefined): number | null => {
    const i = col === undefined ? -1 : node.rows.findIndex((r) => r.name === col)
    return i < 0 ? null : i
  }
  const edges: DiagramEdge[] = []
  for (const fk of keys) {
    if (!shown.has(fk.table) || !shown.has(fk.refTable)) continue
    const from = byId.get(fk.table)!
    const to = byId.get(fk.refTable)!
    const cols = from.table.columns.filter((c) => fk.columns.includes(c.name))
    edges.push({
      id: `${fk.table}\u0000${fk.name}`,
      fk,
      from: fk.table,
      to: fk.refTable,
      fromRow: rowOf(from, fk.columns[0]),
      toRow: rowOf(to, fk.refColumns[0]),
      optional: cols.length > 0 && cols.every((c) => c.nullable),
      label:
        opts.edgeLabel === 'name'
          ? fk.name
          : opts.edgeLabel === 'columns'
            ? `${fk.columns.join(', ')} → ${fk.refColumns.join(', ')}`
            : '',
    })
  }
  return { nodes, edges, byId }
}

// ---------- Geometrie ----------

export interface Point {
  x: number
  y: number
}

export interface Box {
  x: number
  y: number
  w: number
  h: number
}

export type PathCmd =
  ['M', number, number] | ['L', number, number] | ['C', number, number, number, number, number, number]

/** Höhe der Mitte einer Zeile (relativ zur Oberkante des Knotens); null = Mitte des Kopfs. */
export function rowY(row: number | null): number {
  return row === null ? HEAD_H / 2 : HEAD_H + 3 + row * ROW_H + ROW_H / 2
}

type Side = 'left' | 'right' | 'top' | 'bottom'

interface Anchor extends Point {
  side: Side
}

const dir = (side: Side): Point =>
  side === 'left'
    ? { x: -1, y: 0 }
    : side === 'right'
      ? { x: 1, y: 0 }
      : side === 'top'
        ? { x: 0, y: -1 }
        : { x: 0, y: 1 }

/** Ankerpunkte einer Kante: an der Spalte links/rechts, ohne Spalten auch oben/unten. */
function anchors(a: Box, ar: number | null, b: Box, br: number | null, rows: boolean): [Anchor, Anchor] {
  const acx = a.x + a.w / 2
  const bcx = b.x + b.w / 2
  if (!rows) {
    const acy = a.y + a.h / 2
    const bcy = b.y + b.h / 2
    const gapX = Math.max(b.x - (a.x + a.w), a.x - (b.x + b.w))
    const gapY = Math.max(b.y - (a.y + a.h), a.y - (b.y + b.h))
    if (gapY > gapX && gapY > 0) {
      const down = bcy > acy
      return [
        { x: acx, y: down ? a.y + a.h : a.y, side: down ? 'bottom' : 'top' },
        { x: bcx, y: down ? b.y : b.y + b.h, side: down ? 'top' : 'bottom' },
      ]
    }
  }
  const ay = a.y + (rows ? rowY(ar) : a.h / 2)
  const by = b.y + (rows ? rowY(br) : b.h / 2)
  if (b.x > a.x + a.w + 24)
    return [
      { x: a.x + a.w, y: ay, side: 'right' },
      { x: b.x, y: by, side: 'left' },
    ]
  if (b.x + b.w < a.x - 24)
    return [
      { x: a.x, y: ay, side: 'left' },
      { x: b.x + b.w, y: by, side: 'right' },
    ]
  // Übereinander: beide auf derselben Seite mit Bogen nach außen – auf der, deren Kanten besser fluchten.
  const side: Side = Math.abs(a.x - b.x) < Math.abs(a.x + a.w - (b.x + b.w)) ? 'left' : 'right'
  return side === 'right'
    ? [
        { x: a.x + a.w, y: ay, side },
        { x: b.x + b.w, y: by, side },
      ]
    : [
        { x: a.x, y: ay, side },
        { x: b.x, y: by, side },
      ]
}

/** Stummel vor den Markierungen (Krähenfuß, Striche), damit die Kurve erst danach beginnt. */
export const STUB = 18

export interface Route {
  path: PathCmd[]
  from: Anchor
  to: Anchor
  /** Punkt für die Beschriftung. */
  mid: Point
}

const bezier = (p0: Point, p1: Point, p2: Point, p3: Point, t: number): Point => {
  const u = 1 - t
  return {
    x: u * u * u * p0.x + 3 * u * u * t * p1.x + 3 * u * t * t * p2.x + t * t * t * p3.x,
    y: u * u * u * p0.y + 3 * u * u * t * p1.y + 3 * u * t * t * p2.y + t * t * t * p3.y,
  }
}

/** Verlauf einer Kante von `a` (Fremdschlüssel) nach `b` (Ziel). */
export function route(
  a: Box,
  ar: number | null,
  b: Box,
  br: number | null,
  rows: boolean,
  self = false,
): Route {
  if (self) {
    // Selbstbezug: Schleife rechts neben der Tabelle.
    const x = a.x + a.w
    const y1 = a.y + (rows ? rowY(ar) : a.h / 2 - 6)
    const y2 = a.y + (rows ? rowY(br) : a.h / 2 + 6)
    const s = { x: x + STUB, y: y1 }
    const e = { x: x + STUB, y: y2 === y1 ? y1 + 12 : y2 }
    const bend = 46
    const c1 = { x: s.x + bend, y: s.y }
    const c2 = { x: e.x + bend, y: e.y }
    return {
      path: [
        ['M', x, y1],
        ['L', s.x, s.y],
        ['C', c1.x, c1.y, c2.x, c2.y, e.x, e.y],
        ['L', x, e.y],
      ],
      from: { x, y: y1, side: 'right' },
      to: { x, y: e.y, side: 'right' },
      mid: bezier(s, c1, c2, e, 0.5),
    }
  }
  const [from, to] = anchors(a, ar, b, br, rows)
  const df = dir(from.side)
  const dt = dir(to.side)
  const s = { x: from.x + df.x * STUB, y: from.y + df.y * STUB }
  const e = { x: to.x + dt.x * STUB, y: to.y + dt.y * STUB }
  const dist = Math.hypot(e.x - s.x, e.y - s.y)
  const bend = Math.max(30, Math.min(160, dist / 2.2))
  const c1 = { x: s.x + df.x * bend, y: s.y + df.y * bend }
  const c2 = { x: e.x + dt.x * bend, y: e.y + dt.y * bend }
  return {
    path: [
      ['M', from.x, from.y],
      ['L', s.x, s.y],
      ['C', c1.x, c1.y, c2.x, c2.y, e.x, e.y],
      ['L', to.x, to.y],
    ],
    from,
    to,
    mid: bezier(s, c1, c2, e, 0.5),
  }
}

/** Markierungen nach Krähenfuß-Notation: viele (Fuß) + Pflicht/optional am Fremdschlüssel, genau eins am Ziel. */
export function markers(
  r: Route,
  optional: boolean,
): { lines: PathCmd[][]; circles: (Point & { r: number })[] } {
  const lines: PathCmd[][] = []
  const circles: (Point & { r: number })[] = []
  const at = (p: Anchor, d: number): Point => {
    const v = dir(p.side)
    return { x: p.x + v.x * d, y: p.y + v.y * d }
  }
  const bar = (p: Anchor, d: number): PathCmd[] => {
    const v = dir(p.side)
    const c = at(p, d)
    return [
      ['M', c.x - v.y * 6, c.y - v.x * 6],
      ['L', c.x + v.y * 6, c.y + v.x * 6],
    ]
  }
  // Krähenfuß: drei Linien vom Punkt im Abstand 10 zur Kante der Tabelle.
  const v = dir(r.from.side)
  const tip = at(r.from, 10)
  for (const o of [-6, 0, 6])
    lines.push([
      ['M', tip.x, tip.y],
      ['L', r.from.x - v.y * o, r.from.y - v.x * o],
    ])
  if (optional) {
    const c = at(r.from, 14.5)
    circles.push({ ...c, r: 3.5 })
  } else lines.push(bar(r.from, 14))
  lines.push(bar(r.to, 7), bar(r.to, 12))
  return { lines, circles }
}

// ---------- Hilfen für Anordnung und Auswahl ----------

export function bounds(boxes: Box[]): Box {
  if (!boxes.length) return { x: 0, y: 0, w: 0, h: 0 }
  let x1 = Infinity
  let y1 = Infinity
  let x2 = -Infinity
  let y2 = -Infinity
  for (const b of boxes) {
    x1 = Math.min(x1, b.x)
    y1 = Math.min(y1, b.y)
    x2 = Math.max(x2, b.x + b.w)
    y2 = Math.max(y2, b.y + b.h)
  }
  return { x: x1, y: y1, w: x2 - x1, h: y2 - y1 }
}

/**
 * Regale: Kästen nach Höhe sortiert zeilenweise ablegen, Zielbreite aus der Gesamtfläche (etwas breiter als hoch).
 * `keepOrder` legt sie in der gegebenen Reihenfolge ab (alphabetisches Raster).
 */
export function shelf(
  items: { w: number; h: number }[],
  gap: number,
  keepOrder = false,
  aspect = 1.6,
): Point[] {
  const area = items.reduce((s, b) => s + (b.w + gap) * (b.h + gap), 0)
  const widest = items.reduce((m, b) => Math.max(m, b.w), 0)
  const target = Math.max(widest, Math.sqrt(area * aspect))
  const order = items.map((_, i) => i)
  if (!keepOrder) order.sort((a, b) => items[b].h - items[a].h)
  const out: Point[] = new Array(items.length)
  let x = 0
  let y = 0
  let rowH = 0
  for (const i of order) {
    const b = items[i]
    if (x > 0 && x + b.w > target) {
      x = 0
      y += rowH + gap
      rowH = 0
    }
    out[i] = { x, y }
    x += b.w + gap
    rowH = Math.max(rowH, b.h)
  }
  return out
}

/** Zusammenhängende Gruppen (über Kanten), größte zuerst. */
export function components(ids: string[], edges: { from: string; to: string }[]): string[][] {
  const parent = new Map(ids.map((id) => [id, id]))
  const find = (x: string): string => {
    let r = x
    while (parent.get(r) !== r) r = parent.get(r)!
    parent.set(x, r)
    return r
  }
  for (const e of edges) if (parent.has(e.from) && parent.has(e.to)) parent.set(find(e.from), find(e.to))
  const groups = new Map<string, string[]>()
  for (const id of ids) {
    const r = find(id)
    groups.set(r, [...(groups.get(r) ?? []), id])
  }
  return [...groups.values()].sort((a, b) => b.length - a.length)
}

/** Name für eine Exportdatei: ohne Pfad- und Sonderzeichen. */
export function fileName(...parts: string[]): string {
  return (
    parts
      .filter(Boolean)
      .join('-')
      .replace(/[^\p{L}\p{N}._-]+/gu, '_')
      .replace(/^[._]+/, '')
      .slice(0, 100) || 'diagram'
  )
}
