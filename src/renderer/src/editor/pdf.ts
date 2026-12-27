// PDF-Anzeige ohne React: Seiten untereinander, gezeichnet erst in Sichtweite und wieder freigegeben, wenn sie weit weg
// sind (eine PDF mit 800 Seiten hielte sonst 800 Canvas). Über jeder Seite liegt der Text unsichtbar zum Markieren.
import { findHits, hitParts, type PageText, type PdfHit } from '@shared/pdftext'
import { fitZoom, PDF_PAD as PAD, PDF_PT as PT, zoomStep } from '@shared/zoom'
import type {
  PDFDocumentLoadingTask,
  PDFDocumentProxy,
  PDFPageProxy,
  RenderTask,
  TextLayer,
} from 'pdfjs-dist'

export interface PdfState {
  pages: number
  /** Seite in der Mitte der Sicht, ab 1. */
  page: number
  /** Zoom in Prozent der Originalgröße. */
  zoom: number
  /** Breite der Sicht bestimmt den Zoom. */
  fit: boolean
  /** Treffer der Suche und der gewählte davon (ab 1; 0 = keiner). */
  hits: number
  hit: number
  /** Die Suche liest noch Seiten. */
  searching: boolean
}

const GAP = 12
/** Obergrenze je Canvas: darüber sinkt die Auflösung statt des Speichers. */
const MAX_PIXELS = 4096 * 4096

export type PdfOpen = 'ok' | 'locked' | 'broken'

interface Slot {
  el: HTMLDivElement
  /** Größe in Punkten bei Drehung laut PDF; bis die Seite geladen ist, die der ersten. */
  w: number
  h: number
  page?: PDFPageProxy
  near: boolean
  task?: RenderTask
  text?: TextLayer
  /** Zoom, mit dem zuletzt gezeichnet wurde; 0 = leer. */
  drawn: number
  /** Zählt jeden Anlauf: ein überholter räumt nichts mehr um. */
  run: number
  /** Elemente der Textstücke, sobald der Text über der Seite liegt. */
  divs?: HTMLElement[]
  /** Stücke, in denen gerade Treffer markiert sind. */
  marked: Set<number>
}

export class PdfViewer {
  private task: PDFDocumentLoadingTask | null = null
  private doc: PDFDocumentProxy | null = null
  private slots: Slot[] = []
  private zoom = 100
  private fit = true
  private page = 1
  private gone = false
  private frame = 0
  private redraw = 0
  private texts: (Promise<PageText> | undefined)[] = []
  private query = ''
  private hits: PdfHit[] = []
  private current = -1
  private searchRun = 0
  private searching = false
  /** Der gewählte Treffer soll in die Sicht, sobald der Text seiner Seite da ist. */
  private reveal = false
  /** Meldet das Blättern als Anteil der Höhe (für zwei Stände nebeneinander). */
  onScrollRatio: ((ratio: number) => void) | null = null
  private quiet = false
  private readonly pages: HTMLDivElement
  private readonly near: IntersectionObserver
  private readonly size: ResizeObserver

  constructor(
    private readonly host: HTMLElement,
    private readonly onState: (s: PdfState) => void,
  ) {
    this.pages = document.createElement('div')
    this.pages.className = 'pdf-pages'
    this.pages.style.gap = `${GAP}px`
    this.pages.style.padding = `${PAD}px`
    host.append(this.pages)
    this.near = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          const slot = this.slots[Number((e.target as HTMLElement).dataset.page) - 1]
          if (!slot) continue
          slot.near = e.isIntersecting
          if (slot.near) void this.draw(slot)
          else this.clear(slot)
        }
      },
      { root: host, rootMargin: '150% 0px' },
    )
    this.size = new ResizeObserver(() => {
      // Versteckt (anderer Reiter) ist die Breite 0: dann bleibt alles, wie es ist.
      if (host.clientWidth <= 0) return
      if (this.fit) this.layout()
      else for (const s of this.slots) this.place(s)
    })
    this.size.observe(host)
    host.addEventListener('scroll', this.onScroll, { passive: true })
    host.addEventListener('wheel', this.onWheel, { passive: false })
  }

  async open(data: Uint8Array): Promise<PdfOpen> {
    try {
      const { openPdf } = await import('./pdfLib')
      if (this.gone) return 'broken'
      this.task = openPdf(data)
      const doc = await this.task.promise
      const first = await doc.getPage(1)
      if (this.gone) return 'broken'
      this.doc = doc
      const { width, height } = first.getViewport({ scale: 1 })
      for (let i = 1; i <= doc.numPages; i++) {
        const el = document.createElement('div')
        el.className = 'pdf-page'
        el.dataset.page = String(i)
        this.slots.push({ el, w: width, h: height, near: false, drawn: 0, run: 0, marked: new Set() })
      }
      this.slots[0].page = first
      this.pages.append(...this.slots.map((s) => s.el))
      this.layout()
      for (const s of this.slots) this.near.observe(s.el)
      return 'ok'
    } catch (e) {
      return (e as { name?: string } | null)?.name === 'PasswordException' ? 'locked' : 'broken'
    }
  }

  setFit(): void {
    this.fit = true
    this.layout()
  }

  zoomBy(dir: 1 | -1): void {
    this.fit = false
    this.zoom = zoomStep(this.zoom, dir)
    this.layout()
  }

  goTo(page: number): void {
    const slot = this.slots[Math.max(1, Math.min(this.slots.length, Math.round(page))) - 1]
    if (slot) this.host.scrollTop = slot.el.offsetTop - PAD
  }

  destroy(): void {
    this.gone = true
    cancelAnimationFrame(this.frame)
    window.clearTimeout(this.redraw)
    this.near.disconnect()
    this.size.disconnect()
    this.host.removeEventListener('scroll', this.onScroll)
    this.host.removeEventListener('wheel', this.onWheel)
    for (const s of this.slots) this.clear(s)
    void this.task?.destroy().catch(() => {})
    this.pages.remove()
  }

  /** CSS-Pixel je Punkt. */
  private get scale(): number {
    return (this.zoom / 100) * PT
  }

  private layout(): void {
    if (!this.slots.length) return
    // Nach der ersten Seite: spätere werden erst beim Blättern bekannt, der Zoom soll dabei nicht springen.
    if (this.fit) this.zoom = fitZoom(this.host.clientWidth, this.slots[0].w)
    // Die Stelle in der Mitte der Sicht bleibt beim Zoomen stehen: Seite und Anteil ihrer Höhe.
    const half = this.host.clientHeight / 2
    const anchor = this.slots[this.page - 1]
    const before = anchor.el.offsetHeight
    const part = before > 0 ? (this.host.scrollTop + half - anchor.el.offsetTop) / before : null
    for (const s of this.slots) this.place(s)
    if (part !== null) this.host.scrollTop = anchor.el.offsetTop + part * anchor.el.offsetHeight - half
    this.emit()
    // Bis neu gezeichnet ist, zeigt die Seite das alte Bild gestreckt; der Text folgt über die CSS-Variable sofort.
    window.clearTimeout(this.redraw)
    this.redraw = window.setTimeout(() => {
      for (const s of this.slots) if (s.near) void this.draw(s)
    }, 120)
  }

  private place(s: Slot): void {
    const width = Math.floor(s.w * this.scale)
    // In der Sicht zentriert, nicht in der vollen Breite: neben einer breiteren Seite (Querformat) stünde die
    // schmale sonst halb außerhalb.
    s.el.style.marginLeft = `${Math.max(0, Math.floor((this.host.clientWidth - 2 * PAD - width) / 2))}px`
    s.el.style.width = `${width}px`
    s.el.style.height = `${Math.floor(s.h * this.scale)}px`
    s.el.style.setProperty('--total-scale-factor', String(this.scale))
  }

  private async draw(s: Slot): Promise<void> {
    const doc = this.doc
    if (!doc || s.drawn === this.zoom) return
    const run = ++s.run
    const stale = (): boolean => this.gone || run !== s.run || !s.near
    try {
      if (!s.page) {
        const page = await doc.getPage(this.slots.indexOf(s) + 1)
        s.page = page
        const { width, height } = page.getViewport({ scale: 1 })
        if (width !== s.w || height !== s.h) {
          s.w = width
          s.h = height
          this.place(s)
        }
      }
      if (stale()) return
      const zoom = this.zoom
      const viewport = s.page.getViewport({ scale: this.scale })
      let ratio = window.devicePixelRatio || 1
      const pixels = viewport.width * viewport.height * ratio * ratio
      if (pixels > MAX_PIXELS) ratio *= Math.sqrt(MAX_PIXELS / pixels)
      const canvas = document.createElement('canvas')
      canvas.width = Math.floor(viewport.width * ratio)
      canvas.height = Math.floor(viewport.height * ratio)
      s.task?.cancel()
      const task = s.page.render({
        canvas,
        viewport,
        transform: ratio === 1 ? undefined : [ratio, 0, 0, ratio, 0, 0],
      })
      s.task = task
      await task.promise
      if (stale()) return
      s.el.querySelector('canvas')?.remove()
      s.el.prepend(canvas)
      s.drawn = zoom
      if (!s.text) {
        const { pdfjs } = await import('./pdfLib')
        const container = document.createElement('div')
        container.className = 'textLayer'
        const text = new pdfjs.TextLayer({
          textContentSource: s.page.streamTextContent(),
          container,
          viewport,
        })
        s.text = text
        await text.render()
        if (stale() || s.text !== text) return
        s.el.append(container)
        s.divs = text.textDivs
        s.marked.clear()
        if (this.hits.length) {
          await this.mark(s)
          this.show()
        }
      }
    } catch {
      // Abgebrochen (weitergeblättert, neuer Zoom) oder Seite kaputt: sie bleibt weiß.
    }
  }

  private clear(s: Slot): void {
    s.run++
    s.task?.cancel()
    s.task = undefined
    s.text?.cancel()
    s.text = undefined
    s.divs = undefined
    s.marked.clear()
    s.drawn = 0
    const canvas = s.el.querySelector('canvas')
    // Breite 0 gibt den Speicher sofort frei, nicht erst beim Aufräumen.
    if (canvas) canvas.width = canvas.height = 0
    s.el.replaceChildren()
    s.page?.cleanup()
  }

  private emit(): void {
    this.onState({
      pages: this.slots.length,
      page: this.page,
      zoom: Math.round(this.zoom),
      fit: this.fit,
      hits: this.hits.length,
      hit: this.current + 1,
      searching: this.searching,
    })
  }

  /** Auf denselben Anteil der Höhe blättern, ohne es zurückzumelden. */
  scrollToRatio(ratio: number): void {
    const max = this.host.scrollHeight - this.host.clientHeight
    if (max <= 0) return
    this.quiet = true
    this.host.scrollTop = ratio * max
  }

  /** Sucht ohne Groß-/Kleinschreibung in allen Seiten; '' beendet die Suche. Der erste Treffer ab der Sicht ist gewählt. */
  async search(query: string): Promise<void> {
    const doc = this.doc
    const run = ++this.searchRun
    this.query = query.trim()
    this.hits = []
    this.current = -1
    this.searching = !!this.query && !!doc
    this.emit()
    if (!this.query || !doc) {
      for (const s of this.slots) void this.mark(s)
      return
    }
    for (let p = 0; p < this.slots.length; p++) {
      const found = findHits(await this.text(p), this.query, p)
      if (this.gone || run !== this.searchRun) return
      if (!found.length) continue
      this.hits.push(...found)
      if (this.current < 0 && p >= this.page - 1) {
        this.current = this.hits.length - found.length
        this.reveal = true
      }
      void this.mark(this.slots[p]).then(() => this.show())
      this.emit()
    }
    this.searching = false
    if (this.current < 0 && this.hits.length) {
      this.current = 0
      this.reveal = true
      void this.mark(this.slots[this.hits[0].page]).then(() => this.show())
    }
    this.emit()
  }

  /** Zum nächsten bzw. vorherigen Treffer, am Ende wieder von vorn. */
  step(dir: 1 | -1): void {
    if (!this.hits.length) return
    const before = this.hits[this.current]?.page
    this.current = (this.current + dir + this.hits.length) % this.hits.length
    this.reveal = true
    const page = this.hits[this.current].page
    for (const p of new Set([before, page])) if (p !== undefined) void this.mark(this.slots[p])
    this.show()
    this.emit()
  }

  private text(page: number): Promise<PageText> {
    return (this.texts[page] ??= (async () => {
      const content = await (await this.doc!.getPage(page + 1)).getTextContent()
      const strs: string[] = []
      const eol: boolean[] = []
      for (const item of content.items)
        if ('str' in item) {
          strs.push(item.str)
          eol.push(item.hasEOL)
        }
      return { strs, eol }
    })())
  }

  /** Treffer im Text über der Seite markieren bzw. alte Markierungen entfernen. */
  private async mark(s: Slot): Promise<void> {
    const divs = s.divs
    if (!divs) return
    const page = this.slots.indexOf(s)
    const hits = this.hits.filter((h) => h.page === page)
    if (!hits.length && !s.marked.size) return
    const text = await this.text(page)
    if (s.divs !== divs || text.strs.length !== divs.length) return
    const chosen = this.hits[this.current]
    const parts = hitParts(text, hits, chosen?.page === page ? chosen : null)
    for (const i of new Set([...s.marked, ...parts.keys()])) {
      const ranges = parts.get(i)
      const str = text.strs[i]
      if (!ranges) {
        divs[i].textContent = str
        s.marked.delete(i)
        continue
      }
      const nodes: (Node | string)[] = []
      let at = 0
      for (const r of ranges) {
        if (r.from > at) nodes.push(str.slice(at, r.from))
        const el = document.createElement('span')
        el.className = r.current ? 'pdf-hit current' : 'pdf-hit'
        el.textContent = str.slice(r.from, r.to)
        nodes.push(el)
        at = r.to
      }
      if (at < str.length) nodes.push(str.slice(at))
      divs[i].replaceChildren(...nodes)
      s.marked.add(i)
    }
  }

  /** Den gewählten Treffer in die Mitte der Sicht holen; ist seine Seite noch nicht gezeichnet, erst dorthin blättern. */
  private show(): void {
    const hit = this.hits[this.current]
    if (!this.reveal || !hit) return
    const slot = this.slots[hit.page]
    const el = slot.el.querySelector('.pdf-hit.current')
    if (!el) {
      if (!slot.near) this.host.scrollTop = slot.el.offsetTop - PAD
      return
    }
    this.reveal = false
    const box = el.getBoundingClientRect()
    const view = this.host.getBoundingClientRect()
    if (box.top < view.top + 40 || box.bottom > view.bottom - 40)
      this.host.scrollTop += box.top - view.top - view.height / 2
    if (box.left < view.left || box.right > view.right)
      this.host.scrollLeft += box.left - view.left - view.width / 2
  }

  private readonly onScroll = (): void => {
    if (this.quiet) this.quiet = false
    else {
      const max = this.host.scrollHeight - this.host.clientHeight
      if (max > 0) this.onScrollRatio?.(this.host.scrollTop / max)
    }
    cancelAnimationFrame(this.frame)
    this.frame = requestAnimationFrame(() => {
      const mid = this.host.scrollTop + this.host.clientHeight / 2
      let lo = 0
      let hi = this.slots.length - 1
      while (lo < hi) {
        const m = (lo + hi + 1) >> 1
        if (this.slots[m].el.offsetTop - GAP / 2 <= mid) lo = m
        else hi = m - 1
      }
      if (lo + 1 !== this.page) {
        this.page = lo + 1
        this.emit()
      }
    })
  }

  /** ⌘/Strg + Rad und die Zwei-Finger-Geste (kommt als Rad mit Strg) zoomen. */
  private wheel = 0
  private readonly onWheel = (e: WheelEvent): void => {
    if (!e.ctrlKey && !e.metaKey) return
    e.preventDefault()
    this.wheel += e.deltaY
    if (Math.abs(this.wheel) < 40) return
    this.zoomBy(this.wheel < 0 ? 1 : -1)
    this.wheel = 0
  }
}
