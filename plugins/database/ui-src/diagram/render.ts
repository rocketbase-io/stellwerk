// Brücke zwischen Szene und Browser: Textmessung, Paletten der Ansicht und des Exports, Rastern zu PNG.
import { bounds, cssFont, type Box, type DiagramModel, type Font, type Measure, type Point } from './model'
import { attrs, edgePrims, moved, nodePrims, type Palette, type Prim, type Role } from './scene'

const canvas = document.createElement('canvas').getContext('2d')!
const cache = new Map<string, number>()

/** Breite eines Texts in der Schrift des Diagramms (zwischengespeichert). */
export const measure: Measure = (text, font) => {
  const key = `${font}\u0000${text}`
  let w = cache.get(key)
  if (w === undefined) {
    canvas.font = cssFont(font as Font)
    w = canvas.measureText(text).width
    if (cache.size > 20000) cache.clear()
    cache.set(key, w)
  }
  return w
}

/** Ansicht: Farben aus den Variablen von stellwerk, folgt hell/dunkel von selbst. */
export const LIVE: Palette = {
  paper: 'var(--surface)',
  card: 'var(--bg)',
  cardLine: 'var(--line)',
  head: 'rgb(var(--accent-rgb) / 0.16)',
  title: 'var(--text-strong, var(--text))',
  text: 'var(--text)',
  muted: 'var(--muted)',
  key: 'var(--accent-soft)',
  fkey: 'var(--text-soft, var(--muted))',
  edge: 'var(--muted)',
  edgeLabel: 'var(--text-soft, var(--text))',
  select: 'var(--accent)',
  hit: 'rgb(var(--accent-rgb) / 0.22)',
}

/** Export auf weißem Grund (Dokumente, Drucken) – unabhängig vom Erscheinungsbild der App. */
export const PAPER: Palette = {
  paper: '#ffffff',
  card: '#ffffff',
  cardLine: '#c4c7ce',
  head: '#e7eefc',
  title: '#1e1f22',
  text: '#2b2d30',
  muted: '#6f737a',
  key: '#2c5bbf',
  fkey: '#5a5d63',
  edge: '#868a91',
  edgeLabel: '#4e5157',
  select: '#3574f0',
  hit: '#dfe8fb',
}

/** Palette der Ansicht mit festen Werten (Export „wie in der App“). */
export function resolved(): Palette {
  const probe = document.createElement('span')
  probe.style.display = 'none'
  document.body.append(probe)
  const out = {} as Palette
  for (const [role, value] of Object.entries(LIVE) as [Role, string][]) {
    probe.style.color = ''
    probe.style.color = value
    out[role] = getComputedStyle(probe).color
  }
  probe.remove()
  return out
}

/** Alle Formen in absoluter Lage für den Export (ohne Auswahl und Suchtreffer) und ihr Rahmen. */
export function exportScene(
  model: DiagramModel,
  pos: Map<string, Point>,
  opts: { types: boolean; rows: boolean },
): { prims: Prim[]; box: Box } {
  const prims: Prim[] = []
  const labels: Prim[] = []
  const boxes: Box[] = []
  const box = (id: string): Box => {
    const n = model.byId.get(id)!
    const p = pos.get(id)!
    return { x: p.x, y: p.y, w: n.w, h: n.h }
  }
  for (const e of model.edges) {
    const { prims: ep, labels: lp, route } = edgePrims(e, box(e.from), box(e.to), opts.rows, measure)
    prims.push(...ep)
    labels.push(...lp)
    for (const c of route.path)
      for (let i = 1; i < c.length; i += 2)
        boxes.push({ x: c[i] as number, y: c[i + 1] as number, w: 0, h: 0 })
  }
  for (const n of model.nodes) {
    const p = pos.get(n.id)!
    prims.push(...moved(nodePrims(n, { types: opts.types }, measure), p.x, p.y))
    boxes.push(box(n.id))
  }
  prims.push(...labels)
  const b = bounds(boxes)
  const m = 24
  return { prims, box: { x: b.x - m, y: b.y - m, w: b.w + m * 2, h: b.h + m * 2 } }
}

/** SVG-Text zu PNG (base64, ohne Präfix). Große Diagramme werden auf das, was der Browser rastern kann, verkleinert. */
export async function svgToPng(svg: string, box: Box, scale = 2): Promise<string> {
  const max = 16000
  const s = Math.min(scale, max / box.w, max / box.h, Math.sqrt(120_000_000 / (box.w * box.h)))
  const url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }))
  try {
    const img = new Image()
    img.src = url
    await img.decode()
    const c = document.createElement('canvas')
    c.width = Math.max(1, Math.round(box.w * s))
    c.height = Math.max(1, Math.round(box.h * s))
    const ctx = c.getContext('2d')!
    ctx.drawImage(img, 0, 0, c.width, c.height)
    const blob = await new Promise<Blob>((resolve, reject) =>
      c.toBlob((b) => (b ? resolve(b) : reject(new Error('PNG failed'))), 'image/png'),
    )
    return toBase64(new Uint8Array(await blob.arrayBuffer()))
  } finally {
    URL.revokeObjectURL(url)
  }
}

export function toBase64(bytes: Uint8Array): string {
  let s = ''
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(s)
}

/** Binärtext (ein Zeichen = ein Byte, z. B. PDF) zu base64. */
export const latin1ToBase64 = (s: string): string => btoa(s)

export function fromBase64(b64: string): Uint8Array<ArrayBuffer> {
  const s = atob(b64)
  const out = new Uint8Array(new ArrayBuffer(s.length))
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i)
  return out
}

const NS = 'http://www.w3.org/2000/svg'

/** Formen als SVG-Elemente (Ansicht); Farben über `style`, damit CSS-Variablen wirken. */
export function toElements(prims: Prim[], palette: Palette): SVGElement[] {
  return prims.map((p) => {
    const el = document.createElementNS(NS, p.t)
    const style: string[] = []
    for (const [k, v] of Object.entries(attrs(p, (r) => palette[r])))
      if (k === 'fill' || k === 'stroke') style.push(`${k}:${v}`)
      else el.setAttribute(k, v)
    el.setAttribute('style', style.join(';'))
    if (p.t === 'text') el.textContent = p.text
    return el
  })
}
