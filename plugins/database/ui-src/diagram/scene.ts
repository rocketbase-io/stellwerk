// Zeichenbefehle des Diagramms: eine Liste einfacher Formen, aus der Ansicht, SVG, PNG und PDF entstehen. Farben
// sind Rollen; die Palette macht daraus CSS-Variablen (Ansicht) oder feste Werte (Export).
import {
  FONTS,
  HEAD_H,
  MONO,
  PAD_X,
  ROW_H,
  SANS,
  fit,
  markers,
  route,
  type Box,
  type DiagramEdge,
  type DiagramNode,
  type Font,
  type Measure,
  type PathCmd,
  type Point,
  type Route,
} from './model'

export type Role =
  | 'paper'
  | 'card'
  | 'cardLine'
  | 'head'
  | 'title'
  | 'text'
  | 'muted'
  | 'key'
  | 'fkey'
  | 'edge'
  | 'edgeLabel'
  | 'select'
  | 'hit'

export type Palette = Record<Role, string>

export type Prim =
  | {
      t: 'rect'
      x: number
      y: number
      w: number
      h: number
      r?: number
      fill?: Role
      stroke?: Role
      sw?: number
    }
  | {
      t: 'text'
      x: number
      y: number
      text: string
      font: Font
      fill: Role
      anchor?: 'start' | 'middle' | 'end'
      maxW?: number
    }
  | { t: 'path'; d: PathCmd[]; stroke: Role; sw: number; fill?: Role }
  | { t: 'circle'; x: number; y: number; r: number; fill: Role; stroke: Role; sw: number }

/** Grundlinie eines Texts, der in einer Zeile der Höhe `h` ab `top` mittig steht. */
const baseline = (top: number, h: number, font: Font): number => top + h / 2 + FONTS[font].size * 0.36

/** Formen eines Knotens relativ zu seiner oberen linken Ecke. */
export function nodePrims(
  n: DiagramNode,
  opts: { types: boolean; hits?: ReadonlySet<string> | null },
  measure: Measure,
): Prim[] {
  const out: Prim[] = []
  out.push({ t: 'rect', x: 0, y: 0, w: n.w, h: n.h, r: 6, fill: 'card' })
  // Kopf: ohne Zeilen die ganze Karte, sonst oben gerundet und unten gerade (als Pfad, damit das PDF ihn kennt).
  const r = 6
  const k = 0.5523 * r
  if (!n.rows.length) out.push({ t: 'rect', x: 0, y: 0, w: n.w, h: n.h, r, fill: 'head' })
  else
    out.push({
      t: 'path',
      d: [
        ['M', 0, HEAD_H],
        ['L', 0, r],
        ['C', 0, r - k, r - k, 0, r, 0],
        ['L', n.w - r, 0],
        ['C', n.w - r + k, 0, n.w, r - k, n.w, r],
        ['L', n.w, HEAD_H],
        ['L', 0, HEAD_H],
      ],
      stroke: 'cardLine',
      sw: 0,
      fill: 'head',
    })
  if (n.rows.length)
    out.push({
      t: 'path',
      d: [
        ['M', 0, HEAD_H],
        ['L', n.w, HEAD_H],
      ],
      stroke: 'cardLine',
      sw: 1,
    })
  // Rahmen nach dem Kopf, damit er rundum gleich kräftig ist.
  out.push({ t: 'rect', x: 0.5, y: 0.5, w: n.w - 1, h: n.h - 1, r: 5.5, stroke: 'cardLine', sw: 1 })
  const kind =
    n.table.kind === 'table' || n.table.kind === 'foreign' ? '' : n.table.kind === 'view' ? 'view' : 'mview'
  const kindW = kind ? measure(kind, 'badge') + 8 : 0
  out.push({
    t: 'text',
    x: PAD_X,
    y: baseline(0, HEAD_H, 'title'),
    text: fit(n.table.name, n.w - PAD_X * 2 - kindW, 'title', measure),
    font: 'title',
    fill: 'title',
    maxW: n.w - PAD_X * 2 - kindW,
  })
  if (kind)
    out.push({
      t: 'text',
      x: n.w - PAD_X,
      y: baseline(0, HEAD_H, 'badge'),
      text: kind,
      font: 'badge',
      fill: 'muted',
      anchor: 'end',
    })
  n.rows.forEach((row, i) => {
    const top = HEAD_H + 3 + i * ROW_H
    if (opts.hits?.has(row.name)) out.push({ t: 'rect', x: 1, y: top, w: n.w - 2, h: ROW_H, fill: 'hit' })
    if (row.pk || row.fk)
      out.push({
        t: 'text',
        x: PAD_X,
        y: baseline(top, ROW_H, 'badge'),
        text: row.pk ? 'PK' : 'FK',
        font: 'badge',
        fill: row.pk ? 'key' : 'fkey',
      })
    // Der Typ bekommt den Platz, den der Name übrig lässt – erst wenn beides nicht passt, teilen sie sich die Breite.
    const room = n.w - PAD_X * 2 - n.badgeW
    const typeW = opts.types
      ? Math.min(measure(row.type, 'type'), Math.max(room - measure(row.name, 'row') - 12, room / 2))
      : 0
    const nameMax = n.w - PAD_X * 2 - n.badgeW - (typeW ? typeW + 12 : 0)
    out.push({
      t: 'text',
      x: PAD_X + n.badgeW,
      y: baseline(top, ROW_H, 'row'),
      text: fit(row.name, nameMax, 'row', measure),
      font: 'row',
      fill: row.pk ? 'title' : 'text',
      maxW: nameMax,
    })
    if (opts.types)
      out.push({
        t: 'text',
        x: n.w - PAD_X,
        y: baseline(top, ROW_H, 'type'),
        text: fit(row.type, typeW, 'type', measure),
        font: 'type',
        fill: 'muted',
        anchor: 'end',
        maxW: typeW,
      })
  })
  return out
}

/** Formen einer Kante (absolute Koordinaten). */
export function edgePrims(
  e: DiagramEdge,
  a: Box,
  b: Box,
  rows: boolean,
  measure: Measure,
): { prims: Prim[]; labels: Prim[]; route: Route } {
  const r = route(a, e.fromRow, b, e.toRow, rows, e.from === e.to)
  const prims: Prim[] = [{ t: 'path', d: r.path, stroke: 'edge', sw: 1.2 }]
  const m = markers(r, e.optional)
  for (const l of m.lines) prims.push({ t: 'path', d: l, stroke: 'edge', sw: 1.2 })
  for (const c of m.circles) prims.push({ t: 'circle', ...c, fill: 'paper', stroke: 'edge', sw: 1.2 })
  // Beschriftungen kommen über die Tabellen (eigene Ebene), sonst verdeckt eine Karte sie.
  return { prims, labels: e.label ? labelPrims(e.label, r.mid, measure) : [], route: r }
}

function labelPrims(text: string, at: Point, measure: Measure): Prim[] {
  const label = fit(text, 260, 'label', measure)
  const w = measure(label, 'label') + 8
  const h = 15
  return [
    { t: 'rect', x: at.x - w / 2, y: at.y - h / 2, w, h, r: 3, fill: 'paper' },
    {
      t: 'text',
      x: at.x,
      y: baseline(at.y - h / 2, h, 'label'),
      text: label,
      font: 'label',
      fill: 'edgeLabel',
      anchor: 'middle',
    },
  ]
}

// ---------- SVG ----------

const fmt = (n: number): string => String(Math.round(n * 100) / 100)

export function pathData(d: PathCmd[]): string {
  return d
    .map(
      (c) =>
        `${c[0]}${c
          .slice(1)
          .map((v) => fmt(v as number))
          .join(' ')}`,
    )
    .join('')
}

const FAMILY: Record<'sans' | 'mono', string> = { sans: SANS, mono: MONO }

/** Attribute einer Form; `paint` macht aus der Rolle eine Farbe. */
export function attrs(p: Prim, paint: (r: Role) => string): Record<string, string> {
  switch (p.t) {
    case 'rect':
      return {
        x: fmt(p.x),
        y: fmt(p.y),
        width: fmt(p.w),
        height: fmt(p.h),
        ...(p.r ? { rx: fmt(p.r) } : {}),
        fill: p.fill ? paint(p.fill) : 'none',
        ...(p.stroke && p.sw ? { stroke: paint(p.stroke), 'stroke-width': fmt(p.sw) } : {}),
      }
    case 'text': {
      const f = FONTS[p.font]
      return {
        x: fmt(p.x),
        y: fmt(p.y),
        fill: paint(p.fill),
        'font-family': FAMILY[f.family],
        'font-size': String(f.size),
        ...(f.bold ? { 'font-weight': '600' } : {}),
        ...(p.anchor && p.anchor !== 'start' ? { 'text-anchor': p.anchor } : {}),
      }
    }
    case 'path':
      return {
        d: pathData(p.d),
        fill: p.fill ? paint(p.fill) : 'none',
        ...(p.sw ? { stroke: paint(p.stroke), 'stroke-width': fmt(p.sw) } : {}),
      }
    case 'circle':
      return {
        cx: fmt(p.x),
        cy: fmt(p.y),
        r: fmt(p.r),
        fill: paint(p.fill),
        stroke: paint(p.stroke),
        'stroke-width': fmt(p.sw),
      }
  }
}

const NS = 'http://www.w3.org/2000/svg'

const esc = (s: string): string =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

/** Eigenständige SVG-Datei mit festen Farben. */
export function toSvg(prims: Prim[], palette: Palette, box: Box): string {
  const body = prims
    .map((p) => {
      const a = Object.entries(attrs(p, (r) => palette[r]))
        .map(([k, v]) => `${k}="${esc(v)}"`)
        .join(' ')
      return p.t === 'text' ? `<text ${a}>${esc(p.text)}</text>` : `<${p.t} ${a}/>`
    })
    .join('\n')
  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="${NS}" width="${fmt(box.w)}" height="${fmt(box.h)}" viewBox="${fmt(box.x)} ${fmt(box.y)} ${fmt(box.w)} ${fmt(box.h)}">
<rect x="${fmt(box.x)}" y="${fmt(box.y)}" width="${fmt(box.w)}" height="${fmt(box.h)}" fill="${esc(palette.paper)}"/>
${body}
</svg>
`
}

/** Formen um (dx, dy) verschieben (Knoten → absolute Lage). */
export function moved(prims: Prim[], dx: number, dy: number): Prim[] {
  return prims.map((p) => {
    switch (p.t) {
      case 'path':
        return {
          ...p,
          d: p.d.map((c) =>
            c[0] === 'C'
              ? (['C', c[1] + dx, c[2] + dy, c[3] + dx, c[4] + dy, c[5] + dx, c[6] + dy] as PathCmd)
              : ([c[0], c[1] + dx, c[2] + dy] as PathCmd),
          ),
        }
      default:
        return { ...p, x: p.x + dx, y: p.y + dy }
    }
  })
}
