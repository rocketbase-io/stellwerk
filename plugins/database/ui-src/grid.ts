// Ergebnis-Tabelle: virtualisiert (nur sichtbare Zeilen im DOM), Spaltenbreite ziehbar, Kopieren, Wertansicht.
import type { Cell, Dialect, ResultColumn } from '../shared/protocol'
import { quoteIdent } from '../shared/sql'
import { contextMenu, h } from './dom'
import { t } from './i18n'

const ROW_H = 24
const OVERSCAN = 12
const CHAR_W = 7.3
const NUM_W = 48

export interface GridOptions {
  /** Klick auf den Spaltenkopf (Tabellen-Daten: sortiert in der Datenbank). */
  onSort?: (column: string) => void
  /** Kurz vor dem Ende gescrollt: nächste Seite laden. */
  onNearEnd?: () => void
  /** „Nach diesem Wert filtern“ im Kontextmenü. */
  onFilter?: (column: string, value: Cell) => void
  /** Für „Als INSERT kopieren“. */
  target?: () => { dialect: Dialect; table: string } | null
}

export function display(v: Cell): string {
  if (v === null) return 'null'
  if (typeof v === 'boolean') return v ? 'true' : 'false'
  return String(v)
}

/** Ein Wert für INSERT/Filter als SQL-Literal. */
export function literal(v: Cell, numeric: boolean): string {
  if (v === null) return 'NULL'
  if (typeof v === 'number' || typeof v === 'boolean') return String(v)
  if (numeric && /^-?\d+(\.\d+)?(e[+-]?\d+)?$/i.test(v)) return v
  return `'${v.replace(/'/g, "''")}'`
}

const tsvCell = (v: Cell): string => (v === null ? '' : display(v).replace(/[\t\n\r]/g, ' '))
const csvCell = (v: Cell): string => {
  if (v === null) return ''
  const s = display(v)
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
}

export class Grid {
  readonly el: HTMLElement
  private readonly scroller: HTMLElement
  private readonly head: HTMLElement
  private readonly body: HTMLElement
  private columns: ResultColumn[] = []
  private rows: Cell[][] = []
  private widths: number[] = []
  private sort: { column: string; desc: boolean } | null = null
  private sel: { row: number; col: number } | null = null
  /** Markierte Zeilen (Klick auf die Nummer, mit ⇧ als Bereich). */
  private rowSel: { from: number; to: number } | null = null
  private rendered = ''
  private nearEndArmed = true

  constructor(private readonly opts: GridOptions = {}) {
    this.head = h('div', { class: 'g-head' })
    this.body = h('div', { class: 'g-body' })
    this.scroller = h('div', { class: 'g-scroll', tabindex: 0 }, this.head, this.body)
    this.el = h('div', { class: 'grid' }, this.scroller)
    this.scroller.addEventListener('scroll', () => this.paint())
    this.scroller.addEventListener('keydown', (e) => this.key(e))
    this.scroller.addEventListener('copy', (e) => {
      const text = this.selectionText('tsv')
      if (text === null) return
      e.preventDefault()
      e.clipboardData?.setData('text/plain', text)
    })
    new ResizeObserver(() => this.paint()).observe(this.scroller)
  }

  set(columns: ResultColumn[], rows: Cell[][], sort: { column: string; desc: boolean } | null = null): void {
    const same =
      columns.length === this.columns.length && columns.every((c, i) => c.name === this.columns[i].name)
    this.columns = columns
    this.rows = rows
    this.sort = sort
    if (!same) this.widths = columns.map((c, i) => this.measure(c, i))
    this.sel = null
    this.rowSel = null
    this.scroller.scrollTop = 0
    this.nearEndArmed = true
    this.renderHead()
    this.rendered = ''
    this.paint()
  }

  append(rows: Cell[][]): void {
    this.rows = this.rows.concat(rows)
    this.nearEndArmed = true
    this.rendered = ''
    this.paint()
  }

  get rowCount(): number {
    return this.rows.length
  }

  focus(): void {
    this.scroller.focus({ preventScroll: true })
  }

  private measure(c: ResultColumn, i: number): number {
    // Kopf: Name + Typ (kleiner) + Sortierpfeil, damit er nicht abgeschnitten wird.
    let chars = c.name.length + Math.ceil(c.type.length * 0.8) + 4
    for (let r = 0; r < Math.min(this.rows.length, 200); r++) {
      const v = this.rows[r][i]
      const len = v === null ? 4 : Math.min(60, display(v).length)
      if (len > chars) chars = len
    }
    return Math.round(Math.min(360, Math.max(64, chars * CHAR_W + 20)))
  }

  private template(): string {
    return `${NUM_W}px ${this.widths.map((w) => `${w}px`).join(' ')}`
  }

  private renderHead(): void {
    const cells = this.columns.map((c, i) => {
      const sorted = this.sort?.column === c.name
      const resize = h('span', { class: 'g-resize' })
      resize.addEventListener('pointerdown', (e) => {
        e.preventDefault()
        e.stopPropagation()
        resize.setPointerCapture(e.pointerId)
        const x0 = e.clientX
        const w0 = this.widths[i]
        const move = (m: PointerEvent): void => {
          this.widths[i] = Math.max(40, w0 + m.clientX - x0)
          this.applyTemplate()
        }
        const up = (): void => {
          resize.removeEventListener('pointermove', move)
          resize.removeEventListener('pointerup', up)
        }
        resize.addEventListener('pointermove', move)
        resize.addEventListener('pointerup', up)
      })
      return h(
        'div',
        {
          class: `g-th${c.numeric ? ' num' : ''}${this.opts.onSort ? ' sortable' : ''}`,
          title: `${c.name} · ${c.type}`,
          onclick: () => this.opts.onSort?.(c.name),
        },
        h('span', { class: 'g-name' }, c.name),
        h('span', { class: 'g-type' }, c.type),
        sorted ? h('span', { class: 'g-sort' }, this.sort!.desc ? '↓' : '↑') : null,
        resize,
      )
    })
    this.head.replaceChildren(h('div', { class: 'g-th g-num' }), ...cells)
    this.applyTemplate()
  }

  private applyTemplate(): void {
    const tpl = this.template()
    this.head.style.gridTemplateColumns = tpl
    this.el.style.setProperty('--g-cols', tpl)
    const total = NUM_W + this.widths.reduce((a, b) => a + b, 0)
    this.head.style.width = `${total}px`
    this.body.style.width = `${total}px`
  }

  private paint(): void {
    const top = this.scroller.scrollTop
    const height = this.scroller.clientHeight
    const first = Math.max(0, Math.floor(top / ROW_H) - OVERSCAN)
    const last = Math.min(this.rows.length, Math.ceil((top + height) / ROW_H) + OVERSCAN)
    this.body.style.height = `${this.rows.length * ROW_H}px`
    const key = `${first}:${last}:${this.rows.length}:${this.sel?.row}:${this.sel?.col}:${this.rowSel?.from}:${this.rowSel?.to}`
    if (key !== this.rendered) {
      this.rendered = key
      const frag = document.createDocumentFragment()
      for (let r = first; r < last; r++) frag.append(this.row(r))
      this.body.replaceChildren(frag)
    }
    if (this.opts.onNearEnd && this.nearEndArmed && last >= this.rows.length - 20 && this.rows.length > 0) {
      this.nearEndArmed = false
      this.opts.onNearEnd()
    }
  }

  private inRowSel(r: number): boolean {
    if (!this.rowSel) return false
    const a = Math.min(this.rowSel.from, this.rowSel.to)
    const b = Math.max(this.rowSel.from, this.rowSel.to)
    return r >= a && r <= b
  }

  private row(r: number): HTMLElement {
    const data = this.rows[r]
    const el = h('div', {
      class: `g-row${r % 2 ? ' odd' : ''}${this.inRowSel(r) ? ' selected' : ''}${this.sel?.row === r ? ' current' : ''}`,
    })
    el.style.top = `${r * ROW_H}px`
    const num = h('div', { class: 'g-td g-num' }, String(r + 1))
    num.addEventListener('mousedown', (e) => {
      this.rowSel = e.shiftKey && this.rowSel ? { from: this.rowSel.from, to: r } : { from: r, to: r }
      this.sel = null
      this.rendered = ''
      this.paint()
      this.focus()
    })
    el.append(num)
    data.forEach((v, c) => {
      const col = this.columns[c]
      const td = h(
        'div',
        {
          class: `g-td${v === null ? ' null' : ''}${col?.numeric ? ' num' : ''}${this.sel?.row === r && this.sel.col === c ? ' active' : ''}`,
        },
        display(v).slice(0, 500),
      )
      td.addEventListener('mousedown', (e) => {
        if (e.button !== 0) return
        this.select(r, c)
      })
      td.addEventListener('dblclick', () => this.showValue(r, c))
      td.addEventListener('contextmenu', (e) => {
        e.preventDefault()
        if (!this.inRowSel(r)) this.select(r, c)
        this.menu(e.clientX, e.clientY, r, c)
      })
      el.append(td)
    })
    return el
  }

  private select(r: number, c: number): void {
    this.sel = { row: r, col: c }
    this.rowSel = null
    this.rendered = ''
    this.paint()
    this.focus()
  }

  private key(e: KeyboardEvent): void {
    if (!this.sel) return
    const { row, col } = this.sel
    const moves: Record<string, [number, number]> = {
      ArrowUp: [-1, 0],
      ArrowDown: [1, 0],
      ArrowLeft: [0, -1],
      ArrowRight: [0, 1],
      PageDown: [Math.floor(this.scroller.clientHeight / ROW_H), 0],
      PageUp: [-Math.floor(this.scroller.clientHeight / ROW_H), 0],
    }
    if (e.key === 'Enter') {
      e.preventDefault()
      this.showValue(row, col)
      return
    }
    const m = moves[e.key]
    if (!m) return
    e.preventDefault()
    const r = Math.max(0, Math.min(this.rows.length - 1, row + m[0]))
    const c = Math.max(0, Math.min(this.columns.length - 1, col + m[1]))
    this.sel = { row: r, col: c }
    this.rendered = ''
    this.reveal(r, c)
    this.paint()
  }

  private reveal(r: number, c: number): void {
    const s = this.scroller
    const y = r * ROW_H
    const headH = this.head.offsetHeight
    if (y < s.scrollTop) s.scrollTop = y
    else if (y + ROW_H > s.scrollTop + s.clientHeight - headH)
      s.scrollTop = y + ROW_H - s.clientHeight + headH
    const x = NUM_W + this.widths.slice(0, c).reduce((a, b) => a + b, 0)
    const w = this.widths[c]
    if (x < s.scrollLeft + NUM_W) s.scrollLeft = x - NUM_W
    else if (x + w > s.scrollLeft + s.clientWidth) s.scrollLeft = x + w - s.clientWidth
  }

  private selectedRows(): number[] {
    if (this.rowSel) {
      const a = Math.min(this.rowSel.from, this.rowSel.to)
      const b = Math.max(this.rowSel.from, this.rowSel.to)
      return Array.from({ length: b - a + 1 }, (_, i) => a + i)
    }
    return this.sel ? [this.sel.row] : []
  }

  /** Markierter Text: einzelne Zelle als Wert, Zeilen im gewünschten Format. */
  private selectionText(format: 'tsv' | 'csv' | 'json' | 'insert' | 'cell'): string | null {
    if (format === 'cell' || (format === 'tsv' && this.sel && !this.rowSel)) {
      if (!this.sel) return null
      const v = this.rows[this.sel.row]?.[this.sel.col]
      return v === null || v === undefined ? '' : display(v)
    }
    const rows = this.selectedRows().map((r) => this.rows[r])
    if (!rows.length) return null
    const names = this.columns.map((c) => c.name)
    switch (format) {
      case 'tsv':
        return [names.join('\t'), ...rows.map((r) => r.map(tsvCell).join('\t'))].join('\n')
      case 'csv':
        return [names.map((n) => csvCell(n)).join(','), ...rows.map((r) => r.map(csvCell).join(','))].join(
          '\n',
        )
      case 'json':
        return JSON.stringify(
          rows.map((r) => Object.fromEntries(names.map((n, i) => [n, r[i]]))),
          null,
          2,
        )
      case 'insert': {
        const target = this.opts.target?.()
        const dialect = target?.dialect ?? 'postgres'
        const table = target?.table ?? 'table_name'
        const cols = names.map((n) => quoteIdent(dialect, n)).join(', ')
        return rows
          .map(
            (r) =>
              `INSERT INTO ${table} (${cols}) VALUES (${r.map((v, i) => literal(v, this.columns[i].numeric)).join(', ')});`,
          )
          .join('\n')
      }
    }
  }

  private copy(format: 'tsv' | 'csv' | 'json' | 'insert' | 'cell'): void {
    const text = this.selectionText(format)
    if (text !== null) void navigator.clipboard.writeText(text)
  }

  private menu(x: number, y: number, r: number, c: number): void {
    const col = this.columns[c]
    const v = this.rows[r][c]
    contextMenu(
      x,
      y,
      [
        { label: t('grid.copyValue'), run: () => this.copy('cell') },
        { label: t('grid.showValue'), run: () => this.showValue(r, c) },
        this.opts.onFilter
          ? { label: t('grid.filterValue'), run: () => this.opts.onFilter!(col.name, v) }
          : null,
        null,
        { label: t('grid.copyTsv'), run: () => this.copy('tsv') },
        { label: t('grid.copyCsv'), run: () => this.copy('csv') },
        { label: t('grid.copyJson'), run: () => this.copy('json') },
        { label: t('grid.copyInsert'), run: () => this.copy('insert') },
      ].filter((x, i, all) => x !== null || (i > 0 && all[i - 1] !== null)),
    )
  }

  /** Wertansicht: JSON eingerückt, sonst der volle Text. */
  private showValue(r: number, c: number): void {
    const v = this.rows[r]?.[c]
    if (v === undefined) return
    let text = display(v)
    if (typeof v === 'string' && /^\s*[[{]/.test(v))
      try {
        text = JSON.stringify(JSON.parse(v), null, 2)
      } catch {
        // kein JSON
      }
    const col = this.columns[c]
    const close = (): void => overlay.remove()
    const pre = h('pre', { class: `value${v === null ? ' null' : ''}` }, text)
    const overlay: HTMLElement = h(
      'div',
      { class: 'overlay', onmousedown: (e) => e.target === overlay && close() },
      h(
        'div',
        { class: 'dialog value-dialog' },
        h('header', {}, h('strong', {}, col.name), h('span', { class: 'muted' }, col.type)),
        pre,
        h(
          'footer',
          {},
          h('span', { class: 'muted' }, t('grid.chars', { n: display(v).length })),
          h('span', { class: 'spacer' }),
          h('button', { onclick: () => void navigator.clipboard.writeText(text) }, t('grid.copyValue')),
          h('button', { class: 'primary', onclick: close }, t('close')),
        ),
      ),
    )
    overlay.addEventListener('keydown', (e: KeyboardEvent) => e.key === 'Escape' && close())
    document.body.append(overlay)
    ;(overlay.querySelector('button.primary') as HTMLButtonElement).focus()
  }
}
