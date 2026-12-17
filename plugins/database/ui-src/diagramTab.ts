// Reiter „Diagramm“ eines Schemas: ER-Diagramm mit automatischer Anordnung, Suche, Auswahl der Tabellen und Export.
// Stand je Verbindung und Schema in localStorage (sichtbare Tabellen, Optionen, Positionen).
import type { ConnectionConfig, DbObject, SchemaGraph } from '../shared/protocol'
import { LAYOUTS, layout, placeNew, type LayoutId } from './diagram/layout'
import {
  bounds,
  buildModel,
  candidates,
  DEFAULT_OPTIONS,
  fileName,
  neighbors,
  type Box,
  type ColumnMode,
  type DiagramModel,
  type DiagramOptions,
  type EdgeLabel,
  type Point,
} from './diagram/model'
import { toPdf } from './diagram/pdf'
import {
  exportScene,
  fromBase64,
  latin1ToBase64,
  LIVE,
  measure,
  PAPER,
  resolved,
  svgToPng,
  toElements,
} from './diagram/render'
import { edgePrims, nodePrims, toSvg } from './diagram/scene'
import { contextMenu, h, icon } from './dom'
import { num, t } from './i18n'
import { call } from './rpc'

const NS = 'http://www.w3.org/2000/svg'
const HISTORY = 50

interface Saved {
  /** null = alle Tabellen. */
  visible: string[] | null
  options: DiagramOptions
  layout: LayoutId
  auto: boolean
  light: boolean
  positions: Record<string, [number, number]>
}

interface Snapshot {
  visible: string[]
  positions: [string, Point][]
}

export interface DiagramHandlers {
  openTable(schema: string, obj: DbObject): void
}

export class DiagramTab {
  readonly el: HTMLElement
  private graph: SchemaGraph | null = null
  private model: DiagramModel | null = null
  private visible = new Set<string>()
  private pos = new Map<string, Point>()
  private options: DiagramOptions = { ...DEFAULT_OPTIONS }
  private layoutId: LayoutId = 'layered-lr'
  private auto = true
  private light = true
  private selected = new Set<string>()
  private query = ''
  private hits: Map<string, Set<string>> | null = null
  private hitIndex = -1
  private hover: string | null = null
  private view = { x: 40, y: 40, k: 1 }
  private undo: Snapshot[] = []
  private redo: Snapshot[] = []
  private pendingReveal: string | null
  private saveTimer = 0

  private readonly svg: SVGSVGElement
  private readonly viewport: SVGGElement
  private readonly edgeLayer: SVGGElement
  private readonly nodeLayer: SVGGElement
  private readonly labelLayer: SVGGElement
  private readonly canvasEl: HTMLElement
  private readonly messageEl: HTMLElement
  private readonly status: HTMLElement
  private readonly search: HTMLInputElement
  private readonly searchCount: HTMLElement
  private readonly panel: HTMLElement
  private readonly list: HTMLElement
  private readonly panelHead: HTMLElement
  private readonly layoutSel: HTMLSelectElement
  private readonly columnsSel: HTMLSelectElement
  private readonly labelSel: HTMLSelectElement
  private readonly undoBtn: HTMLButtonElement
  private readonly marquee: HTMLElement
  private nodeEls = new Map<string, SVGGElement>()

  constructor(
    private readonly conn: ConnectionConfig,
    private readonly schema: string,
    private readonly handlers: DiagramHandlers,
    reveal: string | null = null,
  ) {
    this.pendingReveal = reveal
    this.restore()

    const select = <T extends string>(
      values: readonly T[],
      label: (v: T) => string,
      value: T,
      title: string,
      onChange: (v: T) => void,
    ): HTMLSelectElement => {
      const s = h(
        'select',
        { title, onchange: () => onChange(s.value as T) },
        ...values.map((v) => h('option', { value: v }, label(v))),
      )
      s.value = value
      return s
    }
    this.layoutSel = select(
      LAYOUTS,
      (v) => t(`diagram.layout.${v}`),
      this.layoutId,
      t('diagram.layout'),
      (v) => {
        this.layoutId = v
        this.arrange()
      },
    )
    this.columnsSel = select<ColumnMode>(
      ['none', 'keys', 'all'],
      (v) => t(`diagram.columns.${v}`),
      this.options.columns,
      t('diagram.columns'),
      (v) => {
        this.options.columns = v
        this.rebuild(this.auto)
      },
    )
    this.labelSel = select<EdgeLabel>(
      ['none', 'name', 'columns'],
      (v) => t(`diagram.label.${v}`),
      this.options.edgeLabel,
      t('diagram.label'),
      (v) => {
        this.options.edgeLabel = v
        this.rebuild(false)
      },
    )
    this.search = h('input', {
      class: 'diagram-search',
      placeholder: t('diagram.search'),
      spellcheck: 'false',
      oninput: () => this.setQuery(this.search.value),
      onkeydown: (e) => {
        const k = (e as KeyboardEvent).key
        if (k === 'Enter') {
          e.preventDefault()
          this.nextHit((e as KeyboardEvent).shiftKey ? -1 : 1)
        } else if (k === 'Escape') {
          this.search.value = ''
          this.setQuery('')
          this.canvasEl.focus()
        }
      },
    })
    this.searchCount = h('span', { class: 'search-count muted' })
    this.status = h('span', { class: 'status muted' })
    this.undoBtn = h(
      'button',
      { class: 'icon-btn', title: t('diagram.undo'), disabled: true, onclick: () => this.step(-1) },
      icon('undo', 13),
    )

    this.svg = document.createElementNS(NS, 'svg')
    this.svg.setAttribute('class', 'erd-svg')
    this.viewport = document.createElementNS(NS, 'g')
    this.edgeLayer = document.createElementNS(NS, 'g')
    this.nodeLayer = document.createElementNS(NS, 'g')
    this.labelLayer = document.createElementNS(NS, 'g')
    this.labelLayer.setAttribute('class', 'erd-labels')
    this.viewport.append(this.edgeLayer, this.nodeLayer, this.labelLayer)
    this.svg.append(this.viewport)
    this.marquee = h('div', { class: 'erd-marquee', hidden: true })
    this.messageEl = h('div', { class: 'erd-message', hidden: true })
    this.canvasEl = h('div', { class: 'erd-canvas', tabindex: 0 }, this.messageEl, this.marquee)
    this.canvasEl.prepend(this.svg)

    this.panelHead = h('div', { class: 'erd-panel-count muted' })
    this.list = h('div', { class: 'erd-list' })
    this.panel = h(
      'aside',
      { class: 'erd-panel', hidden: localStorage.getItem('diagram:panel') === 'off' },
      h(
        'div',
        { class: 'erd-panel-head' },
        h('span', { class: 'title' }, t('diagram.tables')),
        this.panelHead,
        h('span', { class: 'spacer' }),
        h(
          'button',
          {
            class: 'small',
            title: t('diagram.showAllHint'),
            onclick: () => this.setVisible(this.allNames()),
          },
          t('diagram.all'),
        ),
        h('button', { class: 'small', onclick: () => this.setVisible([]) }, t('diagram.none')),
      ),
      this.list,
    )

    const zoom = (f: number): void => {
      const r = this.svg.getBoundingClientRect()
      this.zoomAt(r.width / 2, r.height / 2, f)
    }
    this.el = h(
      'section',
      { class: 'pane diagram-pane' },
      h(
        'div',
        { class: 'toolbar' },
        icon('layout', 14),
        this.layoutSel,
        h(
          'button',
          { class: 'icon-btn', title: t('diagram.arrange'), onclick: () => this.arrange() },
          icon('refresh', 13),
        ),
        h('span', { class: 'sep' }),
        this.columnsSel,
        this.labelSel,
        h('span', { class: 'sep' }),
        h('label', { class: 'filter diagram-filter' }, icon('search', 13), this.search, this.searchCount),
        this.undoBtn,
        h('span', { class: 'spacer' }),
        this.status,
        h(
          'button',
          { class: 'icon-btn', title: t('diagram.zoomOut'), onclick: () => zoom(1 / 1.25) },
          icon('minus', 13),
        ),
        h(
          'button',
          { class: 'icon-btn', title: t('diagram.zoomIn'), onclick: () => zoom(1.25) },
          icon('plus', 13),
        ),
        h(
          'button',
          { class: 'icon-btn', title: t('diagram.fit'), onclick: () => this.fit() },
          icon('fit', 13),
        ),
        h(
          'button',
          { class: 'icon-btn', title: t('diagram.more'), onclick: (e) => this.moreMenu(e as MouseEvent) },
          icon('more', 13),
        ),
        h(
          'button',
          { class: 'small', onclick: (e) => this.exportMenu(e as MouseEvent) },
          icon('download', 12),
          t('diagram.export'),
        ),
        h(
          'button',
          {
            class: 'icon-btn',
            title: t('diagram.tableList'),
            onclick: () => {
              this.panel.hidden = !this.panel.hidden
              localStorage.setItem('diagram:panel', this.panel.hidden ? 'off' : 'on')
            },
          },
          icon('sidebar', 13),
        ),
      ),
      h('div', { class: 'erd-body' }, this.canvasEl, this.panel),
    )
    this.wire()
    void this.load()
  }

  get title(): string {
    return this.schema
  }

  get saved(): { schema: string } {
    return { schema: this.schema }
  }

  focus(): void {
    this.canvasEl.focus({ preventScroll: true })
    // Erst sichtbar hat die Fläche eine Größe: beim ersten Einblenden einpassen.
    if (this.model && this.needsFit) requestAnimationFrame(() => this.fit())
  }

  /** Tabelle zeigen (aus dem Baum): fehlt sie im Diagramm, kommt sie dazu. */
  reveal(table: string): void {
    if (!this.graph) return void (this.pendingReveal = table)
    if (!this.visible.has(table)) this.setVisible([...this.visible, table])
    this.selected = new Set([table])
    this.draw()
    requestAnimationFrame(() => this.center(table))
  }

  // ---------- Laden & Zustand ----------

  private get storageKey(): string {
    return `diagram:${this.conn.id}:${this.schema}`
  }

  private restore(): void {
    try {
      const s = JSON.parse(localStorage.getItem(this.storageKey) ?? 'null') as Saved | null
      if (!s) return
      this.options = { ...DEFAULT_OPTIONS, ...s.options }
      if ((LAYOUTS as readonly string[]).includes(s.layout)) this.layoutId = s.layout
      this.auto = s.auto ?? true
      this.light = s.light ?? true
      this.pos = new Map(Object.entries(s.positions ?? {}).map(([k, [x, y]]) => [k, { x, y }]))
      this.savedVisible = s.visible
    } catch {
      // alter Stand – neu anfangen
    }
  }

  private savedVisible: string[] | null = null

  private persist(): void {
    clearTimeout(this.saveTimer)
    this.saveTimer = window.setTimeout(() => {
      const all = this.allNames()
      const saved: Saved = {
        visible:
          all.length === this.visible.size && all.every((n) => this.visible.has(n))
            ? null
            : [...this.visible],
        options: this.options,
        layout: this.layoutId,
        auto: this.auto,
        light: this.light,
        positions: Object.fromEntries(
          [...this.pos]
            .filter(([k]) => this.visible.has(k))
            .map(([k, p]) => [k, [Math.round(p.x), Math.round(p.y)]]),
        ),
      }
      try {
        localStorage.setItem(this.storageKey, JSON.stringify(saved))
      } catch {
        // voll – nicht schlimm, beim nächsten Öffnen wird neu angeordnet
      }
    }, 300)
  }

  private allNames(): string[] {
    return this.graph ? candidates(this.graph, this.options).map((x) => x.name) : []
  }

  private async load(): Promise<void> {
    this.message(t('loading'))
    try {
      this.graph = await call<SchemaGraph>({ type: 'graph', connId: this.conn.id, schema: this.schema })
    } catch (e) {
      return this.message((e as Error).message, true)
    }
    const names = new Set(this.graph.tables.map((x) => x.name))
    const saved = this.savedVisible?.filter((n) => names.has(n))
    this.visible = new Set(saved ?? this.allNames())
    this.message(null)
    // Gespeicherte Positionen behalten; fehlen welche, ordnet „automatisch“ alles neu, sonst kommen Neue dazu.
    const known = [...this.visible].filter((n) => this.pos.has(n)).length
    this.rebuild(known === 0 || (known < this.visible.size && this.auto), true)
    if (this.pendingReveal) {
      const r = this.pendingReveal
      this.pendingReveal = null
      this.reveal(r)
    }
  }

  /** Neu laden (z. B. nach Änderungen am Schema). */
  async reload(): Promise<void> {
    this.model = null
    this.savedVisible = [...this.visible]
    await this.load()
  }

  private message(text: string | null, error = false): void {
    this.messageEl.hidden = text === null
    this.messageEl.textContent = text ?? ''
    this.messageEl.classList.toggle('error', error)
  }

  // ---------- Modell, Anordnung ----------

  private needsFit = true

  /** Modell neu bauen; `relayout` ordnet alles neu an, sonst bleiben Positionen und Neue kommen dazu. */
  private rebuild(relayout: boolean, fit = false): void {
    if (!this.graph) return
    this.model = buildModel(this.graph, this.visible, this.options, measure)
    if (relayout) this.runLayout()
    else placeNew(this.model, this.pos)
    this.draw()
    if (fit || relayout) this.fitSoon()
    this.persist()
  }

  private arrange(): void {
    if (!this.model) return
    this.snapshot()
    this.runLayout()
    this.draw()
    this.fitSoon()
    this.persist()
  }

  private runLayout(): void {
    if (!this.model) return
    for (const [id, p] of layout(this.model, this.layoutId)) this.pos.set(id, p)
  }

  private fitSoon(): void {
    this.needsFit = true
    requestAnimationFrame(() => this.fit())
  }

  private setVisible(names: Iterable<string>, relayout = this.auto): void {
    this.snapshot()
    this.visible = new Set(names)
    for (const id of [...this.selected]) if (!this.visible.has(id)) this.selected.delete(id)
    this.rebuild(relayout)
  }

  private snapshot(): void {
    this.undo.push({ visible: [...this.visible], positions: [...this.pos].map(([k, p]) => [k, { ...p }]) })
    if (this.undo.length > HISTORY) this.undo.shift()
    this.redo = []
    this.undoBtn.disabled = false
  }

  private step(dir: -1 | 1): void {
    const from = dir < 0 ? this.undo : this.redo
    const to = dir < 0 ? this.redo : this.undo
    const s = from.pop()
    if (!s) return
    to.push({ visible: [...this.visible], positions: [...this.pos].map(([k, p]) => [k, { ...p }]) })
    this.visible = new Set(s.visible)
    this.pos = new Map(s.positions)
    this.undoBtn.disabled = !this.undo.length
    this.rebuild(false)
  }

  // ---------- Zeichnen ----------

  private box(id: string): Box {
    const n = this.model!.byId.get(id)!
    const p = this.pos.get(id)!
    return { x: p.x, y: p.y, w: n.w, h: n.h }
  }

  private draw(): void {
    const model = this.model
    if (!model) return
    this.nodeEls.clear()
    const nodes: SVGGElement[] = []
    for (const n of model.nodes) {
      const g = document.createElementNS(NS, 'g')
      g.setAttribute('class', 'erd-node')
      g.dataset.id = n.id
      g.append(
        ...toElements(nodePrims(n, { types: this.options.types, hits: this.hits?.get(n.id) }, measure), LIVE),
      )
      const sel = document.createElementNS(NS, 'rect')
      sel.setAttribute('class', 'erd-sel')
      sel.setAttribute('x', '-3')
      sel.setAttribute('y', '-3')
      sel.setAttribute('width', String(n.w + 6))
      sel.setAttribute('height', String(n.h + 6))
      sel.setAttribute('rx', '8')
      g.append(sel)
      this.nodeEls.set(n.id, g)
      nodes.push(g)
    }
    this.nodeLayer.replaceChildren(...nodes)
    this.placeNodes()
    this.drawEdges()
    this.decorate()
    this.updateStatus()
    this.renderList()
  }

  private placeNodes(ids?: Iterable<string>): void {
    for (const id of ids ?? this.nodeEls.keys()) {
      const p = this.pos.get(id)
      if (p) this.nodeEls.get(id)?.setAttribute('transform', `translate(${p.x} ${p.y})`)
    }
  }

  private drawEdges(): void {
    const model = this.model
    if (!model) return
    const rows = this.options.columns !== 'none'
    const els: SVGGElement[] = []
    const labels: SVGGElement[] = []
    for (const e of model.edges) {
      const g = document.createElementNS(NS, 'g')
      g.setAttribute('class', 'erd-edge')
      g.dataset.from = e.from
      g.dataset.to = e.to
      const { prims, labels: lp } = edgePrims(e, this.box(e.from), this.box(e.to), rows, measure)
      if (lp.length) {
        const l = document.createElementNS(NS, 'g')
        l.dataset.from = e.from
        l.dataset.to = e.to
        l.append(...toElements(lp, LIVE))
        labels.push(l)
      }
      const title = document.createElementNS(NS, 'title')
      title.textContent = `${e.fk.name}\n${e.from}(${e.fk.columns.join(', ')}) → ${e.to}(${e.fk.refColumns.join(', ')})`
      g.append(title, ...toElements(prims, LIVE))
      els.push(g)
    }
    this.edgeLayer.replaceChildren(...els)
    this.labelLayer.replaceChildren(...labels)
    this.decorate()
  }

  /** Auswahl, Suchtreffer und hervorgehobene Kanten als Klassen. */
  private decorate(): void {
    const searching = this.hits !== null
    for (const [id, g] of this.nodeEls) {
      g.classList.toggle('selected', this.selected.has(id))
      g.classList.toggle('dim', searching && !this.hits!.has(id))
    }
    const focus = new Set(this.selected)
    if (this.hover) focus.add(this.hover)
    for (const g of this.edgeLayer.children as HTMLCollectionOf<SVGGElement>) {
      const { from, to } = g.dataset
      g.classList.toggle('hot', focus.has(from!) || focus.has(to!))
      g.classList.toggle('dim', searching && !(this.hits!.has(from!) && this.hits!.has(to!)))
    }
    for (const g of this.labelLayer.children as HTMLCollectionOf<SVGGElement>) {
      const { from, to } = g.dataset
      g.classList.toggle('dim', searching && !(this.hits!.has(from!) && this.hits!.has(to!)))
    }
  }

  private applyView(): void {
    const { x, y, k } = this.view
    this.viewport.setAttribute('transform', `translate(${x} ${y}) scale(${k})`)
    this.canvasEl.style.setProperty('--grid', `${24 * k}px`)
    this.canvasEl.style.backgroundPosition = `${x}px ${y}px`
  }

  private fit(): void {
    const model = this.model
    const r = this.svg.getBoundingClientRect()
    if (!model || !model.nodes.length || !r.width) return
    this.needsFit = false
    const b = bounds(model.nodes.map((n) => this.box(n.id)))
    const m = 32
    const k = Math.min(1.25, Math.max(0.05, Math.min((r.width - m * 2) / b.w, (r.height - m * 2) / b.h)))
    this.view = { k, x: (r.width - b.w * k) / 2 - b.x * k, y: (r.height - b.h * k) / 2 - b.y * k }
    this.applyView()
  }

  private center(id: string): void {
    const r = this.svg.getBoundingClientRect()
    if (!this.pos.has(id) || !r.width) return
    const b = this.box(id)
    const k = Math.max(this.view.k, 0.8)
    this.view = { k, x: r.width / 2 - (b.x + b.w / 2) * k, y: r.height / 2 - (b.y + b.h / 2) * k }
    this.needsFit = false
    this.applyView()
  }

  private zoomAt(sx: number, sy: number, f: number): void {
    const k = Math.min(3, Math.max(0.05, this.view.k * f))
    const wx = (sx - this.view.x) / this.view.k
    const wy = (sy - this.view.y) / this.view.k
    this.view = { k, x: sx - wx * k, y: sy - wy * k }
    this.needsFit = false
    this.applyView()
  }

  private updateStatus(): void {
    const m = this.model
    if (!m || !this.graph) return void (this.status.textContent = '')
    this.status.textContent = t('diagram.status', {
      tables: m.nodes.length,
      relations: m.edges.length,
    })
  }

  // ---------- Tabellenliste ----------

  private renderList(): void {
    if (!this.graph) return
    const all = candidates(this.graph, this.options)
    const q = this.query
    const degree = new Map<string, number>()
    for (const fk of this.graph.foreignKeys) {
      degree.set(fk.table, (degree.get(fk.table) ?? 0) + 1)
      if (!fk.refSchema) degree.set(fk.refTable, (degree.get(fk.refTable) ?? 0) + 1)
    }
    this.panelHead.textContent = t('diagram.countOf', { n: this.visible.size, total: all.length })
    const rows = all
      .filter((x) => !q || x.name.toLowerCase().includes(q))
      .map((x) => {
        const on = this.visible.has(x.name)
        const box = h('input', {
          type: 'checkbox',
          checked: on,
          onchange: () => {
            const next = new Set(this.visible)
            if (box.checked) next.add(x.name)
            else next.delete(x.name)
            this.setVisible(next)
          },
        })
        return h(
          'div',
          {
            class: `erd-item${on ? '' : ' off'}${this.selected.has(x.name) ? ' selected' : ''}`,
            title: x.name,
          },
          box,
          h(
            'span',
            {
              class: 'label',
              onclick: () => (on ? this.selectAndCenter(x.name) : this.reveal(x.name)),
              ondblclick: () => this.handlers.openTable(this.schema, { name: x.name, kind: x.kind }),
            },
            x.name,
          ),
          degree.get(x.name)
            ? h('span', { class: 'detail muted', title: t('diagram.relations') }, String(degree.get(x.name)))
            : null,
        )
      })
    this.list.replaceChildren(...(rows.length ? rows : [h('div', { class: 'muted pad' }, t('tree.noMatch'))]))
  }

  private selectAndCenter(id: string): void {
    this.selected = new Set([id])
    this.decorate()
    this.renderList()
    this.center(id)
  }

  // ---------- Suche ----------

  private setQuery(raw: string): void {
    this.query = raw.trim().toLowerCase()
    this.hitIndex = -1
    if (!this.query || !this.model) this.hits = null
    else {
      this.hits = new Map()
      for (const n of this.model.nodes) {
        const cols = new Set(
          n.table.columns.filter((c) => c.name.toLowerCase().includes(this.query)).map((c) => c.name),
        )
        if (n.id.toLowerCase().includes(this.query) || cols.size) this.hits.set(n.id, cols)
      }
    }
    this.searchCount.textContent = this.hits ? num(this.hits.size) : ''
    this.draw()
    // Genau ein Treffer: gleich hin.
    if (this.hits?.size === 1) this.nextHit(1)
  }

  private nextHit(dir: 1 | -1): void {
    if (!this.hits?.size || !this.model) {
      // Nicht im Diagramm, aber im Schema: anbieten, die Tabelle aufzunehmen.
      const name =
        this.allNames().find((n) => n.toLowerCase() === this.query) ??
        this.allNames().find((n) => n.toLowerCase().includes(this.query))
      if (name && this.query) this.reveal(name)
      return
    }
    // Treffer im Namen zuerst, dann in Spalten; in der Reihenfolge von oben links.
    const ids = [...this.hits.keys()].sort((a, b) => {
      const an = a.toLowerCase().includes(this.query) ? 0 : 1
      const bn = b.toLowerCase().includes(this.query) ? 0 : 1
      if (an !== bn) return an - bn
      const pa = this.pos.get(a)!
      const pb = this.pos.get(b)!
      return pa.y - pb.y || pa.x - pb.x
    })
    this.hitIndex = (this.hitIndex + dir + ids.length) % ids.length
    this.searchCount.textContent = `${this.hitIndex + 1}/${ids.length}`
    this.selectAndCenter(ids[this.hitIndex])
  }

  // ---------- Bedienung ----------

  private world(e: { clientX: number; clientY: number }): Point {
    const r = this.svg.getBoundingClientRect()
    return {
      x: (e.clientX - r.left - this.view.x) / this.view.k,
      y: (e.clientY - r.top - this.view.y) / this.view.k,
    }
  }

  private nodeAt(target: EventTarget | null): string | null {
    const g = (target as Element | null)?.closest?.('.erd-node') as SVGGElement | null
    return g?.dataset.id ?? null
  }

  private wire(): void {
    const c = this.canvasEl
    c.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault()
        const r = this.svg.getBoundingClientRect()
        if (e.ctrlKey || e.metaKey)
          this.zoomAt(e.clientX - r.left, e.clientY - r.top, Math.exp(-e.deltaY * 0.01))
        else {
          this.view.x -= e.deltaX
          this.view.y -= e.deltaY
          this.applyView()
        }
      },
      { passive: false },
    )

    c.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return
      c.focus({ preventScroll: true })
      const id = this.nodeAt(e.target)
      const x0 = e.clientX
      const y0 = e.clientY
      let moved = false
      c.setPointerCapture(e.pointerId)
      let move: (m: PointerEvent) => void
      let up: (m: PointerEvent) => void = () => undefined
      const additive = e.metaKey || e.shiftKey

      if (id) {
        // Knoten: auswählen und (mit der übrigen Auswahl) verschieben.
        if (!this.selected.has(id) && !additive) this.selected = new Set([id])
        const dragged = this.selected.has(id) ? [...this.selected] : [id]
        const start = new Map(dragged.map((d) => [d, { ...this.pos.get(d)! }]))
        let snap = false
        move = (m) => {
          const dx = (m.clientX - x0) / this.view.k
          const dy = (m.clientY - y0) / this.view.k
          if (!moved && Math.hypot(m.clientX - x0, m.clientY - y0) < 3) return
          if (!snap) {
            this.snapshot()
            snap = true
          }
          moved = true
          for (const [d, p] of start) this.pos.set(d, { x: p.x + dx, y: p.y + dy })
          this.placeNodes(dragged)
          this.drawEdges()
        }
        up = () => {
          if (!moved && additive) {
            if (this.selected.has(id) && this.selected.size > 1) this.selected.delete(id)
            else this.selected.add(id)
          } else if (!moved) this.selected = new Set([id])
          if (moved) this.persist()
          this.decorate()
          this.renderList()
        }
        this.decorate()
      } else if (e.shiftKey) {
        // Rahmen aufziehen: Auswahl ergänzen.
        const r = c.getBoundingClientRect()
        const a = this.world(e)
        move = (m) => {
          moved = true
          const x = Math.min(m.clientX, x0) - r.left
          const y = Math.min(m.clientY, y0) - r.top
          Object.assign(this.marquee.style, {
            left: `${x}px`,
            top: `${y}px`,
            width: `${Math.abs(m.clientX - x0)}px`,
            height: `${Math.abs(m.clientY - y0)}px`,
          })
          this.marquee.hidden = false
        }
        up = (m) => {
          this.marquee.hidden = true
          if (!moved || !this.model) return
          const b = this.world(m)
          const x1 = Math.min(a.x, b.x)
          const x2 = Math.max(a.x, b.x)
          const y1 = Math.min(a.y, b.y)
          const y2 = Math.max(a.y, b.y)
          for (const n of this.model.nodes) {
            const bx = this.box(n.id)
            if (bx.x < x2 && bx.x + bx.w > x1 && bx.y < y2 && bx.y + bx.h > y1) this.selected.add(n.id)
          }
          this.decorate()
          this.renderList()
        }
      } else {
        // Fläche: verschieben; Klick ohne Bewegung hebt die Auswahl auf.
        const v0 = { ...this.view }
        c.classList.add('panning')
        move = (m) => {
          if (!moved && Math.hypot(m.clientX - x0, m.clientY - y0) < 3) return
          moved = true
          this.view.x = v0.x + m.clientX - x0
          this.view.y = v0.y + m.clientY - y0
          this.applyView()
        }
        up = () => {
          c.classList.remove('panning')
          if (!moved && this.selected.size) {
            this.selected.clear()
            this.decorate()
            this.renderList()
          }
          if (moved) this.needsFit = false
        }
      }
      const done = (m: PointerEvent): void => {
        c.removeEventListener('pointermove', move)
        c.removeEventListener('pointerup', done)
        c.removeEventListener('pointercancel', done)
        up(m)
      }
      c.addEventListener('pointermove', move)
      c.addEventListener('pointerup', done)
      c.addEventListener('pointercancel', done)
    })

    c.addEventListener('pointerover', (e) => {
      const id = this.nodeAt(e.target)
      if (id !== this.hover) {
        this.hover = id
        this.decorate()
      }
    })
    c.addEventListener('pointerleave', () => {
      this.hover = null
      this.decorate()
    })

    c.addEventListener('dblclick', (e) => {
      const id = this.nodeAt(e.target)
      const n = id ? this.model?.byId.get(id) : null
      if (n) this.handlers.openTable(this.schema, { name: n.id, kind: n.table.kind })
      else this.fit()
    })

    c.addEventListener('contextmenu', (e) => {
      e.preventDefault()
      const id = this.nodeAt(e.target)
      if (id && !this.selected.has(id)) {
        this.selected = new Set([id])
        this.decorate()
        this.renderList()
      }
      if (id) this.nodeMenu(e, id)
      else this.canvasMenu(e)
    })

    c.addEventListener('keydown', (e) => {
      const mod = e.metaKey || e.ctrlKey
      if ((e.key === 'Delete' || e.key === 'Backspace') && this.selected.size) {
        e.preventDefault()
        this.removeSelected()
      } else if (e.key === 'Escape') {
        this.selected.clear()
        if (this.query) {
          this.search.value = ''
          this.setQuery('')
        } else this.decorate()
        this.renderList()
      } else if (mod && e.key.toLowerCase() === 'a') {
        e.preventDefault()
        this.selected = new Set(this.model?.nodes.map((n) => n.id) ?? [])
        this.decorate()
        this.renderList()
      } else if (mod && e.key.toLowerCase() === 'f') {
        e.preventDefault()
        this.search.focus()
        this.search.select()
      } else if (mod && e.key.toLowerCase() === 'z') {
        e.preventDefault()
        this.step(e.shiftKey ? 1 : -1)
      }
    })

    new ResizeObserver(() => {
      if (this.needsFit && this.model) this.fit()
    }).observe(this.canvasEl)
  }

  private removeSelected(): void {
    const next = [...this.visible].filter((n) => !this.selected.has(n))
    this.selected.clear()
    this.setVisible(next)
  }

  private nodeMenu(e: MouseEvent, id: string): void {
    const n = this.model?.byId.get(id)
    if (!n || !this.graph) return
    const sel = [...this.selected]
    const many = sel.length > 1
    const near = neighbors(this.graph, sel)
    const missing = [...near].filter((x) => !this.visible.has(x))
    contextMenu(e.clientX, e.clientY, [
      {
        label: t('tree.openData'),
        run: () => this.handlers.openTable(this.schema, { name: n.id, kind: n.table.kind }),
      },
      null,
      {
        label: many ? t('diagram.removeN', { n: sel.length }) : t('diagram.remove'),
        run: () => this.removeSelected(),
        danger: true,
      },
      { label: t('diagram.keepOnly'), run: () => this.setVisible(sel) },
      { label: t('diagram.keepWithNeighbors'), run: () => this.setVisible([...sel, ...near]) },
      missing.length
        ? {
            label: t('diagram.addNeighbors', { n: missing.length }),
            run: () => this.setVisible([...this.visible, ...missing]),
          }
        : null,
      null,
      {
        label: t('tree.copyName'),
        run: () => void navigator.clipboard.writeText(many ? sel.join('\n') : id),
      },
    ])
  }

  private canvasMenu(e: MouseEvent): void {
    const hidden = this.allNames().length - this.visible.size
    contextMenu(e.clientX, e.clientY, [
      { label: t('diagram.arrange'), run: () => this.arrange() },
      { label: t('diagram.fit'), run: () => this.fit() },
      hidden
        ? { label: t('diagram.showAll', { n: hidden }), run: () => this.setVisible(this.allNames()) }
        : null,
      this.undo.length ? { label: t('diagram.undo'), run: () => this.step(-1) } : null,
      this.redo.length ? { label: t('diagram.redo'), run: () => this.step(1) } : null,
      null,
      { label: t('diagram.reload'), run: () => void this.reload() },
    ])
  }

  private moreMenu(e: MouseEvent): void {
    const check = (on: boolean, label: string): string => `${on ? '✓' : '\u2003'}  ${label}`
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect()
    contextMenu(r.left, r.bottom + 4, [
      {
        label: check(this.options.types, t('diagram.types')),
        run: () => {
          this.options.types = !this.options.types
          this.rebuild(this.auto && this.options.columns !== 'none')
        },
      },
      {
        label: check(this.options.views, t('diagram.views')),
        run: () => {
          this.options.views = !this.options.views
          const views =
            this.graph?.tables.filter((x) => x.kind !== 'table' && x.kind !== 'foreign').map((x) => x.name) ??
            []
          // Views gleich zeigen bzw. aus dem Diagramm nehmen.
          this.setVisible(
            this.options.views
              ? [...this.visible, ...views]
              : [...this.visible].filter((v) => !views.includes(v)),
          )
        },
      },
      {
        label: check(this.auto, t('diagram.auto')),
        run: () => {
          this.auto = !this.auto
          this.persist()
        },
      },
      null,
      { label: t('diagram.reload'), run: () => void this.reload() },
    ])
  }

  // ---------- Export ----------

  private exportMenu(e: MouseEvent): void {
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect()
    const empty = !this.model?.nodes.length
    const item = (label: string, run: () => Promise<void>): { label: string; run: () => void } | null =>
      empty ? null : { label, run: () => void run().catch((err: Error) => this.flash(err.message, true)) }
    contextMenu(r.left, r.bottom + 4, [
      item(t('diagram.exportPng'), () => this.export('png')),
      item(t('diagram.exportSvg'), () => this.export('svg')),
      item(t('diagram.exportPdf'), () => this.export('pdf')),
      item(t('diagram.copyPng'), () => this.copyPng()),
      null,
      {
        label: `${this.light ? '✓' : '\u2003'}  ${t('diagram.whiteBackground')}`,
        run: () => {
          this.light = !this.light
          this.persist()
        },
      },
    ])
  }

  private scene(): {
    svg: string
    prims: ReturnType<typeof exportScene>['prims']
    box: Box
    palette: typeof PAPER
  } {
    const palette = this.light ? PAPER : resolved()
    const { prims, box } = exportScene(this.model!, this.pos, {
      types: this.options.types,
      rows: this.options.columns !== 'none',
    })
    return { svg: toSvg(prims, palette, box), prims, box, palette }
  }

  private async export(kind: 'png' | 'svg' | 'pdf'): Promise<void> {
    const s = this.scene()
    const name = `${fileName(this.conn.name, this.schema)}.${kind}`
    const req =
      kind === 'svg'
        ? { name, data: s.svg, encoding: 'utf8' as const }
        : kind === 'png'
          ? { name, data: await svgToPng(s.svg, s.box), encoding: 'base64' as const }
          : { name, data: latin1ToBase64(toPdf(s.prims, s.palette, s.box)), encoding: 'base64' as const }
    const path = await call<string | null>({ type: 'saveFile', ...req })
    if (path) this.flash(t('diagram.saved', { path }))
  }

  private async copyPng(): Promise<void> {
    const s = this.scene()
    const png = fromBase64(await svgToPng(s.svg, s.box))
    await navigator.clipboard.write([
      new ClipboardItem({ 'image/png': new Blob([png], { type: 'image/png' }) }),
    ])
    this.flash(t('diagram.copied'))
  }

  private flash(text: string, error = false): void {
    this.status.textContent = text
    this.status.classList.toggle('error', error)
    this.status.title = text
    window.setTimeout(() => {
      this.status.classList.remove('error')
      this.status.title = ''
      this.updateStatus()
    }, 4000)
  }
}
