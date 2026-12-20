import { contextMenu, h, icon, splitter } from '../../database/ui-src/dom'
import { setTexts, t } from '../../database/ui-src/i18n'
import { OPERATOR_NAMES } from '../shared/assert'
import type { Pair } from '../shared/bru'
import { isCurl, parseCurl } from '../shared/curl'
import { formatJson } from '../shared/json'
import {
  isLocal,
  type Collection,
  type CollectionInfo,
  type Env,
  type ImportResponse,
  type Listing,
  type InitResponse,
  type Opened,
  type Outcome,
  type RunStep,
  type Saved,
  type Settings,
} from '../shared/protocol'
import {
  AUTH_MODES,
  BODY_MODES,
  emptyRequest,
  METHODS,
  paramsFromUrl,
  urlWithParams,
  type BodyMode,
  type Method,
  type RestRequest,
} from '../shared/request'
import { authEditor } from './auth'
import { askName, choose, dialog, envDialog, settingsDialog } from './dialog'
import { filePicker } from './filePicker'
import { pairTable } from './pairs'
import { showOutcome, showRun } from './response'
import { bridge, call, setStepListener } from './rpc'
import './style.css'

interface Doc {
  path: string
  request: RestRequest
  saved: string
  hash: string
  outcome: Outcome | null
  busy: boolean
}

const COMMON_HEADERS = [
  'Accept',
  'Authorization',
  'Content-Type',
  'Cookie',
  'If-None-Match',
  'User-Agent',
  'X-Request-Id',
]
const app = document.getElementById('app')!

async function start(): Promise<void> {
  const ctx = await bridge.ready
  let init: InitResponse
  try {
    init = await call<InitResponse>({ type: 'init' })
  } catch (e) {
    app.append(h('p', { class: 'error pad' }, (e as Error).message))
    return
  }
  setTexts(init.texts, ctx.lang)
  const store = (key: string): string => `${key}:${ctx.groupId}`

  let collections: Collection[] = init.collections
  let coll: string | null = null
  let info: CollectionInfo | null = null
  let env: string | null = null
  /** Geöffnete Anfragen mit ungespeicherten Änderungen und letzter Antwort. */
  const docs = new Map<string, Doc>()
  let current: Doc | null = null
  let tab: 'params' | 'headers' | 'auth' | 'body' | 'vars' | 'asserts' | 'docs' = 'params'
  let steps: RunStep[] | null = null
  let running = false
  const closed = new Set<string>()

  const toast = h('div', { class: 'toast', role: 'status', hidden: true })
  let toastTimer = 0
  const say = (text: string, bad = false): void => {
    toast.textContent = text
    toast.className = `toast ${bad ? 'bad' : ''}`
    toast.hidden = false
    clearTimeout(toastTimer)
    toastTimer = window.setTimeout(() => (toast.hidden = true), 5000)
  }
  const guard = <T>(p: Promise<T>): Promise<T | undefined> =>
    p.catch((e: Error) => {
      say(e.message, true)
      return undefined
    })

  const side = h('aside', { class: 'side' })
  const editor = h('section', { class: 'editor' })
  const result = h('section', { class: 'result' })
  let width = Number(localStorage.getItem('side')) || 260
  let height = Number(localStorage.getItem('result')) || 320
  let from = 0
  const apply = (): void => {
    side.style.width = `${width}px`
    result.style.height = `${height}px`
  }
  apply()
  app.append(
    side,
    splitter(
      'vertical',
      () => (from = width),
      (dx) => {
        width = Math.min(520, Math.max(180, from + dx))
        localStorage.setItem('side', String(width))
        apply()
      },
    ),
    h(
      'main',
      { class: 'content' },
      editor,
      splitter(
        'horizontal',
        () => (from = height),
        (_dx, dy) => {
          height = Math.min(innerHeight - 160, Math.max(80, from - dy))
          localStorage.setItem('result', String(height))
          apply()
        },
      ),
      result,
    ),
    toast,
  )

  const isDirty = (d: Doc): boolean => JSON.stringify(d.request) !== d.saved
  const nameOf = (path: string): string => info?.items.find((x) => x.path === path)?.name ?? path

  // ---------- Entwürfe ----------

  // Ungespeichertes übersteht ein Neuladen des Fensters (Sprachwechsel, Neustart).
  const draftKey = (): string => store(`drafts:${coll}`)
  function loadDrafts(): Doc[] {
    try {
      const raw = JSON.parse(localStorage.getItem(draftKey()) ?? '[]') as Pick<
        Doc,
        'path' | 'request' | 'saved' | 'hash'
      >[]
      return raw.map((d) => ({
        ...d,
        request: { ...emptyRequest(''), ...d.request },
        outcome: null,
        busy: false,
      }))
    } catch {
      return []
    }
  }
  function keepDrafts(): void {
    if (coll === null) return
    const list = [...docs.values()]
      .filter(isDirty)
      .map(({ path, request, saved, hash }) => ({ path, request, saved, hash }))
    try {
      if (list.length) localStorage.setItem(draftKey(), JSON.stringify(list))
      else localStorage.removeItem(draftKey())
    } catch {
      // Speicher voll: dann eben ohne Netz.
    }
  }

  // ---------- Sammlung ----------

  async function select(id: string | null): Promise<void> {
    coll = id
    docs.clear()
    current = null
    steps = null
    env = (id !== null && localStorage.getItem(store(`env:${id}`))) || null
    if (id !== null) {
      localStorage.setItem(store('coll'), id)
      for (const d of loadDrafts()) docs.set(d.path, d)
    }
    await reload()
    renderEditor()
    renderResult()
  }
  async function reload(fresh = false): Promise<void> {
    info = coll === null ? null : ((await guard(call<CollectionInfo>({ type: 'load', coll, fresh }))) ?? null)
    if (info) {
      // Nur ohne frühere Wahl die erste nehmen; „Keine“ bleibt eine Wahl, eine verschwundene wird nicht ersetzt.
      if (env === null && localStorage.getItem(store(`env:${coll}`)) === null) env = info.envs[0] ?? null
      else if (env !== null && !info.envs.includes(env)) env = null
    }
    renderSide()
  }
  async function refreshAll(fresh = false): Promise<void> {
    const r = await guard(call<InitResponse>({ type: 'init' }))
    if (r) collections = r.collections
    await reload(fresh)
  }

  function renderSide(): void {
    const parentOf = (path: string): string => path.slice(0, Math.max(0, path.lastIndexOf('/')))
    const rows: HTMLElement[] = []
    const draw = (parent: string, depth: number): void => {
      for (const f of info!.folders.filter((x) => parentOf(x) === parent)) {
        const open = !closed.has(f)
        const toggle = (): void => {
          if (open) closed.add(f)
          else closed.delete(f)
          renderSide()
        }
        rows.push(
          h(
            'button',
            {
              class: 'row folder',
              style: `--depth:${depth}`,
              'aria-expanded': String(open),
              onclick: toggle,
              oncontextmenu: (e) => {
                e.preventDefault()
                const m = e as MouseEvent
                contextMenu(m.clientX, m.clientY, [
                  { label: t('menu.newHere'), run: () => create(f) },
                  { label: t('menu.run'), run: () => void runAll(f) },
                ])
              },
            },
            h('span', { class: `chevron ${open ? 'open' : ''}` }, icon('chevron', 10)),
            f.slice(f.lastIndexOf('/') + 1),
          ),
        )
        if (open) draw(f, depth + 1)
      }
      const items = info!.items.filter((x) => x.folder === parent)
      for (const x of items.sort((a, b) => a.seq - b.seq || a.name.localeCompare(b.name))) {
        const d = docs.get(x.path)
        rows.push(
          h(
            'button',
            {
              class: `row ${current?.path === x.path ? 'on' : ''}`,
              style: `--depth:${depth}`,
              title: isLocal(coll!) ? x.name : x.path,
              onclick: () => void open(x.path),
              oncontextmenu: (e) => {
                e.preventDefault()
                const m = e as MouseEvent
                contextMenu(m.clientX, m.clientY, [
                  { label: t('menu.duplicate'), run: () => void duplicate(x.path) },
                  ...(x.removable || x.changed
                    ? [
                        null,
                        {
                          label: t(x.removable ? 'menu.delete' : 'menu.reset'),
                          danger: true,
                          run: () => void remove(x.path),
                        },
                      ]
                    : []),
                ])
              },
            },
            h('span', { class: `method ${x.method ?? ''}` }, x.method ? short(x.method) : '–'),
            h('span', { class: 'row-name' }, x.name),
            x.changed ? h('span', { class: 'changed', title: t('item.changed') }, icon('edit', 10)) : null,
            d && isDirty(d) ? h('span', { class: 'dirty', title: t('unsaved') }, '●') : null,
          ),
        )
      }
    }
    if (info) draw('', 0)
    side.replaceChildren(
      h(
        'div',
        { class: 'side-head' },
        collections.length
          ? h(
              'select',
              {
                'aria-label': t('coll.label'),
                onchange: (e) => {
                  const next = (e.target as HTMLSelectElement).value
                  if ([...docs.values()].some(isDirty)) {
                    say(t('unsavedFirst'), true)
                    renderSide()
                  } else void select(next)
                },
              },
              collections.map((c) => h('option', { value: c.id, selected: c.id === coll }, c.name)),
            )
          : h('span', { class: 'title' }, t('coll.label')),
        h('span', { class: 'spacer' }),
        h(
          'button',
          { class: 'icon-btn', title: t('refresh'), onclick: () => void refreshAll(true) },
          icon('refresh'),
        ),
        coll === null
          ? null
          : h(
              'button',
              { class: 'icon-btn', title: t('coll.settings'), onclick: () => void editSettings() },
              icon('sliders'),
            ),
        h(
          'button',
          { class: 'icon-btn', title: t('add'), onclick: (e) => addMenu(e as MouseEvent) },
          icon('plus'),
        ),
      ),
      coll === null
        ? h(
            'div',
            { class: 'pad' },
            h('p', { class: 'muted' }, t('coll.none')),
            h('button', { class: 'primary', onclick: () => importDialog() }, t('import.button')),
            h('button', { onclick: newCollection }, t('coll.new')),
            h('p', { class: 'muted' }, t('coll.where')),
          )
        : h(
            'div',
            { class: 'env' },
            h(
              'select',
              {
                'aria-label': t('env.label'),
                onchange: (e) => {
                  env = (e.target as HTMLSelectElement).value || null
                  localStorage.setItem(store(`env:${coll}`), env ?? '')
                },
              },
              h('option', { value: '' }, t('env.none')),
              (info?.envs ?? []).map((n) => h('option', { value: n, selected: n === env }, n)),
            ),
            h(
              'button',
              { class: 'icon-btn', title: t('env.edit'), disabled: !env, onclick: () => void editEnv() },
              icon('edit'),
            ),
            h(
              'button',
              { class: 'icon-btn', title: t('menu.run'), onclick: () => void runAll('') },
              icon('playAll'),
            ),
          ),
      info?.note ? h('p', { class: 'source-note', role: 'status' }, info.note) : '',
      h('div', { class: 'rows' }, rows),
    )
  }
  const short = (m: string): string => ({ delete: 'DEL', options: 'OPT', patch: 'PAT' })[m] ?? m.toUpperCase()

  function addMenu(e: MouseEvent): void {
    contextMenu(e.clientX, e.clientY, [
      ...(coll === null
        ? []
        : [
            { label: t('menu.new'), run: () => create('') },
            { label: t('env.new'), run: () => newEnv() },
          ]),
      { label: t('import.button'), run: importDialog },
      { label: t('coll.new'), run: newCollection },
    ])
  }

  function newCollection(): void {
    askName(t('coll.new'), t('create'), 'API', async (name) => {
      if ([...docs.values()].some(isDirty)) throw new Error(t('unsavedFirst'))
      const id = await call<string>({ type: 'newCollection', name })
      await refreshAll()
      await select(id)
    })
  }

  function importDialog(): void {
    const source = h('input', {
      required: true,
      spellcheck: 'false',
      placeholder: 'http://localhost:8080/v3/api-docs',
      'aria-label': t('import.source'),
    })
    const files = filePicker(source, (dir) => call<Listing>({ type: 'browse', dir }))
    void guard(call<string[]>({ type: 'specs' })).then((list) => files.suggest(list ?? []))
    dialog(
      t('import.title'),
      t('import.ok'),
      [h('p', { class: 'muted' }, t('import.text')), source, files.el],
      async () => {
        if ([...docs.values()].some(isDirty)) throw new Error(t('unsavedFirst'))
        const r = await call<ImportResponse>({ type: 'import', source: source.value })
        await refreshAll()
        await select(r.coll)
        say(t('import.done', { count: r.count }))
      },
    )
  }

  // ---------- Umgebungen ----------

  const saveEnv = async (next: Env): Promise<void> => {
    env = await call<string>({ type: 'saveEnv', coll: coll!, env: next })
    localStorage.setItem(store(`env:${coll}`), env)
    await reload()
  }
  const newEnv = (wanted: string[] = []): void =>
    envDialog(
      {
        name: '',
        hash: null,
        vars: [],
        secrets: wanted.map((name) => ({ name, isSet: false, value: null })),
      },
      true,
      saveEnv,
    )
  async function editEnv(wanted: string[] = []): Promise<void> {
    const e = await guard(call<Env>({ type: 'env', coll: coll!, name: env! }))
    if (!e) return
    // Gerade vermisste Werte gleich mit anbieten.
    for (const name of wanted)
      if (![...e.vars, ...e.secrets].some((x) => x.name === name))
        e.secrets.push({ name, isSet: false, value: null })
    envDialog(e, false, saveEnv)
    if (wanted.length)
      document.querySelector<HTMLElement>('.dlg input[type=password]:placeholder-shown')?.focus()
  }

  async function editSettings(): Promise<void> {
    const id = coll!
    const s = await guard(call<Settings>({ type: 'settings', coll: id }))
    if (!s) return
    settingsDialog(s, isLocal(id), COMMON_HEADERS, {
      save: async (settings) => {
        await call({ type: 'saveSettings', coll: id, settings })
        await refreshAll()
      },
      remove: async () => {
        if (!(await call<boolean>({ type: 'removeCollection', coll: id }))) return false
        docs.clear()
        keepDrafts()
        localStorage.removeItem(store(`env:${id}`))
        await refreshAll()
        await select(collections[0]?.id ?? null)
        return true
      },
    })
  }

  // ---------- Anfragen ----------

  async function open(path: string): Promise<void> {
    let d = docs.get(path)
    if (!d) {
      const r = await guard(call<Opened>({ type: 'open', coll: coll!, path }))
      if (!r) return
      d = {
        path,
        request: r.request,
        saved: JSON.stringify(r.request),
        hash: r.hash,
        outcome: null,
        busy: false,
      }
      docs.set(path, d)
    } else if (!isDirty(d)) {
      // Seit dem letzten Öffnen vielleicht von außen geändert.
      const r = await guard(call<Opened>({ type: 'open', coll: coll!, path }))
      if (r && r.hash !== d.hash)
        Object.assign(d, { request: r.request, saved: JSON.stringify(r.request), hash: r.hash })
    }
    current = d
    steps = null
    renderSide()
    renderEditor()
    renderResult()
  }
  function create(folder: string, from?: RestRequest): void {
    askName(t('menu.new'), t('create'), from?.name ?? '', async (name) => {
      const request = { ...(from ?? emptyRequest(name)), name, seq: (info?.items.length ?? 0) + 1 }
      const path = await call<string>({ type: 'create', coll: coll!, folder, request })
      await reload()
      await open(path)
    })
  }
  async function duplicate(path: string): Promise<void> {
    const r =
      docs.get(path)?.request ?? (await guard(call<Opened>({ type: 'open', coll: coll!, path })))?.request
    if (r) create(info?.items.find((x) => x.path === path)?.folder ?? '', structuredClone(r))
  }
  async function remove(path: string): Promise<void> {
    if (!(await guard(call<boolean>({ type: 'remove', coll: coll!, path })))) return
    docs.delete(path)
    keepDrafts()
    if (current?.path === path) current = null
    await reload()
    // Zurückgesetzt statt gelöscht: gleich den Stand der Beschreibung zeigen.
    if (current === null && info?.items.some((x) => x.path === path)) return open(path)
    renderEditor()
    renderResult()
  }
  const saving = new Set<Doc>()
  async function save(force: string | null = null): Promise<void> {
    const d = current
    if (!d || !isDirty(d) || saving.has(d)) return
    saving.add(d)
    const request = structuredClone(d.request)
    const hash = force ?? d.hash
    const r = await guard(call<Saved>({ type: 'save', coll: coll!, path: d.path, request, hash }))
    saving.delete(d)
    if (!r) return
    if (!r.ok) return conflict(d, r.hash)
    Object.assign(d, { hash: r.hash, saved: JSON.stringify(request) })
    keepDrafts()
    await reload()
    renderHead()
  }
  /** Die Datei hat sich geändert, während hier bearbeitet wurde. */
  function conflict(d: Doc, hash: string): void {
    choose(t('conflict.title'), t('conflict.text'), [
      {
        label: t('conflict.reload'),
        run: () => {
          docs.delete(d.path)
          keepDrafts()
          void open(d.path)
        },
      },
      { label: t('conflict.overwrite'), run: () => void save(hash) },
    ])
  }
  async function sendNow(): Promise<void> {
    const d = current
    if (!d) return
    if (d.busy) return void call({ type: 'cancel' })
    d.busy = true
    steps = null
    renderHead()
    renderResult()
    const { path, request } = d
    const outcome = await guard(call<Outcome>({ type: 'send', coll: coll!, path, request, env }))
    d.busy = false
    d.outcome = outcome ?? null
    if (current !== d) return
    renderHead()
    renderResult()
  }
  async function runAll(folder: string): Promise<void> {
    if ([...docs.values()].some(isDirty)) return say(t('unsavedFirst'), true)
    steps = []
    running = true
    const n = await guard(call<number | null>({ type: 'run', coll: coll!, folder, env }))
    running = false
    if (!n) steps = null
    renderResult()
  }
  setStepListener((s) => {
    steps?.push(s)
    renderResult()
  })
  async function copyCurl(): Promise<void> {
    const { path, request } = current!
    const text = await guard(call<string>({ type: 'curl', coll: coll!, path, request, env }))
    if (!text) return
    // Die Seite darf die Zwischenablage nicht über `navigator.clipboard` beschreiben.
    const area = h('textarea', { class: 'offscreen' })
    area.value = text
    document.body.append(area)
    area.select()
    document.execCommand('copy')
    area.remove()
    say(t('curl.copied'))
  }

  // ---------- Editor ----------

  const head = h('div', { class: 'bar request-bar' })
  const tabs = h('div', { class: 'tabs', role: 'tablist' })
  const pane = h('div', { class: 'pane' })
  const sendButton = h('button', { class: 'primary', onclick: () => void sendNow() })
  const saveButton = h('button', { onclick: () => void save() }, t('save'))

  let draftTimer = 0
  const changed = (): void => {
    clearTimeout(draftTimer)
    draftTimer = window.setTimeout(keepDrafts, 400)
    renderHead()
    renderTabs()
    const dot = side.querySelector('.row.on .dirty')
    if (!!dot !== isDirty(current!)) renderSide()
  }
  function renderHead(): void {
    if (!current) return
    sendButton.textContent = t(current.busy ? 'stop' : 'send')
    saveButton.disabled = !isDirty(current)
  }
  function renderEditor(): void {
    if (!current) {
      editor.replaceChildren(h('p', { class: 'muted pad' }, t(coll === null ? 'empty.noColl' : 'empty')))
      return
    }
    const r = current.request
    const url = h('input', {
      class: 'url',
      value: r.url,
      placeholder: '{{baseUrl}}/…',
      'aria-label': 'URL',
      spellcheck: 'false',
      oninput: () => {
        const curl = isCurl(url.value) ? parseCurl(url.value) : null
        if (curl) {
          Object.assign(r, curl, {
            name: r.name,
            seq: r.seq,
            docs: r.docs,
            asserts: r.asserts,
            scripts: r.scripts,
            varsBefore: r.varsBefore,
            varsAfter: r.varsAfter,
          })
          renderEditor()
          changed()
          renderSide()
          say(t('curl.read'))
          return
        }
        r.url = url.value
        Object.assign(r, paramsFromUrl(r.url, r.query, r.path))
        changed()
        if (tab === 'params') renderPane()
      },
      onkeydown: (e) => {
        if ((e as KeyboardEvent).key === 'Enter') void sendNow()
      },
    })
    head.replaceChildren(
      h(
        'select',
        {
          class: 'method-select',
          'aria-label': t('method'),
          onchange: (e) => {
            r.method = (e.target as HTMLSelectElement).value as Method
            changed()
          },
        },
        METHODS.map((m) => h('option', { value: m, selected: m === r.method }, m.toUpperCase())),
      ),
      url,
      sendButton,
      saveButton,
      h('button', { class: 'icon-btn', title: t('curl.copy'), onclick: () => void copyCurl() }, icon('copy')),
    )
    editor.replaceChildren(head, tabs, pane)
    renderHead()
    renderTabs()
    renderPane()
  }
  function renderTabs(): void {
    const r = current!.request
    const count = (n: number): string => (n ? ` ${n}` : '')
    const on = (l: Pair[]): number => l.filter((p) => p.enabled).length
    const all: [typeof tab, string][] = [
      ['params', t('tab.params') + count(on(r.query) + r.path.length)],
      ['headers', t('tab.headers') + count(on(r.headers))],
      ['auth', t('tab.auth')],
      ['body', t('tab.body')],
      ['vars', t('tab.vars') + count(on(r.varsBefore) + on(r.varsAfter))],
      ['asserts', t('tab.asserts') + count(on(r.asserts))],
      ['docs', t('tab.docs')],
    ]
    tabs.replaceChildren(
      ...all.map(([id, label]) =>
        h(
          'button',
          {
            role: 'tab',
            'aria-selected': String(id === tab),
            class: id === tab ? 'on' : '',
            onclick: () => {
              tab = id
              renderTabs()
              renderPane()
            },
          },
          label,
        ),
      ),
    )
  }
  function renderPane(): void {
    const r = current!.request
    const table = (
      key: 'headers' | 'form' | 'multipart' | 'varsBefore' | 'varsAfter' | 'asserts',
      o = {},
    ): HTMLElement =>
      pairTable(
        r[key],
        (next) => {
          r[key] = next
          changed()
        },
        o,
      )
    const area = (value: string, set: (v: string) => void, label: string): HTMLTextAreaElement => {
      const e = h('textarea', {
        spellcheck: 'false',
        'aria-label': label,
        oninput: () => {
          set(e.value)
          changed()
        },
        onkeydown: (x) => {
          const k = x as KeyboardEvent
          if (k.key !== 'Tab' || k.shiftKey || k.metaKey || k.ctrlKey || k.altKey) return
          k.preventDefault()
          e.setRangeText('  ', e.selectionStart, e.selectionEnd, 'end')
          e.dispatchEvent(new Event('input'))
        },
      })
      e.value = value
      return e
    }
    const picker = <T extends string>(
      list: readonly T[],
      value: T,
      label: (v: T) => string,
      set: (v: T) => void,
    ) =>
      h(
        'select',
        {
          onchange: (e) => {
            set((e.target as HTMLSelectElement).value as T)
            changed()
            renderPane()
          },
        },
        list.map((v) => h('option', { value: v, selected: v === value }, label(v))),
      )
    const title = (key: string): HTMLElement => h('h3', {}, t(key))
    const note = (key: string, vars = {}): HTMLElement => h('p', { class: 'muted' }, t(key, vars))
    const parts: (HTMLElement | null)[] = []
    if (tab === 'params') {
      parts.push(
        title('params.query'),
        pairTable(r.query, (next) => {
          r.query = next
          r.url = urlWithParams(r.url, next)
          ;(head.querySelector('.url') as HTMLInputElement).value = r.url
          changed()
        }),
      )
      if (r.path.length)
        parts.push(
          title('params.path'),
          pairTable(
            r.path,
            (next) => {
              r.path = next
              changed()
            },
            { fixedNames: true },
          ),
        )
    } else if (tab === 'headers') parts.push(table('headers', { suggestions: COMMON_HEADERS }))
    else if (tab === 'auth') {
      parts.push(authEditor(r, AUTH_MODES, [], changed))
    } else if (tab === 'body') {
      const mode = picker<BodyMode>(
        BODY_MODES,
        r.body,
        (v) => t(`body.${v}`),
        (v) => {
          r.body = v
          r.otherBody = ''
        },
      )
      const isJson = r.body === 'json'
      parts.push(
        h(
          'div',
          { class: 'line' },
          mode,
          isJson
            ? h(
                'button',
                {
                  class: 'small',
                  onclick: () => {
                    r.texts.json = formatJson(r.texts.json ?? '')
                    changed()
                    renderPane()
                  },
                },
                t('body.format'),
              )
            : null,
        ),
      )
      const m = r.body
      if (m === 'none' && r.otherBody) parts.push(note('error.unsupported', { what: r.otherBody }))
      if (m === 'json' || m === 'text' || m === 'xml' || m === 'graphql')
        parts.push(area(r.texts[m] ?? '', (v) => (r.texts[m] = v), t('tab.body')))
      if (m === 'graphql')
        parts.push(
          title('body.graphqlVars'),
          area(r.texts.graphqlVars ?? '', (v) => (r.texts.graphqlVars = v), t('body.graphqlVars')),
        )
      if (m === 'formUrlEncoded') parts.push(table('form'))
      if (m === 'multipartForm') parts.push(table('multipart'), note('body.files'))
      if (m !== 'none' && (r.method === 'get' || r.method === 'head')) parts.push(note('body.ignored'))
    } else if (tab === 'vars')
      parts.push(
        title('vars.before'),
        table('varsBefore'),
        title('vars.after'),
        note('vars.afterHint'),
        table('varsAfter', { value: 'res.body.id' }),
      )
    else if (tab === 'asserts')
      parts.push(
        note('assert.hint', { operators: OPERATOR_NAMES.join(', ') }),
        table('asserts', {
          name: 'res.status',
          value: 'eq 200',
          suggestions: ['res.status', 'res.body', 'res.headers', 'res.responseTime'],
        }),
        r.scripts.length ? note('assert.scripts', { names: r.scripts.join(', ') }) : null,
      )
    else parts.push(area(r.docs, (v) => (r.docs = v), t('tab.docs')))
    pane.replaceChildren(...parts.filter((p) => p !== null))
  }
  function renderResult(): void {
    if (steps) showRun(result, steps, running, nameOf, (p) => void open(p))
    else
      showOutcome(result, current?.outcome ?? null, current?.busy ?? false, (names) =>
        env ? void editEnv(names) : newEnv(names),
      )
  }

  addEventListener('keydown', (e) => {
    if (!e.metaKey && !e.ctrlKey) return
    if (e.key === 's') {
      e.preventDefault()
      void save()
    } else if (e.key === 'Enter') {
      e.preventDefault()
      void sendNow()
    }
  })

  const last = localStorage.getItem(store('coll'))
  await select(collections.find((c) => c.id === last)?.id ?? collections[0]?.id ?? null)
}

void start()
