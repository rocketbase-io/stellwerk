// Reiter einer Tabelle/View: Daten (seitenweise, Filter, Sortierung, Bearbeiten) und Struktur (Spalten, Indizes,
// FKs, DDL). Änderungen sammeln sich hier, bis sie übernommen oder verworfen werden.
import type { RowEdit } from '../shared/edit'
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
import { Grid, literal, type MenuItem } from './grid'
import { duration, num, t } from './i18n'
import { call } from './rpc'

/** Spalten, die das Grid nur gekürzt zeigt (Binärdaten) – nicht bearbeitbar. */
const BINARY = /bytea|blob|binary|geometry/i

interface Pending {
  /** Werte beim Laden; null = neue Zeile. */
  original: Cell[] | null
  deleted: boolean
  changed: Set<number>
}

export class TableTab {
  readonly el: HTMLElement
  private mode: 'data' | 'structure' = 'data'
  private readonly grid: Grid
  private readonly status: HTMLElement
  private readonly filter: HTMLInputElement
  private readonly content: HTMLElement
  private readonly structureEl: HTMLElement
  private readonly errorEl: HTMLElement
  private readonly editBar: HTMLElement
  private readonly editTools: HTMLElement
  private readonly lockHint: HTMLElement
  private orderBy: DataRequest['orderBy'] = null
  private more = false
  private loading = false
  private structure: TableStructure | null = null
  private generation = 0
  private lastMs = 0
  /** Zeilen aus der Datenbank (Offset für die nächste Seite; neue Zeilen zählen nicht). */
  private loaded = 0
  private readonly pending = new Map<number, Pending>()
  /** Spaltenindizes des Primärschlüssels im Ergebnis; leer = nicht bearbeitbar. */
  private pk: number[] = []
  private applying = false

  constructor(
    private readonly conn: ConnectionConfig,
    private readonly schema: string,
    private readonly obj: DbObject,
    private readonly pageSize: number,
  ) {
    this.grid = new Grid({
      onSort: (column) =>
        void this.guardPending().then((ok) => {
          if (!ok) return
          this.orderBy =
            this.orderBy?.column !== column
              ? { column, desc: false }
              : this.orderBy.desc
                ? null
                : { column, desc: true }
          void this.reload(true)
        }),
      onNearEnd: () => {
        if (this.more && !this.loading) void this.page(this.loaded)
      },
      onFilter: (column, value) => {
        const col = quoteIdent(conn.dialect, column)
        this.filter.value =
          value === null ? `${col} IS NULL` : `${col} = ${literal(value, typeof value === 'number')}`
        void this.reload()
      },
      target: () => ({ dialect: conn.dialect, table: qualified(conn.dialect, schema, obj.name) }),
      editing: {
        canEdit: (r, c) => this.canEdit(r, c),
        commit: (r, c, v) => this.commit(r, c, v),
        rowClass: (r) => {
          const p = this.pending.get(r)
          return p?.deleted ? 'deleted' : p?.original === null ? 'added' : ''
        },
        changed: (r, c) => this.pending.get(r)?.changed.has(c) ?? false,
        placeholder: (r, c) => {
          const p = this.pending.get(r)
          return p && p.original === null && !p.changed.has(c) ? 'default' : null
        },
        deleteRows: (rows) => this.deleteRows(rows),
        menu: (rows, r, c) => this.menu(rows, r, c),
      },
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
    this.lockHint = h('span', { class: 'lock-hint muted', hidden: true })
    this.editTools = h(
      'span',
      { class: 'edit-tools', hidden: true },
      h(
        'button',
        { class: 'icon-btn', title: t('edit.addRow'), onclick: () => this.addRow() },
        icon('plus', 13),
      ),
      h(
        'button',
        {
          class: 'icon-btn',
          title: t('edit.deleteRows'),
          onclick: () => this.deleteRows(this.grid.selection),
        },
        icon('minus', 13),
      ),
    )
    this.editBar = h('span', { class: 'edit-bar', hidden: true })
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
        this.editTools,
        this.lockHint,
        h('span', { class: 'spacer' }),
        this.editBar,
        this.status,
      ),
      this.content,
    )
    this.el.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && e.metaKey && this.pending.size && this.mode === 'data') {
        e.preventDefault()
        void this.apply()
      }
    })
    void this.loadStructure().then(() => void this.reload(true))
  }

  get title(): string {
    return this.obj.name
  }

  /** Ungespeicherte Änderungen (für das Schließen des Reiters). */
  get hasPending(): boolean {
    return this.pending.size > 0
  }

  private setMode(mode: 'data' | 'structure'): void {
    this.mode = mode
    for (const b of this.el.querySelectorAll<HTMLButtonElement>('.seg button'))
      b.classList.toggle('on', b.dataset.mode === mode)
    this.grid.el.hidden = mode !== 'data'
    this.structureEl.hidden = mode !== 'structure'
    ;(this.el.querySelector('.filter') as HTMLElement).hidden = mode !== 'data'
    if (mode === 'structure') void this.loadStructure()
    this.updateBars()
    this.updateStatus()
  }

  /** Vor Neuladen, Sortieren, Filtern: offene Änderungen verwerfen? */
  private async guardPending(): Promise<boolean> {
    if (!this.pending.size) return true
    const ok = await call<boolean>({
      type: 'confirm',
      message: t('edit.discardQuestion', { n: this.pending.size }),
      ok: t('edit.discard'),
    })
    if (ok) this.pending.clear()
    return ok
  }

  /** `keepStructure`: nur Daten neu laden (nach Sortieren, beim Start). */
  async reload(keepStructure = false): Promise<void> {
    if (!(await this.guardPending())) return
    if (!keepStructure) {
      this.structure = null
      await this.loadStructure()
    }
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
      if (offset === 0) {
        this.pending.clear()
        this.loaded = r.rows.length
        this.grid.set(r.columns, r.rows, this.orderBy)
        this.pk = this.primaryKey(r.columns.map((c) => c.name))
      } else {
        this.loaded += r.rows.length
        this.grid.append(r.rows)
      }
    } catch (e) {
      if (gen !== this.generation) return
      this.showError((e as Error).message)
      if (offset === 0) this.grid.set([], [])
    } finally {
      if (gen === this.generation) {
        this.loading = false
        this.updateBars()
        this.updateStatus()
      }
    }
  }

  private showError(text: string | null): void {
    this.errorEl.textContent = text ?? ''
    this.errorEl.hidden = !text
  }

  // ---------- Bearbeiten ----------

  /** Spaltenindizes des Primärschlüssels; leer, wenn die Tabelle nicht bearbeitbar ist. */
  private primaryKey(names: string[]): number[] {
    if (this.obj.kind !== 'table' || this.conn.readOnly || !this.structure) return []
    const pk = this.structure.columns.filter((c) => c.primaryKey).map((c) => names.indexOf(c.name))
    return pk.length && pk.every((i) => i >= 0) ? pk : []
  }

  private get editable(): boolean {
    return this.pk.length > 0
  }

  private canEdit(r: number, c: number): boolean {
    if (!this.editable || this.applying) return false
    if (this.pending.get(r)?.deleted) return false
    const col = this.grid.columnInfo[c]
    return !!col && !BINARY.test(col.type)
  }

  private touch(r: number): Pending {
    let p = this.pending.get(r)
    if (!p) {
      p = { original: [...this.grid.data[r]], deleted: false, changed: new Set() }
      this.pending.set(r, p)
    }
    return p
  }

  private commit(r: number, c: number, value: Cell): void {
    const p = this.touch(r)
    p.changed.add(c)
    // Zurück auf den alten Wert = keine Änderung mehr.
    if (p.original && p.original[c] === value) p.changed.delete(c)
    if (p.original && !p.changed.size && !p.deleted) this.pending.delete(r)
    this.grid.setCell(r, c, value)
    this.updateBars()
  }

  private addRow(): void {
    if (!this.editable) return
    const r = this.grid.data.length
    this.pending.set(r, { original: null, deleted: false, changed: new Set() })
    // Erste Spalte ohne Vorgabe (eine id aus einer Sequenz füllt die Datenbank selbst).
    const cols = this.grid.columnInfo
    const start = cols.findIndex(
      (c, i) => this.canEdit(r, i) && this.structure?.columns.find((x) => x.name === c.name)?.default == null,
    )
    this.grid.addRow(
      cols.map(() => null),
      start,
    )
    this.updateBars()
  }

  private deleteRows(rows: number[]): void {
    if (!this.editable || !rows.length) return
    const fresh: number[] = []
    for (const r of rows) {
      const p = this.pending.get(r)
      if (p?.original === null) fresh.push(r)
      else this.touch(r).deleted = true
    }
    // Neue, nie gespeicherte Zeilen verschwinden einfach; Indizes dahinter rücken auf.
    if (fresh.length) {
      const moved = new Map<number, Pending>()
      for (const [r, p] of this.pending) {
        if (fresh.includes(r)) continue
        moved.set(r - fresh.filter((f) => f < r).length, p)
      }
      this.pending.clear()
      for (const [r, p] of moved) this.pending.set(r, p)
      this.grid.removeRows(fresh)
    } else this.grid.refresh()
    this.updateBars()
  }

  /** Änderungen einer Zeile verwerfen. */
  private revertRows(rows: number[]): void {
    const fresh = rows.filter((r) => this.pending.get(r)?.original === null)
    for (const r of rows) {
      const p = this.pending.get(r)
      if (!p || p.original === null) continue
      p.original.forEach((v, c) => (this.grid.data[r][c] = v))
      this.pending.delete(r)
    }
    if (fresh.length) this.deleteRows(fresh)
    this.grid.refresh()
    this.updateBars()
  }

  private menu(rows: number[], r: number, c: number): (MenuItem | null)[] {
    if (!this.editable) return []
    const items: (MenuItem | null)[] = []
    if (this.canEdit(r, c) && this.grid.data[r][c] !== null)
      items.push({ label: t('edit.setNull'), run: () => this.commit(r, c, null) })
    items.push({ label: t('edit.addRow'), run: () => this.addRow() })
    items.push({
      label: rows.length > 1 ? t('edit.deleteRowsN', { n: rows.length }) : t('edit.deleteRow'),
      run: () => this.deleteRows(rows),
      danger: true,
    })
    if (rows.some((x) => this.pending.has(x)))
      items.push({ label: t('edit.revertRows'), run: () => this.revertRows(rows) })
    return items
  }

  /** Änderungen als Anweisungen für den Plugin-Prozess. */
  private edits(): RowEdit[] {
    const names = this.grid.columnInfo.map((c) => c.name)
    const out: RowEdit[] = []
    for (const [r, p] of [...this.pending].sort((a, b) => a[0] - b[0])) {
      const row = this.grid.data[r]
      const pick = (cols: Iterable<number>): Record<string, Cell> =>
        Object.fromEntries([...cols].map((c) => [names[c], row[c]]))
      if (p.original === null) {
        if (!p.deleted) out.push({ kind: 'insert', values: pick(p.changed) })
      } else {
        const key = this.pk.map((c) => p.original![c])
        if (p.deleted) out.push({ kind: 'delete', key })
        else if (p.changed.size) out.push({ kind: 'update', key, set: pick(p.changed) })
      }
    }
    return out
  }

  private ref(): { schema: string; table: string } {
    return { schema: this.schema, table: this.obj.name }
  }

  private async preview(): Promise<void> {
    try {
      const sql = await call<string[]>({
        type: 'previewEdits',
        connId: this.conn.id,
        ref: this.ref(),
        edits: this.edits(),
      })
      const close = (): void => overlay.remove()
      const overlay: HTMLElement = h(
        'div',
        { class: 'overlay', onmousedown: (e) => e.target === overlay && close() },
        h(
          'div',
          { class: 'dialog value-dialog' },
          h('header', {}, h('strong', {}, t('edit.previewTitle'))),
          h('pre', { class: 'value sql' }, sql.join('\n')),
          h(
            'footer',
            {},
            h('span', { class: 'muted' }, t('edit.previewHint')),
            h('span', { class: 'spacer' }),
            h('button', { onclick: () => void navigator.clipboard.writeText(sql.join('\n')) }, t('copy')),
            h('button', { onclick: close }, t('close')),
            h(
              'button',
              {
                class: 'primary',
                onclick: () => {
                  close()
                  void this.apply()
                },
              },
              t('edit.apply'),
            ),
          ),
        ),
      )
      overlay.addEventListener('keydown', (e: KeyboardEvent) => e.key === 'Escape' && close())
      document.body.append(overlay)
      ;(overlay.querySelector('button.primary') as HTMLButtonElement).focus()
    } catch (e) {
      this.showError((e as Error).message)
    }
  }

  async apply(): Promise<void> {
    if (this.applying || !this.pending.size) return
    this.applying = true
    this.updateBars()
    try {
      const r = await call<{ applied: number }>({
        type: 'applyEdits',
        connId: this.conn.id,
        ref: this.ref(),
        edits: this.edits(),
      })
      if (r.applied) {
        this.showError(null)
        this.pending.clear()
        await this.page(0)
        this.status.textContent = `${t('edit.applied', { n: r.applied })} · ${this.status.textContent}`
      }
    } catch (e) {
      // Änderungen bleiben stehen, damit man sie korrigieren kann.
      this.showError((e as Error).message)
    } finally {
      this.applying = false
      this.updateBars()
    }
  }

  private discardAll(): void {
    const rows = [...this.pending.keys()]
    this.revertRows(rows)
    this.showError(null)
  }

  private updateBars(): void {
    const data = this.mode === 'data'
    this.editTools.hidden = !data || !this.editable
    const reason =
      this.obj.kind !== 'table'
        ? null
        : this.conn.readOnly
          ? t('edit.lockedReadOnly')
          : this.structure && !this.structure.columns.some((c) => c.primaryKey)
            ? t('edit.lockedNoKey')
            : null
    this.lockHint.hidden = !data || !reason
    this.lockHint.textContent = reason ? `🔒 ${reason}` : ''
    const n = this.pending.size
    this.editBar.hidden = !data || !n
    // Zu wenig Platz für beides: offene Änderungen gehen vor.
    this.status.hidden = data && n > 0
    if (!n) return void this.editBar.replaceChildren()
    this.editBar.replaceChildren(
      h('span', { class: 'count' }, t('edit.pending', { n })),
      h(
        'button',
        { class: 'small', onclick: () => void this.preview(), disabled: this.applying },
        t('edit.preview'),
      ),
      h(
        'button',
        { class: 'small', onclick: () => this.discardAll(), disabled: this.applying },
        t('edit.discard'),
      ),
      h(
        'button',
        {
          class: 'small primary',
          title: '⌘↩',
          onclick: () => void this.apply(),
          disabled: this.applying,
        },
        this.applying ? t('edit.applying') : t('edit.apply'),
      ),
    )
  }

  // ---------- Status & Struktur ----------

  private updateStatus(): void {
    if (this.loading) return
    if (this.mode === 'structure') {
      const s = this.structure
      this.status.textContent = s ? t('table.columns', { n: s.columns.length }) : ''
      return
    }
    const n = this.loaded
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
  get saved(): { schema: string; obj: DbObject } {
    return { schema: this.schema, obj: this.obj }
  }
}
