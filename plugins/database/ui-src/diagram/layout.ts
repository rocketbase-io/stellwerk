// Automatische Anordnung mit Cytoscape.js (ohne Darstellung, nur Positionen). Gezeichnet wird selbst (`scene.ts`).
import cytoscape, { type LayoutOptions } from 'cytoscape'
import dagre from 'cytoscape-dagre'
import fcose from 'cytoscape-fcose'
import { components, shelf, type DiagramModel, type Point } from './model'

cytoscape.use(dagre)
cytoscape.use(fcose)

export const LAYOUTS = [
  'layered-lr',
  'layered-tb',
  'organic',
  'tree',
  'concentric',
  'circle',
  'grid',
] as const
export type LayoutId = (typeof LAYOUTS)[number]

const GAP = 60

type Positions = Map<string, Point>

/** Obere linke Ecken aller Knoten. */
export function layout(model: DiagramModel, id: LayoutId): Positions {
  const ids = model.nodes.map((n) => n.id)
  if (!ids.length) return new Map()
  if (id === 'grid') {
    const sorted = [...model.nodes].sort((a, b) => a.id.localeCompare(b.id))
    const at = shelf(sorted, GAP / 2, true)
    return new Map(sorted.map((n, i) => [n.id, at[i]]))
  }
  if (id === 'layered-lr' || id === 'layered-tb') {
    // Jede zusammenhängende Gruppe für sich, danach als Regale nebeneinander; einzelne Tabellen als Raster dahinter.
    const groups = components(ids, model.edges)
    const big = groups.filter((g) => g.length > 1)
    const single = groups.filter((g) => g.length === 1).map((g) => g[0])
    const parts: { pos: Positions; w: number; h: number }[] = big.map((g) =>
      normalize(
        run(model, g, {
          name: 'dagre',
          rankDir: id === 'layered-lr' ? 'LR' : 'TB',
          nodeSep: 40,
          rankSep: 110,
          edgeSep: 20,
          ranker: 'network-simplex',
        } as LayoutOptions),
        model,
      ),
    )
    if (single.length) {
      const nodes = single.map((s) => model.byId.get(s)!).sort((a, b) => a.id.localeCompare(b.id))
      const at = shelf(nodes, GAP / 2, true, 2.5)
      parts.push(normalize(new Map(nodes.map((n, i) => [n.id, at[i]])), model))
    }
    return pack(parts)
  }
  const options: Record<Exclude<LayoutId, 'grid' | 'layered-lr' | 'layered-tb'>, LayoutOptions> = {
    organic: {
      name: 'fcose',
      quality: 'proof',
      randomize: true,
      animate: false,
      nodeDimensionsIncludeLabels: false,
      packComponents: true,
      nodeRepulsion: () => 12000,
      idealEdgeLength: () => 140,
      edgeElasticity: () => 0.3,
      nodeSeparation: 80,
      numIter: 4000,
      tile: true,
      tilingPaddingVertical: 30,
      tilingPaddingHorizontal: 30,
    } as LayoutOptions,
    tree: {
      name: 'breadthfirst',
      directed: true,
      spacingFactor: 1.1,
      avoidOverlap: true,
      grid: false,
      // Wurzeln: Tabellen, auf die verwiesen wird, die selbst aber auf nichts verweisen.
      roots: model.nodes
        .filter((n) => !model.edges.some((e) => e.from === n.id && e.to !== n.id))
        .map((n) => `#${cssId(n.id)}`)
        .join(','),
    } as LayoutOptions,
    concentric: {
      name: 'concentric',
      avoidOverlap: true,
      minNodeSpacing: 30,
      spacingFactor: 0.9,
      concentric: (n: cytoscape.NodeSingular) => n.degree(false),
      levelWidth: () => 2,
    } as LayoutOptions,
    circle: { name: 'circle', avoidOverlap: true, spacingFactor: 0.9 } as LayoutOptions,
  }
  return normalize(run(model, ids, options[id]), model).pos
}

/** Ids für Selektoren: Cytoscape erlaubt dort nicht jedes Zeichen. */
const cssId = (id: string): string => `n${[...id].map((c) => c.charCodeAt(0).toString(36)).join('_')}`

function run(model: DiagramModel, ids: string[], options: LayoutOptions): Positions {
  const set = new Set(ids)
  const cy = cytoscape({
    headless: true,
    styleEnabled: true,
    style: [{ selector: 'node', style: { width: 'data(w)', height: 'data(h)', shape: 'rectangle' } }],
    elements: [
      ...ids.map((id) => {
        const n = model.byId.get(id)!
        return { data: { id: cssId(id), w: n.w, h: n.h } }
      }),
      ...model.edges
        .filter((e) => e.from !== e.to && set.has(e.from) && set.has(e.to))
        .map((e, i) => ({
          // Ziel → Fremdschlüssel: referenzierte Tabellen stehen vorn bzw. oben (Ebenen) oder sind Wurzeln (Baum).
          data: { id: `e${i}`, source: cssId(e.to), target: cssId(e.from) },
        })),
    ],
  })
  // Ohne Tabellen, die nur referenziert werden (lauter Kreise), sucht sich der Baum die Wurzeln selbst.
  if (options.name === 'breadthfirst' && !(options as { roots?: string }).roots)
    delete (options as { roots?: string }).roots
  cy.layout(options).run()
  const out: Positions = new Map()
  for (const id of ids) {
    const n = model.byId.get(id)!
    const p = cy.getElementById(cssId(id)).position()
    out.set(id, { x: p.x - n.w / 2, y: p.y - n.h / 2 })
  }
  cy.destroy()
  return out
}

/** Verschiebt nach (0,0) und liefert die Größe. */
function normalize(pos: Positions, model: DiagramModel): { pos: Positions; w: number; h: number } {
  let x1 = Infinity
  let y1 = Infinity
  let x2 = -Infinity
  let y2 = -Infinity
  for (const [id, p] of pos) {
    const n = model.byId.get(id)!
    x1 = Math.min(x1, p.x)
    y1 = Math.min(y1, p.y)
    x2 = Math.max(x2, p.x + n.w)
    y2 = Math.max(y2, p.y + n.h)
  }
  for (const p of pos.values()) {
    p.x -= x1
    p.y -= y1
  }
  return { pos, w: x2 - x1, h: y2 - y1 }
}

function pack(parts: { pos: Positions; w: number; h: number }[]): Positions {
  const at = shelf(parts, GAP * 1.5, false, 1.6)
  const out: Positions = new Map()
  parts.forEach((part, i) => {
    for (const [id, p] of part.pos) out.set(id, { x: p.x + at[i].x, y: p.y + at[i].y })
  })
  return out
}

/** Neue Knoten ohne Position rechts neben die vorhandenen legen (wenn nicht neu angeordnet wird). */
export function placeNew(model: DiagramModel, pos: Map<string, Point>): void {
  const missing = model.nodes.filter((n) => !pos.has(n.id))
  if (!missing.length) return
  let x2 = 0
  let y1 = Infinity
  for (const [id, p] of pos) {
    const n = model.byId.get(id)
    if (!n) continue
    x2 = Math.max(x2, p.x + n.w)
    y1 = Math.min(y1, p.y)
  }
  const at = shelf(missing, GAP / 2, true, 0.6)
  missing.forEach((n, i) =>
    pos.set(n.id, { x: x2 + GAP * 2 + at[i].x, y: (y1 === Infinity ? 0 : y1) + at[i].y }),
  )
}
