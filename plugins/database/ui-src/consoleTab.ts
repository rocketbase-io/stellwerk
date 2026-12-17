// SQL-Konsole: CodeMirror mit Dialekt und Vervollständigung aus dem Schema, ⌘↩ führt die Anweisung unter dem
// Cursor (oder die Auswahl) aus, ⇧⌘↩ alles. Ergebnisse je Anweisung als eigener Reiter, dazu ein Protokoll.
import {
  autocompletion,
  closeBrackets,
  closeBracketsKeymap,
  completionKeymap,
} from '@codemirror/autocomplete'
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands'
import { bracketMatching, HighlightStyle, indentOnInput, syntaxHighlighting } from '@codemirror/language'
import { MySQL, PostgreSQL, sql, SQLite, type SQLDialect } from '@codemirror/lang-sql'
import { Compartment, EditorState, RangeSetBuilder, StateField } from '@codemirror/state'
import {
  Decoration,
  drawSelection,
  EditorView,
  highlightActiveLine,
  highlightActiveLineGutter,
  highlightSpecialChars,
  keymap,
  lineNumbers,
  placeholder,
  type DecorationSet,
} from '@codemirror/view'
import { tags } from '@lezer/highlight'
import type {
  CompletionSchema,
  ConnectionConfig,
  RunResponse,
  SchemasResponse,
  StatementResult,
} from '../shared/protocol'
import { splitStatements, statementAt } from '../shared/sql'
import { contextMenu, h, icon, splitter } from './dom'
import { Grid } from './grid'
import { duration, t } from './i18n'
import { call } from './rpc'

const DIALECTS: Record<ConnectionConfig['dialect'], SQLDialect> = {
  postgres: PostgreSQL,
  mysql: MySQL,
  sqlite: SQLite,
}

/** Vervollständigung je Verbindung nur einmal laden. */
const completions = new Map<string, Promise<CompletionSchema>>()
export const forgetCompletion = (connId: string): void => void completions.delete(connId)

const highlight = HighlightStyle.define([
  {
    tag: [tags.keyword, tags.operatorKeyword, tags.modifier],
    color: 'var(--accent-soft)',
    fontWeight: '600',
  },
  { tag: [tags.string, tags.special(tags.string)], color: 'var(--green)' },
  { tag: [tags.number, tags.bool, tags.null], color: 'var(--cyan)' },
  { tag: [tags.comment, tags.lineComment, tags.blockComment], color: 'var(--muted)', fontStyle: 'italic' },
  { tag: [tags.typeName, tags.standard(tags.name)], color: 'var(--magenta)' },
  { tag: [tags.special(tags.name), tags.special(tags.variableName)], color: 'var(--amber)' },
  { tag: tags.invalid, color: 'var(--red)' },
])

const theme = EditorView.theme({
  '&': { height: '100%', backgroundColor: 'var(--surface)', color: 'var(--text)' },
  '.cm-scroller': {
    fontFamily: 'var(--font-mono, ui-monospace, monospace)',
    fontSize: '12.5px',
    lineHeight: '1.6',
  },
  '.cm-content': { caretColor: 'var(--accent)' },
  '.cm-gutters': { backgroundColor: 'var(--surface)', color: 'var(--faint)', border: 'none' },
  '.cm-activeLine': { backgroundColor: 'rgb(var(--fg-rgb) / 0.04)' },
  '.cm-activeLineGutter': { backgroundColor: 'transparent', color: 'var(--muted)' },
  '&.cm-focused .cm-cursor': { borderLeftColor: 'var(--accent)' },
  '&.cm-focused .cm-selectionBackground, .cm-selectionBackground, ::selection': {
    backgroundColor: 'rgb(var(--accent-rgb) / 0.3) !important',
  },
  '.cm-matchingBracket': { backgroundColor: 'rgb(var(--accent-rgb) / 0.2)', outline: 'none' },
  '.cm-current-statement': { backgroundColor: 'rgb(var(--accent-rgb) / 0.06)' },
  '.cm-tooltip': { backgroundColor: 'var(--bg-pop)', border: '1px solid var(--line)', color: 'var(--text)' },
  '.cm-tooltip-autocomplete ul li[aria-selected]': { backgroundColor: 'var(--accent)', color: '#fff' },
  '.cm-completionDetail': { color: 'var(--muted)' },
  '.cm-placeholder': { color: 'var(--faint)' },
})

interface Saved {
  text: string
  schema: string | null
}

export class ConsoleTab {
  readonly el: HTMLElement
  readonly id: string
  private readonly view: EditorView
  private readonly lang = new Compartment()
  private readonly results: HTMLElement
  private readonly resultTabs: HTMLElement
  private readonly resultBody: HTMLElement
  private readonly runBtn: HTMLButtonElement
  private readonly stopBtn: HTMLButtonElement
  private readonly schemaSelect: HTMLSelectElement
  private readonly editorBox: HTMLElement
  private running = false
  private log: { at: number; sql: string; text: string; error: boolean }[] = []
  private shown: StatementResult[] = []
  private activeResult = 0
  private editorHeight = 0.45
  private schema: string | null

  constructor(
    private readonly conn: ConnectionConfig,
    id: string | null,
    schema: string | null,
  ) {
    this.id = id ?? crypto.randomUUID()
    const saved = this.load()
    this.schema = schema ?? saved?.schema ?? null
    const dialect = conn.dialect
    const statementMark = StateField.define<DecorationSet>({
      create: () => Decoration.none,
      update: (_deco, tr) => {
        const text = tr.state.doc.toString()
        const sel = tr.state.selection.main
        const b = new RangeSetBuilder<Decoration>()
        if (sel.empty && splitStatements(text, dialect).length > 1) {
          const span = statementAt(text, sel.head, dialect)
          if (span) {
            const from = tr.state.doc.lineAt(span.from).number
            const to = tr.state.doc.lineAt(span.to).number
            for (let n = from; n <= to; n++) {
              const line = tr.state.doc.line(n)
              b.add(line.from, line.from, Decoration.line({ class: 'cm-current-statement' }))
            }
          }
        }
        return b.finish()
      },
      provide: (f) => EditorView.decorations.from(f),
    })
    this.view = new EditorView({
      state: EditorState.create({
        doc: saved?.text ?? '',
        extensions: [
          lineNumbers(),
          highlightActiveLineGutter(),
          highlightSpecialChars(),
          history(),
          drawSelection(),
          indentOnInput(),
          bracketMatching(),
          closeBrackets(),
          autocompletion({ activateOnTyping: true }),
          highlightActiveLine(),
          syntaxHighlighting(highlight),
          placeholder(t('console.placeholder')),
          statementMark,
          keymap.of([
            { key: 'Mod-Enter', run: () => (void this.run(false), true) },
            { key: 'Shift-Mod-Enter', run: () => (void this.run(true), true) },
            ...closeBracketsKeymap,
            ...defaultKeymap,
            ...historyKeymap,
            ...completionKeymap,
            indentWithTab,
          ]),
          this.lang.of(sql({ dialect: DIALECTS[dialect], upperCaseKeywords: true })),
          theme,
          EditorView.updateListener.of((u) => {
            if (u.docChanged) this.save()
          }),
        ],
      }),
    })
    this.runBtn = h(
      'button',
      { class: 'primary', title: `${t('console.run')} (⌘↩)`, onclick: () => void this.run(false) },
      icon('play', 12),
      t('console.run'),
    )
    this.stopBtn = h(
      'button',
      { class: 'icon-btn', title: t('console.cancel'), disabled: true, onclick: () => void this.cancel() },
      icon('stop', 12),
    )
    this.schemaSelect = h('select', {
      class: 'schema-select',
      title: t('console.schema'),
      onchange: () => {
        this.schema = this.schemaSelect.value || null
        this.save()
      },
    })
    this.schemaSelect.append(h('option', { value: '' }, this.schema ?? t('console.defaultSchema')))
    this.editorBox = h('div', { class: 'editor' }, this.view.dom)
    this.resultTabs = h('div', { class: 'result-tabs' })
    this.resultBody = h('div', { class: 'result-body' })
    this.results = h('div', { class: 'results' }, this.resultTabs, this.resultBody)
    let startH = 0
    const split = splitter(
      'horizontal',
      () => (startH = this.editorBox.getBoundingClientRect().height),
      (_dx, dy) => {
        const total = this.el.getBoundingClientRect().height - 40
        this.editorHeight = Math.min(0.85, Math.max(0.12, (startH + dy) / total))
        this.layout()
      },
    )
    this.el = h(
      'section',
      { class: 'pane console-pane' },
      h(
        'div',
        { class: 'toolbar' },
        this.runBtn,
        h(
          'button',
          { class: 'icon-btn', title: `${t('console.runAll')} (⇧⌘↩)`, onclick: () => void this.run(true) },
          icon('playAll', 13),
        ),
        this.stopBtn,
        h('span', { class: 'sep' }),
        conn.dialect === 'sqlite' ? null : this.schemaSelect,
        h(
          'button',
          {
            class: 'icon-btn',
            title: t('console.history'),
            onclick: (e) => void this.showHistory(e as MouseEvent),
          },
          icon('history', 13),
        ),
        h('span', { class: 'spacer' }),
        h('span', { class: 'muted hint' }, t('console.hint')),
      ),
      this.editorBox,
      split,
      this.results,
    )
    this.layout()
    this.renderResults()
    void this.loadSchemas()
    void this.loadCompletion()
  }

  get title(): string {
    return this.conn.name
  }

  focus(): void {
    this.view.focus()
  }

  private key(): string {
    return `console:${this.conn.id}:${this.id}`
  }

  private load(): Saved | null {
    try {
      return JSON.parse(localStorage.getItem(this.key()) ?? 'null') as Saved | null
    } catch {
      return null
    }
  }

  private save(): void {
    try {
      localStorage.setItem(
        this.key(),
        JSON.stringify({ text: this.view.state.doc.toString(), schema: this.schema }),
      )
    } catch {
      // voll – nicht schlimm
    }
  }

  /** Beim Schließen des Reiters: gespeicherten Text verwerfen. */
  dispose(): void {
    localStorage.removeItem(this.key())
    this.view.destroy()
  }

  private layout(): void {
    this.editorBox.style.flex = `0 0 ${Math.round(this.editorHeight * 100)}%`
  }

  private async loadSchemas(): Promise<void> {
    if (this.conn.dialect === 'sqlite') return
    try {
      const r = await call<SchemasResponse>({ type: 'schemas', connId: this.conn.id })
      this.schemaSelect.replaceChildren(
        h(
          'option',
          { value: '' },
          r.current ? `${r.current} (${t('console.default')})` : t('console.defaultSchema'),
        ),
        ...r.schemas.filter((s) => s !== r.current).map((s) => h('option', { value: s }, s)),
      )
      if (this.schema && r.schemas.includes(this.schema) && this.schema !== r.current)
        this.schemaSelect.value = this.schema
      else this.schema = null
    } catch {
      // Verbindung schlägt fehl – zeigt der Lauf
    }
  }

  private async loadCompletion(): Promise<void> {
    let p = completions.get(this.conn.id)
    if (!p) {
      p = call<CompletionSchema>({ type: 'completion', connId: this.conn.id })
      completions.set(this.conn.id, p)
      p.catch(() => completions.delete(this.conn.id))
    }
    try {
      const all = await p
      const current = this.schema ?? Object.keys(all)[0]
      // Tabellen des aktuellen Schemas ohne Präfix, die übrigen als `schema.tabelle`.
      const schema: Record<string, string[]> = {}
      for (const [s, tables] of Object.entries(all))
        for (const [table, cols] of Object.entries(tables))
          schema[s === current ? table : `${s}.${table}`] = cols
      this.view.dispatch({
        effects: this.lang.reconfigure(
          sql({
            dialect: DIALECTS[this.conn.dialect],
            upperCaseKeywords: true,
            schema,
            defaultSchema: current,
          }),
        ),
      })
    } catch {
      // ohne Vervollständigung weiter
    }
  }

  /** Auswahl, sonst die Anweisung unter dem Cursor; `all` = der ganze Text. */
  private statements(all: boolean): string[] {
    const state = this.view.state
    const text = state.doc.toString()
    const sel = state.selection.main
    if (!all && !sel.empty)
      return splitStatements(state.sliceDoc(sel.from, sel.to), this.conn.dialect).map((s) => s.text)
    if (all) return splitStatements(text, this.conn.dialect).map((s) => s.text)
    const span = statementAt(text, sel.head, this.conn.dialect)
    return span ? [span.text] : []
  }

  async run(all: boolean): Promise<void> {
    if (this.running) return
    const statements = this.statements(all)
    if (!statements.length) return
    this.setRunning(true)
    try {
      const r = await call<RunResponse>({
        type: 'run',
        connId: this.conn.id,
        statements,
        schema: this.schema,
      })
      for (const x of r.results)
        this.log.unshift({
          at: Date.now(),
          sql: x.sql,
          error: !!x.error,
          text: x.error ?? this.summary(x),
        })
      if (r.results.length) {
        this.shown = r.results.filter((x) => x.result?.columns.length)
        const failed = r.results.find((x) => x.error)
        this.activeResult = failed || !this.shown.length ? -1 : 0
        this.renderResults()
      }
    } catch (e) {
      this.log.unshift({
        at: Date.now(),
        sql: statements.join(';\n'),
        error: true,
        text: (e as Error).message,
      })
      this.activeResult = -1
      this.renderResults()
    } finally {
      this.setRunning(false)
    }
  }

  private summary(x: StatementResult): string {
    const r = x.result!
    const ms = duration(r.durationMs)
    if (r.columns.length)
      return r.more
        ? r.rowCount !== null
          ? t('console.rowsOf', { n: r.rows.length, total: r.rowCount, ms })
          : t('console.rowsMore', { n: r.rows.length, ms })
        : t('console.rows', { n: r.rows.length, ms })
    return r.rowCount !== null
      ? t('console.affected', { command: r.command, n: r.rowCount, ms })
      : `${r.command} · ${ms}`
  }

  private setRunning(on: boolean): void {
    this.running = on
    this.runBtn.disabled = on
    this.stopBtn.disabled = !on
    this.el.classList.toggle('running', on)
  }

  private async cancel(): Promise<void> {
    await call({ type: 'cancel', connId: this.conn.id }).catch(() => undefined)
  }

  private renderResults(): void {
    const tabs = this.shown.map((x, i) =>
      h(
        'button',
        {
          class: `rtab${i === this.activeResult ? ' on' : ''}`,
          title: x.sql,
          onclick: () => {
            this.activeResult = i
            this.renderResults()
          },
        },
        icon('data', 12),
        this.shown.length > 1 ? t('console.result', { n: i + 1 }) : t('console.resultOne'),
      ),
    )
    const logTab = h(
      'button',
      {
        class: `rtab${this.activeResult === -1 ? ' on' : ''}${this.log[0]?.error ? ' error' : ''}`,
        onclick: () => {
          this.activeResult = -1
          this.renderResults()
        },
      },
      icon('console', 12),
      t('console.output'),
    )
    this.resultTabs.replaceChildren(...tabs, logTab)
    if (this.activeResult >= 0 && this.shown[this.activeResult]) {
      const r = this.shown[this.activeResult].result!
      const grid = new Grid({ target: () => null })
      grid.set(r.columns, r.rows)
      this.resultBody.replaceChildren(
        grid.el,
        h('div', { class: 'result-status muted' }, this.summary(this.shown[this.activeResult])),
      )
      return
    }
    if (!this.log.length) {
      this.resultBody.replaceChildren(h('div', { class: 'empty-results muted' }, t('console.noResults')))
      return
    }
    const time = (at: number): string => new Date(at).toLocaleTimeString()
    this.resultBody.replaceChildren(
      h(
        'div',
        { class: 'log' },
        this.log
          .slice(0, 200)
          .map((l) =>
            h(
              'div',
              { class: `entry${l.error ? ' error' : ''}` },
              h('span', { class: 'time' }, time(l.at)),
              h(
                'div',
                {},
                h('code', {}, l.sql.length > 300 ? `${l.sql.slice(0, 300)}…` : l.sql),
                h('div', { class: 'msg' }, l.text),
              ),
            ),
          ),
      ),
    )
  }

  private async showHistory(e: MouseEvent): Promise<void> {
    const list = await call<string[]>({ type: 'history', connId: this.conn.id }).catch(() => [])
    const r = (e.currentTarget as HTMLElement | null)?.getBoundingClientRect()
    if (!list.length) {
      contextMenu(r?.left ?? e.clientX, (r?.bottom ?? e.clientY) + 4, [
        { label: t('console.noHistory'), run: () => {} },
      ])
      return
    }
    contextMenu(
      r?.left ?? e.clientX,
      (r?.bottom ?? e.clientY) + 4,
      list.map((sql) => ({
        label: sql.replace(/\s+/g, ' ').slice(0, 90),
        run: () => this.insert(sql),
      })),
    )
  }

  /** Text am Ende einfügen und markieren (wie „aus dem Verlauf einfügen“ in DataGrip). */
  insert(text: string): void {
    const doc = this.view.state.doc
    const prefix =
      doc.length && !doc.toString().endsWith('\n\n') ? (doc.toString().endsWith('\n') ? '\n' : '\n\n') : ''
    const from = doc.length + prefix.length
    const body = /;\s*$/.test(text) ? text : `${text};`
    this.view.dispatch({
      changes: { from: doc.length, insert: prefix + body },
      selection: { anchor: from, head: from + body.length },
      scrollIntoView: true,
    })
    this.view.focus()
  }
}
