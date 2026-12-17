// Baum links: Verbindungen → Schemas → Tabellen/Views → Spalten. Kinder werden erst beim Aufklappen geladen.
import type { ConnectionConfig, DbObject, SchemasResponse, TableStructure } from '../shared/protocol'
import { contextMenu, h, icon } from './dom'
import { t } from './i18n'
import { call } from './rpc'

export interface TreeHandlers {
  openTable(connId: string, schema: string, obj: DbObject): void
  openConsole(connId: string, schema: string | null): void
  /** ER-Diagramm des Schemas; `table` = dort zeigen. */
  openDiagram(connId: string, schema: string, table: string | null): void
  edit(conn: ConnectionConfig): void
  remove(conn: ConnectionConfig): void
  /** Verbinden ist fehlgeschlagen (z. B. Passwort fehlt). */
  failed(conn: ConnectionConfig, error: string): void
}

type Load<T> = { state: 'loading' } | { state: 'ok'; value: T } | { state: 'error'; error: string }

const KIND_ICON: Record<string, string> = { table: 'table', view: 'view', matview: 'view', foreign: 'table' }

export class Tree {
  readonly el: HTMLElement
  private conns: ConnectionConfig[] = []
  private connected = new Set<string>()
  private expanded: Set<string>
  private schemas = new Map<string, Load<SchemasResponse>>()
  private objects = new Map<string, Load<DbObject[]>>()
  private columns = new Map<string, Load<TableStructure>>()
  private filter = ''
  private selected: string | null = null
  private readonly list: HTMLElement

  constructor(
    private readonly handlers: TreeHandlers,
    private readonly storageKey: string,
  ) {
    this.expanded = new Set(JSON.parse(localStorage.getItem(storageKey) ?? '[]') as string[])
    this.list = h('div', { class: 'tree', role: 'tree' })
    this.el = this.list
  }

  setConnections(conns: ConnectionConfig[]): void {
    this.conns = conns
    this.render()
  }

  setFilter(text: string): void {
    this.filter = text.trim().toLowerCase()
    this.render()
  }

  setConnected(connId: string, on: boolean): void {
    if (on) this.connected.add(connId)
    else {
      this.connected.delete(connId)
      this.forget(connId)
    }
    this.render()
  }

  isConnected(connId: string): boolean {
    return this.connected.has(connId)
  }

  /** Zwischenspeicher einer Verbindung verwerfen (nach Neuladen, Trennen, Bearbeiten). */
  forget(connId: string): void {
    for (const map of [this.schemas, this.objects, this.columns])
      for (const k of [...map.keys()]) if (k === connId || k.startsWith(`${connId}/`)) map.delete(k)
  }

  refresh(connId: string): void {
    this.forget(connId)
    this.render()
  }

  /** Aufgeklappte Verbindungen nach dem Start wieder öffnen. */
  restore(): void {
    for (const c of this.conns) if (this.expanded.has(c.id)) this.ensureSchemas(c)
  }

  private save(): void {
    localStorage.setItem(this.storageKey, JSON.stringify([...this.expanded]))
  }

  private toggle(key: string, open?: boolean): void {
    const next = open ?? !this.expanded.has(key)
    if (next) this.expanded.add(key)
    else this.expanded.delete(key)
    this.save()
    this.render()
  }

  private load<T>(
    map: Map<string, Load<T>>,
    key: string,
    fetch: () => Promise<T>,
    after?: (v: T) => void,
    failed?: (error: string) => void,
  ): void {
    if (map.has(key)) return
    map.set(key, { state: 'loading' })
    fetch().then(
      (value) => {
        map.set(key, { state: 'ok', value })
        after?.(value)
        this.render()
      },
      (e: Error) => {
        map.set(key, { state: 'error', error: e.message })
        failed?.(e.message)
        this.render()
      },
    )
  }

  private ensureSchemas(c: ConnectionConfig): void {
    this.load(
      this.schemas,
      c.id,
      () => call<SchemasResponse>({ type: 'schemas', connId: c.id }),
      (v) => {
        this.connected.add(c.id)
        // Beim ersten Öffnen das Schema der Verbindung gleich aufklappen.
        const key = `${c.id}/${v.current ?? v.schemas[0]}`
        if (!this.expanded.has(`${c.id}#seen`) && (v.current || v.schemas.length === 1)) {
          this.expanded.add(key)
          this.expanded.add(`${c.id}#seen`)
          this.save()
        }
      },
      (error) => this.handlers.failed(c, error),
    )
  }

  private render(): void {
    const scroll = this.list.scrollTop
    const rows: HTMLElement[] = []
    for (const c of this.conns) this.renderConnection(c, rows)
    this.list.replaceChildren(...rows)
    this.list.scrollTop = scroll
  }

  private node(opts: {
    key: string
    depth: number
    label: string
    icon: string
    expandable: boolean
    detail?: string
    cls?: string
    onOpen?: () => void
    onMenu?: (e: MouseEvent) => void
    status?: 'on' | 'off' | 'loading' | 'error'
  }): HTMLElement {
    const open = this.expanded.has(opts.key)
    const row = h(
      'div',
      {
        class: `node${this.selected === opts.key ? ' selected' : ''}${opts.cls ? ` ${opts.cls}` : ''}`,
        role: 'treeitem',
        'aria-expanded': opts.expandable ? String(open) : null,
        tabindex: -1,
        style: `--depth:${opts.depth}`,
        title: opts.detail ? `${opts.label} · ${opts.detail}` : opts.label,
      },
      h(
        'span',
        { class: `twisty${opts.expandable ? '' : ' none'}${open ? ' open' : ''}` },
        icon('chevron', 12),
      ),
      opts.status ? h('span', { class: `dot ${opts.status}` }) : null,
      icon(opts.icon, 14),
      h('span', { class: 'label' }, opts.label),
      opts.detail ? h('span', { class: 'detail' }, opts.detail) : null,
    )
    row.addEventListener('click', (e) => {
      this.selected = opts.key
      const onTwisty = (e.target as HTMLElement).closest('.twisty')
      if (opts.expandable && (onTwisty || !opts.onOpen)) this.toggle(opts.key)
      else if (opts.onOpen) {
        opts.onOpen()
        this.render()
      }
    })
    row.addEventListener('dblclick', (e) => {
      if ((e.target as HTMLElement).closest('.twisty')) return
      if (opts.onOpen && opts.expandable) this.toggle(opts.key)
    })
    if (opts.onMenu)
      row.addEventListener('contextmenu', (e) => {
        e.preventDefault()
        this.selected = opts.key
        this.render()
        opts.onMenu!(e)
      })
    return row
  }

  private message(depth: number, text: string, cls = 'muted'): HTMLElement {
    return h('div', { class: `node message ${cls}`, style: `--depth:${depth}` }, text)
  }

  private renderConnection(c: ConnectionConfig, rows: HTMLElement[]): void {
    const key = c.id
    const s = this.schemas.get(key)
    const status =
      s?.state === 'loading'
        ? 'loading'
        : s?.state === 'error'
          ? 'error'
          : this.connected.has(key)
            ? 'on'
            : 'off'
    const detail =
      c.dialect === 'sqlite' ? c.file : `${c.user ? `${c.user}@` : ''}${c.host}${c.port ? `:${c.port}` : ''}`
    rows.push(
      this.node({
        key,
        depth: 0,
        label: c.name,
        icon: 'db',
        expandable: true,
        detail,
        status,
        cls: `conn${c.production ? ' production' : ''}`,
        onMenu: (e) =>
          contextMenu(e.clientX, e.clientY, [
            { label: t('tree.console'), run: () => this.handlers.openConsole(c.id, null) },
            s?.state === 'ok' && (s.value.current ?? s.value.schemas[0])
              ? {
                  label: t('tree.diagram'),
                  run: () => this.handlers.openDiagram(c.id, s.value.current ?? s.value.schemas[0], null),
                }
              : null,
            { label: t('tree.refresh'), run: () => this.refresh(c.id) },
            this.connected.has(c.id)
              ? {
                  label: t('tree.disconnect'),
                  run: () => void call({ type: 'disconnect', connId: c.id }),
                }
              : null,
            null,
            { label: t('tree.edit'), run: () => this.handlers.edit(c) },
            { label: t('tree.remove'), run: () => this.handlers.remove(c), danger: true },
          ]),
      }),
    )
    if (!this.expanded.has(key)) return
    this.ensureSchemas(c)
    if (!s || s.state === 'loading') return void rows.push(this.message(1, t('loading')))
    if (s.state === 'error') return void rows.push(this.message(1, s.error, 'error'))
    for (const schema of s.value.schemas) this.renderSchema(c, schema, rows)
  }

  private renderSchema(c: ConnectionConfig, schema: string, rows: HTMLElement[]): void {
    const key = `${c.id}/${schema}`
    const depth = 1
    rows.push(
      this.node({
        key,
        depth,
        label: schema,
        icon: 'schema',
        expandable: true,
        onMenu: (e) =>
          contextMenu(e.clientX, e.clientY, [
            { label: t('tree.console'), run: () => this.handlers.openConsole(c.id, schema) },
            { label: t('tree.diagram'), run: () => this.handlers.openDiagram(c.id, schema, null) },
            {
              label: t('tree.refresh'),
              run: () => {
                this.objects.delete(key)
                this.render()
              },
            },
          ]),
      }),
    )
    if (!this.expanded.has(key)) return
    this.load(this.objects, key, () => call<DbObject[]>({ type: 'objects', connId: c.id, schema }))
    const o = this.objects.get(key)
    if (!o || o.state === 'loading') return void rows.push(this.message(depth + 1, t('loading')))
    if (o.state === 'error') return void rows.push(this.message(depth + 1, o.error, 'error'))
    const list = this.filter ? o.value.filter((x) => x.name.toLowerCase().includes(this.filter)) : o.value
    if (!list.length) rows.push(this.message(depth + 1, this.filter ? t('tree.noMatch') : t('tree.empty')))
    for (const obj of list) this.renderObject(c, schema, obj, depth + 1, rows)
  }

  private renderObject(
    c: ConnectionConfig,
    schema: string,
    obj: DbObject,
    depth: number,
    rows: HTMLElement[],
  ): void {
    const key = `${c.id}/${schema}/${obj.name}`
    rows.push(
      this.node({
        key,
        depth,
        label: obj.name,
        icon: KIND_ICON[obj.kind] ?? 'table',
        expandable: true,
        detail: obj.kind === 'table' ? undefined : t(`kind.${obj.kind}`),
        onOpen: () => this.handlers.openTable(c.id, schema, obj),
        onMenu: (e) =>
          contextMenu(e.clientX, e.clientY, [
            { label: t('tree.openData'), run: () => this.handlers.openTable(c.id, schema, obj) },
            { label: t('tree.console'), run: () => this.handlers.openConsole(c.id, schema) },
            { label: t('tree.showInDiagram'), run: () => this.handlers.openDiagram(c.id, schema, obj.name) },
            { label: t('tree.copyName'), run: () => void navigator.clipboard.writeText(obj.name) },
          ]),
      }),
    )
    if (!this.expanded.has(key)) return
    this.load(this.columns, key, () =>
      call<TableStructure>({
        type: 'structure',
        connId: c.id,
        ref: { schema, table: obj.name },
        kind: obj.kind,
      }),
    )
    const s = this.columns.get(key)
    if (!s || s.state === 'loading') return void rows.push(this.message(depth + 1, t('loading')))
    if (s.state === 'error') return void rows.push(this.message(depth + 1, s.error, 'error'))
    for (const col of s.value.columns)
      rows.push(
        this.node({
          key: `${key}/${col.name}`,
          depth: depth + 1,
          label: col.name,
          icon: col.primaryKey ? 'key' : 'column',
          expandable: false,
          detail: `${col.type}${col.nullable ? '' : ' · not null'}`,
          cls: col.primaryKey ? 'pk' : undefined,
        }),
      )
  }
}
