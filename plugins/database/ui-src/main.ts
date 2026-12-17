import type { ConnectionConfig, DbObject, DetectedConnection, InitResponse } from '../shared/protocol'
import { connectionDialog } from './connDialog'
import { ConsoleTab, forgetCompletion } from './consoleTab'
import { DiagramTab } from './diagramTab'
import { h, icon, splitter } from './dom'
import { setTexts, t } from './i18n'
import { bridge, call, onConnectionState } from './rpc'
import './style.css'
import { TableTab } from './tableTab'
import { Tree } from './tree'

type Tab = { key: string; connId: string; pane: TableTab | ConsoleTab | DiagramTab }
type SavedTab =
  | { kind: 'table'; connId: string; schema: string; obj: DbObject }
  | { kind: 'console'; connId: string; id: string }
  | { kind: 'diagram'; connId: string; schema: string }

const app = document.getElementById('app')!

async function start(): Promise<void> {
  const ctx = await bridge.ready
  const init = await call<InitResponse>({ type: 'init' })
  setTexts(init.texts, ctx.lang)
  const scope = ctx.groupId ?? 'app'
  let conns = init.connections
  let detected: DetectedConnection[] = []
  const tabs: Tab[] = []
  let active: string | null = null

  const conn = (id: string): ConnectionConfig | undefined => conns.find((c) => c.id === id)

  // ---------- Seitenleiste ----------
  const tree = new Tree(
    {
      openTable: (connId, schema, obj) => openTable(connId, schema, obj),
      openConsole: (connId, schema) => openConsole(connId, null, schema),
      openDiagram: (connId, schema, table) => openDiagram(connId, schema, table),
      edit: (c) => void edit(c),
      remove: (c) => void remove(c),
      failed: () => undefined,
    },
    `tree:${scope}`,
  )
  const suggestions = h('div', { class: 'suggestions' })
  const filter = h('input', {
    class: 'tree-filter',
    placeholder: t('tree.filter'),
    spellcheck: 'false',
    oninput: () => tree.setFilter(filter.value),
  })
  const filterBox = h('div', { class: 'side-filter' }, filter)
  const side = h(
    'aside',
    { class: 'side' },
    h(
      'div',
      { class: 'side-head' },
      h('span', { class: 'title' }, t('side.title')),
      h('span', { class: 'spacer' }),
      h('button', { class: 'icon-btn', title: t('side.new'), onclick: () => void create() }, icon('plus')),
    ),
    filterBox,
    tree.el,
    suggestions,
  )

  // ---------- Reiter ----------
  const tabBar = h('div', { class: 'tabs', role: 'tablist' })
  const panes = h('div', { class: 'panes' })
  const empty = h('div', { class: 'empty' })
  const main = h('main', { class: 'content' }, tabBar, panes, empty)
  let sideWidth = Number(localStorage.getItem('sideWidth')) || 280
  let w0 = 0
  const split = splitter(
    'vertical',
    () => (w0 = sideWidth),
    (dx) => {
      sideWidth = Math.min(600, Math.max(180, w0 + dx))
      side.style.width = `${sideWidth}px`
      localStorage.setItem('sideWidth', String(sideWidth))
    },
  )
  side.style.width = `${sideWidth}px`
  app.replaceChildren(side, split, main)

  const persist = (): void => {
    const saved: SavedTab[] = tabs.map((tab) =>
      tab.pane instanceof TableTab
        ? { kind: 'table', connId: tab.connId, ...tab.pane.saved }
        : tab.pane instanceof DiagramTab
          ? { kind: 'diagram', connId: tab.connId, ...tab.pane.saved }
          : { kind: 'console', connId: tab.connId, id: tab.pane.id },
    )
    localStorage.setItem(`tabs:${scope}`, JSON.stringify({ saved, active }))
  }

  const renderTabs = (): void => {
    tabBar.replaceChildren(
      ...tabs.map((tab) => {
        const c = conn(tab.connId)
        const isTable = tab.pane instanceof TableTab
        const isDiagram = tab.pane instanceof DiagramTab
        const close = h(
          'span',
          {
            class: 'close',
            title: t('tab.close'),
            onclick: (e) => {
              e.stopPropagation()
              void requestClose(tab.key)
            },
          },
          icon('close', 11),
        )
        const el = h(
          'div',
          {
            class: `tab${tab.key === active ? ' on' : ''}${c?.production ? ' production' : ''}`,
            role: 'tab',
            title: `${c?.name ?? ''} · ${tab.pane.title}`,
            onclick: () => activate(tab.key),
            onauxclick: (e) => (e as MouseEvent).button === 1 && void requestClose(tab.key),
          },
          icon(isTable ? 'table' : isDiagram ? 'diagram' : 'console', 13),
          h(
            'span',
            { class: 'label' },
            isTable ? tab.pane.title : t(isDiagram ? 'tab.diagram' : 'tab.console', { name: tab.pane.title }),
          ),
          close,
        )
        return el
      }),
    )
    for (const tab of tabs) tab.pane.el.hidden = tab.key !== active
    const none = !tabs.length
    tabBar.hidden = none
    panes.hidden = none
    empty.hidden = !none
    if (none) renderEmpty()
  }

  const activate = (key: string): void => {
    active = key
    renderTabs()
    persist()
    tabs.find((x) => x.key === key)?.pane.focus()
  }

  const add = (tab: Tab): void => {
    tabs.push(tab)
    panes.append(tab.pane.el)
    activate(tab.key)
  }

  const closeTab = (key: string): void => {
    const i = tabs.findIndex((x) => x.key === key)
    if (i < 0) return
    const [tab] = tabs.splice(i, 1)
    tab.pane.el.remove()
    if (tab.pane instanceof ConsoleTab) tab.pane.dispose()
    if (active === key) active = tabs[Math.min(i, tabs.length - 1)]?.key ?? null
    renderTabs()
    persist()
    if (active) tabs.find((x) => x.key === active)?.pane.focus()
  }

  /** Schließen durch den Nutzer: bei offenen Änderungen erst fragen. */
  const requestClose = async (key: string): Promise<void> => {
    const tab = tabs.find((x) => x.key === key)
    if (tab?.pane instanceof TableTab && tab.pane.hasPending) {
      const ok = await call<boolean>({
        type: 'confirm',
        message: t('edit.closeQuestion', { name: tab.pane.title }),
        ok: t('edit.discard'),
      })
      if (!ok) return
    }
    closeTab(key)
  }

  function openTable(connId: string, schema: string, obj: DbObject, focus = true): void {
    const c = conn(connId)
    if (!c) return
    const key = `table:${connId}:${schema}:${obj.name}`
    if (tabs.some((x) => x.key === key)) return void (focus && activate(key))
    const tab = { key, connId, pane: new TableTab(c, schema, obj, init.pageSize) }
    if (focus) add(tab)
    else {
      tabs.push(tab)
      panes.append(tab.pane.el)
    }
  }

  function openDiagram(connId: string, schema: string, table: string | null, focus = true): void {
    const c = conn(connId)
    if (!c) return
    const key = `diagram:${connId}:${schema}`
    const open = tabs.find((x) => x.key === key)
    if (open) {
      if (focus) activate(key)
      if (table && open.pane instanceof DiagramTab) open.pane.reveal(table)
      return
    }
    const pane = new DiagramTab(c, schema, { openTable: (s, obj) => openTable(connId, s, obj) }, table)
    const tab = { key, connId, pane }
    if (focus) add(tab)
    else {
      tabs.push(tab)
      panes.append(pane.el)
    }
  }

  function openConsole(connId: string, id: string | null, schema: string | null, focus = true): void {
    const c = conn(connId)
    if (!c) return
    const pane = new ConsoleTab(c, id, schema)
    const tab = { key: `console:${pane.id}`, connId, pane }
    if (focus) add(tab)
    else {
      tabs.push(tab)
      panes.append(pane.el)
    }
  }

  // ---------- Verbindungen ----------
  const setConnections = (list: ConnectionConfig[]): void => {
    conns = list
    filterBox.hidden = !conns.length
    tree.setConnections(conns)
    renderSuggestions()
    renderTabs()
  }

  /** Nur ein Dialog zur Zeit (Doppelklick auf einen Vorschlag legt sonst zwei an). */
  let dialogOpen = false
  async function create(prefill?: DetectedConnection): Promise<void> {
    if (dialogOpen) return
    dialogOpen = true
    const list = await connectionDialog(
      prefill
        ? { config: prefill.config, password: prefill.password, source: prefill.source }
        : {
            config: {
              name: '',
              dialect: 'postgres',
              host: 'localhost',
              port: 5432,
              database: '',
              user: '',
              file: '',
              readOnly: false,
              production: false,
            },
          },
    ).finally(() => (dialogOpen = false))
    if (!list) return
    setConnections(list)
  }

  async function edit(c: ConnectionConfig): Promise<void> {
    if (dialogOpen) return
    dialogOpen = true
    const hasPassword = await call<boolean>({ type: 'hasPassword', connId: c.id }).catch(() => false)
    const list = await connectionDialog({ config: c, hasPassword }).finally(() => (dialogOpen = false))
    if (!list) return
    tree.forget(c.id)
    forgetCompletion(c.id)
    // Offene Reiter tragen die alte Konfiguration: schließen, damit nichts gegen die alte Datenbank läuft.
    for (const tab of tabs.filter((x) => x.connId === c.id)) closeTab(tab.key)
    setConnections(list)
  }

  async function remove(c: ConnectionConfig): Promise<void> {
    const ok = await call<boolean>({
      type: 'confirm',
      message: t('confirm.remove', { name: c.name }),
      detail: t('confirm.removeDetail'),
      ok: t('tree.remove'),
    })
    if (!ok) return
    for (const tab of tabs.filter((x) => x.connId === c.id)) closeTab(tab.key)
    setConnections(await call<ConnectionConfig[]>({ type: 'remove', connId: c.id }))
  }

  /** Vorschläge, die noch nicht angelegt sind. */
  const openSuggestions = (): DetectedConnection[] =>
    detected.filter(
      (d) =>
        !conns.some((c) =>
          d.config.dialect === 'sqlite'
            ? c.dialect === 'sqlite' && c.file === d.config.file
            : c.dialect === d.config.dialect &&
              c.host === d.config.host &&
              c.port === d.config.port &&
              c.database === d.config.database,
        ),
    )

  const suggestionList = (items: DetectedConnection[]): HTMLElement =>
    h(
      'div',
      { class: 'suggestion-list' },
      items.map((d) =>
        h(
          'button',
          { class: 'suggestion', title: d.source, onclick: () => void create(d) },
          icon('db', 14),
          h(
            'span',
            { class: 'text' },
            h('span', { class: 'label' }, d.config.name),
            h('span', { class: 'detail' }, d.source),
          ),
          h('span', { class: 'add' }, icon('plus', 12)),
        ),
      ),
    )

  function renderSuggestions(): void {
    const items = openSuggestions()
    suggestions.hidden = !items.length || !conns.length
    suggestions.replaceChildren(
      h('div', { class: 'side-section' }, t('side.detected')),
      suggestionList(items),
    )
  }

  function renderEmpty(): void {
    const items = openSuggestions()
    empty.replaceChildren(
      h(
        'div',
        { class: 'empty-card' },
        icon('db', 32),
        h('h2', {}, conns.length ? t('empty.pick') : t('empty.title')),
        h('p', { class: 'muted' }, conns.length ? t('empty.pickHint') : t('empty.hint')),
        conns.length
          ? null
          : h('button', { class: 'primary', onclick: () => void create() }, icon('plus', 12), t('side.new')),
        !conns.length && items.length
          ? h(
              'div',
              { class: 'empty-suggestions' },
              h('div', { class: 'side-section' }, t('side.detected')),
              suggestionList(items),
            )
          : null,
      ),
    )
  }

  onConnectionState((connId, state) => {
    tree.setConnected(connId, state === 'connected')
    if (state === 'disconnected') forgetCompletion(connId)
  })

  // Tastenkürzel, die stellwerk nicht selbst belegt.
  addEventListener('keydown', (e) => {
    if (e.altKey && e.metaKey && e.key.toLowerCase() === 'n') {
      e.preventDefault()
      const tab = tabs.find((x) => x.key === active)
      const c = tab ? tab.connId : conns[0]?.id
      if (c) openConsole(c, null, null)
    }
  })

  // ---------- Start ----------
  setConnections(conns)
  tree.restore()
  try {
    const raw = JSON.parse(localStorage.getItem(`tabs:${scope}`) ?? 'null') as {
      saved: SavedTab[]
      active: string | null
    } | null
    for (const s of raw?.saved ?? []) {
      if (!conn(s.connId)) continue
      if (s.kind === 'table') openTable(s.connId, s.schema, s.obj, false)
      else if (s.kind === 'diagram') openDiagram(s.connId, s.schema, null, false)
      else openConsole(s.connId, s.id, null, false)
    }
    active = tabs.some((x) => x.key === raw?.active) ? raw!.active : (tabs[0]?.key ?? null)
  } catch {
    // alte Daten – ignorieren
  }
  renderTabs()
  detected = await call<DetectedConnection[]>({ type: 'detect' }).catch(() => [])
  renderSuggestions()
  renderTabs()
}

start().catch((e: Error) => {
  app.replaceChildren(h('p', { class: 'error pad' }, e.message))
})
