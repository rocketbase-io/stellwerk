// Reiter einer Tabelle/View: Daten (seitenweise, Filter, Sortierung) und Struktur (Spalten, Indizes, FKs, DDL).
import type {
  Cell,
  ConnectionConfig,
  DataRequest,
  DbObject,
  QueryResult,
  TableStructure,
} from '../shared/protocol'
import { qualified, quoteIdent } from '../shared/sql'
import { h, icon } from './dom'
import { Grid, literal } from './grid'
import { duration, num, t } from './i18n'
import { call } from './rpc'

export class TableTab {
  readonly el: HTMLElement
  private mode: 'data' | 'structure' = 'data'
  private readonly grid: Grid
  private readonly status: HTMLElement
  private readonly filter: HTMLInputElement
  private readonly content: HTMLElement
  private readonly structureEl: HTMLElement
  private readonly errorEl: HTMLElement
  private orderBy: DataRequest['orderBy'] = null
  private more = false
  private loading = false
  private structure: TableStructure | null = null
  private generation = 0
  private lastMs = 0

  constructor(
    private readonly conn: ConnectionConfig,
    private readonly schema: string,
    private readonly obj: DbObject,
    private readonly pageSize: number,
  ) {
    this.grid = new Grid({
      onSort: (column) => {
        this.orderBy =
          this.orderBy?.column !== column
            ? { column, desc: false }
            : this.orderBy.desc
              ? null
              : { column, desc: true }
        void this.reload()
      },
      onNearEnd: () => {
        if (this.more && !this.loading) void this.page(this.grid.rowCount)
      },
      onFilter: (column, value) => {
        const col = quoteIdent(conn.dialect, column)
        this.filter.value =
          value === null ? `${col} IS NULL` : `${col} = ${literal(value, typeof value === 'number')}`
        void this.reload()
      },
      target: () => ({ dialect: conn.dialect, table: qualified(conn.dialect, schema, obj.name) }),
    })
    this.filter = h('input', {
      class: 'filter-input',
      placeholder: t('table.where'),
      spellcheck: 'false',
      onkeydown: (e) => {
        const k = (e as KeyboardEvent).key
        if (k === 'Enter') void this.reload()
        if (k === 'Escape' && this.filter.value) {
          this.filter.value = ''
          void this.reload()
        }
      },
    })
    this.status = h('span', { class: 'status muted' })
    this.errorEl = h('div', { class: 'error-banner', hidden: true })
    this.structureEl = h('div', { class: 'structure', hidden: true })
    const seg = h(
      'div',
      { class: 'seg' },
      h(
        'button',
        { class: 'on', 'data-mode': 'data', onclick: () => this.setMode('data') },
        icon('data', 13),
        t('table.data'),
      ),
      h(
        'button',
        { 'data-mode': 'structure', onclick: () => this.setMode('structure') },
        icon('structure', 13),
        t('table.structure'),
      ),
    )
    this.content = h('div', { class: 'tab-content' }, this.errorEl, this.grid.el, this.structureEl)
    this.el = h(
      'section',
      { class: 'pane table-pane' },
      h(
        'div',
        { class: 'toolbar' },
        seg,
        h('label', { class: 'filter' }, h('span', { class: 'kw' }, 'WHERE'), this.filter),
        h(
          'button',
          { class: 'icon-btn', title: t('table.reload'), onclick: () => void this.reload() },
          icon('refresh'),
        ),
        h('span', { class: 'spacer' }),
        this.status,
      ),
      this.content,
    )
    void this.reload()
  }

  get title(): string {
    return this.obj.name
  }

  private setMode(mode: 'data' | 'structure'): void {
    this.mode = mode
    for (const b of this.el.querySelectorAll<HTMLButtonElement>('.seg button'))
      b.classList.toggle('on', b.dataset.mode === mode)
    this.grid.el.hidden = mode !== 'data'
    this.structureEl.hidden = mode !== 'structure'
    ;(this.el.querySelector('.filter') as HTMLElement).hidden = mode !== 'data'
    if (mode === 'structure') void this.loadStructure()
    this.updateStatus()
  }

  async reload(): Promise<void> {
    this.structure = null
    if (this.mode === 'structure') void this.loadStructure()
    await this.page(0)
  }

  private async page(offset: number): Promise<void> {
    const gen = ++this.generation
    this.loading = true
    this.status.textContent = t('loading')
    try {
      const r = await call<QueryResult>({
        type: 'data',
        connId: this.conn.id,
        req: {
          schema: this.schema,
          table: this.obj.name,
          offset,
          limit: this.pageSize,
          where: this.filter.value,
          orderBy: this.orderBy,
        },
      })
      if (gen !== this.generation) return
      this.errorEl.hidden = true
      this.more = r.more
      this.lastMs = r.durationMs
      if (offset === 0) this.grid.set(r.columns, r.rows, this.orderBy)
      else this.grid.append(r.rows)
    } catch (e) {
      if (gen !== this.generation) return
      this.errorEl.textContent = (e as Error).message
      this.errorEl.hidden = false
      if (offset === 0) this.grid.set([], [])
    } finally {
      if (gen === this.generation) {
        this.loading = false
        this.updateStatus()
      }
    }
  }

  private updateStatus(): void {
    if (this.loading) return
    if (this.mode === 'structure') {
      const s = this.structure
      this.status.textContent = s ? t('table.columns', { n: s.columns.length }) : ''
      return
    }
    const n = this.grid.rowCount
    const est = this.structure?.estimatedRows
    this.status.textContent = `${
      this.more
        ? est && est > n
          ? t('table.rowsOfEstimate', { n, total: est })
          : t('table.rowsMore', { n })
        : t('table.rows', { n })
    } · ${duration(this.lastMs)}`
  }

  private async loadStructure(): Promise<void> {
    if (this.structure) return this.renderStructure()
    this.structureEl.replaceChildren(h('p', { class: 'muted pad' }, t('loading')))
    try {
      this.structure = await call<TableStructure>({
        type: 'structure',
        connId: this.conn.id,
        ref: { schema: this.schema, table: this.obj.name },
        kind: this.obj.kind,
      })
      this.renderStructure()
      this.updateStatus()
    } catch (e) {
      this.structureEl.replaceChildren(h('p', { class: 'error pad' }, (e as Error).message))
    }
  }

  private renderStructure(): void {
    const s = this.structure!
    const table = (head: string[], rows: (string | Node)[][]): HTMLElement =>
      h(
        'table',
        { class: 'meta' },
        h(
          'thead',
          {},
          h(
            'tr',
            {},
            head.map((x) => h('th', {}, x)),
          ),
        ),
        h(
          'tbody',
          {},
          rows.map((r) =>
            h(
              'tr',
              {},
              r.map((c) => h('td', {}, c)),
            ),
          ),
        ),
      )
    const yes = (b: boolean): string => (b ? '✓' : '')
    const ddl = h('pre', { class: 'ddl' }, s.ddl)
    this.structureEl.replaceChildren(
      h('h3', {}, t('structure.columns'), h('span', { class: 'count' }, num(s.columns.length))),
      table(
        [
          t('structure.name'),
          t('structure.type'),
          t('structure.nullable'),
          t('structure.default'),
          t('structure.comment'),
        ],
        s.columns.map((c) => [
          h('span', { class: c.primaryKey ? 'pk' : '' }, c.primaryKey ? icon('key', 12) : '', c.name),
          h('code', {}, c.type),
          yes(c.nullable),
          c.default === null ? '' : h('code', {}, c.default),
          c.comment ?? '',
        ]),
      ),
      ...(s.indexes.length
        ? [
            h('h3', {}, t('structure.indexes'), h('span', { class: 'count' }, num(s.indexes.length))),
            table(
              [t('structure.name'), t('structure.columnsOf'), t('structure.unique'), t('structure.primary')],
              s.indexes.map((i) => [
                i.name,
                h('code', {}, i.columns.join(', ')),
                yes(i.unique),
                yes(i.primary),
              ]),
            ),
          ]
        : []),
      ...(s.foreignKeys.length
        ? [
            h('h3', {}, t('structure.foreignKeys'), h('span', { class: 'count' }, num(s.foreignKeys.length))),
            table(
              [t('structure.name'), t('structure.columnsOf'), t('structure.references')],
              s.foreignKeys.map((f) => [
                f.name,
                h('code', {}, f.columns.join(', ')),
                h(
                  'code',
                  {},
                  `${f.refSchema && f.refSchema !== this.schema ? `${f.refSchema}.` : ''}${f.refTable} (${f.refColumns.join(', ')})`,
                ),
              ]),
            ),
          ]
        : []),
      h(
        'h3',
        {},
        'DDL',
        h('span', { class: 'spacer' }),
        h(
          'button',
          { class: 'small', onclick: () => void navigator.clipboard.writeText(s.ddl) },
          icon('copy', 12),
          t('copy'),
        ),
      ),
      ddl,
    )
  }

  focus(): void {
    if (this.mode === 'data') this.grid.focus()
  }

  /** Für die Wiederherstellung nach Neustart. */
  get ref(): { schema: string; obj: DbObject } {
    return { schema: this.schema, obj: this.obj }
  }

  /** Wert für den Filter aus einer anderen Ansicht übernehmen. */
  applyFilter(where: string): void {
    this.filter.value = where
    void this.reload()
  }
}

export type { Cell }
