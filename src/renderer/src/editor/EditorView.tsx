import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { TabGroup, TabState } from '@shared/types'
import { monaco } from './monaco'
import { CodeEditor } from './CodeEditor'
import { EditorTabs } from './EditorTabs'
import { FileTree } from './FileTree'
import { QuickOpen } from './QuickOpen'
import { SearchPanel, type SearchPanelHandle } from './SearchPanel'
import { ScriptsPanel } from './ScriptsPanel'
import { BottomPanel, PROBLEMS_TAB } from './BottomPanel'
import { CommandPalette, monacoActions, type PaletteItem } from './CommandPalette'
import { EditorStatus, languageName } from './EditorStatus'
import { ProblemsList, countProblems, useProblems } from './Problems'
import { SettingsDialog } from './SettingsDialog'
import { sessionEdits } from './sessions'
import { registerEditor, type EditorCommand } from './commands'
import { baseName } from './tree'
import { getSettings, updateSettings } from './settings'
import { focusTerm, pasteText } from '../terminal/registry'
import { IS_MAC, isShell } from '../format'
import {
  closeFile,
  cycleActive,
  dismissSaveError,
  ensureGroup,
  formatWithPrettier,
  getModel,
  goBack,
  goForward,
  isDirty,
  keepMine,
  notify,
  revealInTree,
  save,
  saveAll,
  setFollow,
  setPanel,
  takeDiskVersion,
  toggleDiff,
  useGroupEditor,
  type NavLoc,
  type SidePanel,
} from './state'
import './editor.css'

const SIDE_KEY = 'stellwerk.editor.sideWidth'
const BOTTOM_KEY = 'stellwerk.editor.bottomHeight'
const BOTTOM_OPEN_KEY = 'stellwerk.editor.bottomOpen'

interface Props {
  group: TabGroup
  tabs: TabState[]
  activeTabId: string | null
  visible: boolean
  home: string
}

/** Rückfrage mit beliebigen Knöpfen (Promise = gewählte id, null = abgebrochen). */
interface Ask {
  title: string
  sub: string
  actions: { id: string; label: string; primary?: boolean; danger?: boolean }[]
  resolve(id: string | null): void
}

type Palette = 'commands' | 'language' | 'indent' | null

const k = (key: string): string => (IS_MAC ? `⌘${key}` : `Strg+Umschalt+${key}`)

export function EditorView({ group, tabs, activeTabId, visible, home }: Props): React.JSX.Element | null {
  useEffect(() => ensureGroup(group.id, group.cwd), [group.id, group.cwd])
  const g = useGroupEditor(group.id)
  const [quickOpen, setQuickOpen] = useState(false)
  const [palette, setPalette] = useState<Palette>(null)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [ask, setAsk] = useState<Ask | null>(null)
  const [sideWidth, setSideWidth] = useState(() => Number(localStorage.getItem(SIDE_KEY)) || 250)
  const [bottomH, setBottomH] = useState(() => Number(localStorage.getItem(BOTTOM_KEY)) || 240)
  const [bottomOpen, setBottomOpen] = useState(() => localStorage.getItem(BOTTOM_OPEN_KEY) === '1')
  const [bottomTab, setBottomTab] = useState<string | null>(null)
  const searchRef = useRef<SearchPanelHandle>(null)
  const editorRef = useRef<monaco.editor.ICodeEditor | null>(null)
  const [editor, setEditor] = useState<monaco.editor.ICodeEditor | null>(null)
  const onEditor = useCallback((ed: monaco.editor.ICodeEditor | null) => {
    editorRef.current = ed
    setEditor(ed)
  }, [])

  const groupTabs = useMemo(() => tabs.filter((t) => t.groupId === group.id), [tabs, group.id])
  const conflicts = useMemo(() => {
    const map = new Map<string, string[]>()
    for (const t of groupTabs)
      for (const c of t.conflicts)
        if (c.file.startsWith(`${group.cwd}/`)) {
          const rel = c.file.slice(group.cwd.length + 1)
          map.set(rel, [...new Set([...(map.get(rel) ?? []), ...c.peers])])
        }
    return map
  }, [groupTabs, group.cwd])
  const sessions = useMemo(() => sessionEdits(groupTabs, group.cwd, home), [groupTabs, group.cwd, home])
  const problems = useProblems(group.cwd, g?.modelsVersion ?? 0)
  const problemCount = countProblems(problems)

  const showBottom = useCallback((open: boolean) => {
    setBottomOpen(open)
    localStorage.setItem(BOTTOM_OPEN_KEY, open ? '1' : '0')
  }, [])

  const askUser = useCallback(
    (a: Omit<Ask, 'resolve'>) =>
      new Promise<string | null>((resolve) =>
        setAsk({
          ...a,
          resolve: (id) => {
            setAsk(null)
            resolve(id)
          },
        }),
      ),
    [],
  )

  /** Dateien schließen; bei ungespeicherten nacheinander fragen. */
  const requestClose = useCallback(
    async (paths: string[]) => {
      for (const path of paths) {
        const e = getModel(group.id, path)
        if (!e || !isDirty(e)) {
          closeFile(group.id, path)
          continue
        }
        const r = await askUser({
          title: `„${baseName(path)}“ hat ungespeicherte Änderungen`,
          sub: 'Speichern, bevor die Datei geschlossen wird?',
          actions: [
            { id: 'discard', label: 'Verwerfen', danger: true },
            { id: 'cancel', label: 'Abbrechen' },
            { id: 'save', label: 'Speichern', primary: true },
          ],
        })
        if (r === 'discard') closeFile(group.id, path)
        else if (r === 'save') {
          if ((await save(group.id, path)) === 'ok') closeFile(group.id, path)
          else return
        } else return
      }
    },
    [group.id, askUser],
  )

  /** Vor Papierkorb/Umbenennen von außen: Ungespeichertes unter `prefix`? */
  const confirmDiscard = useCallback(
    async (prefix: string) => {
      const cur = g
      const affected = cur?.dirty.filter((p) => p === prefix || p.startsWith(`${prefix}/`)) ?? []
      const r = await askUser({
        title: `„${baseName(prefix)}“ in den Papierkorb legen?`,
        sub: affected.length
          ? `${affected.length === 1 ? 'Eine offene Datei hat' : `${affected.length} offene Dateien haben`} ungespeicherte Änderungen – sie gehen verloren.`
          : 'Lässt sich im Papierkorb wiederherstellen.',
        actions: [
          { id: 'cancel', label: 'Abbrechen' },
          { id: 'ok', label: 'In den Papierkorb', primary: !affected.length, danger: affected.length > 0 },
        ],
      })
      return r === 'ok'
    },
    [g, askUser],
  )

  const openPanel = useCallback(
    (panel: SidePanel) => {
      setPanel(group.id, panel)
      if (panel === 'search') {
        const sel = editorRef.current?.getSelection()
        const model = editorRef.current?.getModel()
        const text =
          sel && model && !sel.isEmpty() && sel.startLineNumber === sel.endLineNumber
            ? model.getValueInRange(sel)
            : ''
        requestAnimationFrame(() => searchRef.current?.focus(text))
      }
    },
    [group.id],
  )

  const openTerminalIn = useCallback(
    async (dir: string) => {
      const id = await window.stellwerk.createTab({
        groupId: group.id,
        cwd: dir ? `${group.cwd}/${dir}` : group.cwd,
        activate: false,
      })
      setBottomTab(id)
      showBottom(true)
      requestAnimationFrame(() => focusTerm(id))
    },
    [group.id, group.cwd, showBottom],
  )

  /** Auswahl (oder Datei) als @-Verweis in den Prompt einer Claude-Session der Gruppe einfügen. */
  const sendToClaude = useCallback(async () => {
    const path = g?.active
    if (!path) return
    const claudeTabs = groupTabs.filter((t) => t.claude)
    if (!claudeTabs.length) {
      notify(
        group.id,
        'Keine Claude-Session in dieser Gruppe – starte claude in einem Terminal der Gruppe.',
        true,
      )
      return
    }
    let target = claudeTabs[0]
    if (claudeTabs.length > 1) {
      const id = await window.stellwerk.popupMenu(
        claudeTabs.map((t) => ({
          id: t.id,
          label: `${t.customName ?? t.claude?.name ?? t.claude?.title ?? baseName(t.cwd)}${t.claude?.status === 'busy' ? ' (arbeitet)' : ''}`,
        })),
      )
      const hit = claudeTabs.find((t) => t.id === id)
      if (!hit) return
      target = hit
    }
    const abs = `${group.cwd}/${path}`
    const rel = abs.startsWith(`${target.cwd}/`) ? abs.slice(target.cwd.length + 1) : abs
    const sel = editorRef.current?.getSelection()
    let ref = `@${rel}`
    if (sel && !sel.isEmpty()) {
      const end =
        sel.endColumn === 1 && sel.endLineNumber > sel.startLineNumber
          ? sel.endLineNumber - 1
          : sel.endLineNumber
      ref += sel.startLineNumber === end ? `#L${end}` : `#L${sel.startLineNumber}-${end}`
    }
    pasteText(target.id, `${ref} `)
    setBottomTab(target.id)
    showBottom(true)
    requestAnimationFrame(() => focusTerm(target.id))
  }, [g?.active, groupTabs, group.id, group.cwd, showBottom])

  const format = useCallback(async () => {
    const path = g?.active
    if (!path) return
    const r = await formatWithPrettier(group.id, path)
    if (r === 'none') {
      const ed = editorRef.current
      ed?.focus()
      await ed?.getAction('editor.action.formatDocument')?.run()
    }
  }, [g?.active, group.id])

  const here = (): NavLoc | null => {
    const pos = editorRef.current?.getPosition()
    return g?.active && pos ? { path: g.active, line: pos.lineNumber, col: pos.column } : null
  }

  const runEditorAction = (id: string): void => {
    const ed = editorRef.current
    if (!ed) return
    ed.focus()
    ed.trigger('stellwerk', id, null)
  }

  // Befehle aus Menü/Kopfzeile.
  const commandRef = useRef<(cmd: EditorCommand) => void>(() => undefined)
  const runCommand = (cmd: EditorCommand): void => {
    const active = g?.active ?? null
    switch (cmd) {
      case 'save':
        if (active) void save(group.id, active)
        return
      case 'save-all':
        void saveAll(group.id)
        return
      case 'close':
        if (active) void requestClose([active])
        return
      case 'quick-open':
        setQuickOpen(true)
        return
      case 'search':
        openPanel('search')
        return
      case 'toggle-panel':
        showBottom(!bottomOpen)
        return
      case 'focus':
        editorRef.current?.focus()
        return
      case 'select-all': {
        const ed = editorRef.current
        const model = ed?.getModel()
        if (ed && model) ed.setSelection(model.getFullModelRange())
        return
      }
      case 'next-tab':
        if (g) cycleActive(group.id, 1)
        return
      case 'prev-tab':
        if (g) cycleActive(group.id, -1)
        return
      case 'command-palette':
        setPalette('commands')
        return
      case 'goto-symbol':
        runEditorAction('editor.action.quickOutline')
        return
      case 'goto-line':
        runEditorAction('editor.action.gotoLine')
        return
      case 'go-back':
        goBack(group.id, here())
        return
      case 'go-forward':
        goForward(group.id, here())
        return
      case 'format':
        void format()
        return
      case 'send-to-claude':
        void sendToClaude()
        return
      case 'settings':
        setSettingsOpen(true)
        return
      case 'undo':
        runEditorAction('undo')
        return
      case 'redo':
        runEditorAction('redo')
        return
    }
  }
  useEffect(() => {
    commandRef.current = runCommand
  })
  useEffect(() => {
    if (!visible) return
    return registerEditor(group.id, (cmd) => commandRef.current(cmd))
  }, [visible, group.id])

  // Automatisch speichern beim Verlassen des Editors (Einstellung).
  useEffect(() => {
    if (!editor) return
    const saveDirty = (): void => {
      if (getSettings().autoSave !== 'focus') return
      const cur = g
      for (const p of cur?.dirty ?? []) void save(group.id, p, { auto: true })
    }
    const sub = editor.onDidBlurEditorText(saveDirty)
    window.addEventListener('blur', saveDirty)
    return () => {
      sub.dispose()
      window.removeEventListener('blur', saveDirty)
    }
  }, [editor, g, group.id])

  const paletteItems = useMemo((): PaletteItem[] => {
    if (palette === 'language') {
      const model = editor?.getModel()
      return monaco.languages
        .getLanguages()
        .map((l) => ({
          id: l.id,
          label: l.aliases?.[0] ?? l.id,
          hint: l.extensions?.slice(0, 3).join(' '),
          run: () => {
            if (model) monaco.editor.setModelLanguage(model, l.id)
          },
        }))
        .sort((a, b) => a.label.localeCompare(b.label))
    }
    if (palette === 'indent') {
      const model = editor?.getModel()
      const set = (insertSpaces: boolean, size: number) => () =>
        model?.updateOptions({ insertSpaces, tabSize: size, indentSize: size })
      return [
        { id: 's2', label: 'Mit 2 Leerzeichen einrücken', run: set(true, 2) },
        { id: 's4', label: 'Mit 4 Leerzeichen einrücken', run: set(true, 4) },
        { id: 't', label: 'Mit Tabs einrücken', run: set(false, model?.getOptions().tabSize ?? 4) },
        {
          id: 'detect',
          label: 'Einrückung aus dem Inhalt erkennen',
          run: () => model?.detectIndentation(getSettings().insertSpaces, getSettings().tabSize),
        },
        {
          id: 'to-spaces',
          label: 'Einrückung in Leerzeichen umwandeln',
          run: () => runEditorAction('editor.action.indentationToSpaces'),
        },
        {
          id: 'to-tabs',
          label: 'Einrückung in Tabs umwandeln',
          run: () => runEditorAction('editor.action.indentationToTabs'),
        },
      ]
    }
    if (palette !== 'commands') return []
    const s = getSettings()
    const active = g?.active
    const own: PaletteItem[] = [
      { id: 'open', label: 'Datei öffnen …', keys: k('P'), run: () => setQuickOpen(true) },
      {
        id: 'search',
        label: 'Im Projekt suchen',
        keys: IS_MAC ? '⇧⌘F' : 'Strg+Umschalt+F',
        run: () => openPanel('search'),
      },
      { id: 'save', label: 'Speichern', keys: k('S'), run: () => commandRef.current('save') },
      {
        id: 'save-all',
        label: 'Alle speichern',
        keys: IS_MAC ? '⌥⌘S' : 'Strg+Alt+S',
        run: () => void saveAll(group.id),
      },
      { id: 'format', label: 'Dokument formatieren', keys: '⇧⌥F', run: () => void format() },
      {
        id: 'claude',
        label: 'Auswahl an Claude senden',
        keys: IS_MAC ? '⌥⌘K' : 'Strg+Alt+K',
        run: () => void sendToClaude(),
      },
      {
        id: 'symbol',
        label: 'Gehe zu Symbol in der Datei',
        keys: IS_MAC ? '⇧⌘O' : 'Strg+Umschalt+O',
        run: () => runEditorAction('editor.action.quickOutline'),
      },
      {
        id: 'line',
        label: 'Gehe zu Zeile',
        keys: '⌃G',
        run: () => runEditorAction('editor.action.gotoLine'),
      },
      { id: 'back', label: 'Zurück', keys: IS_MAC ? '⌃-' : 'Alt+←', run: () => goBack(group.id, here()) },
      {
        id: 'fwd',
        label: 'Vorwärts',
        keys: IS_MAC ? '⌃⇧-' : 'Alt+→',
        run: () => goForward(group.id, here()),
      },
      { id: 'panel', label: 'Terminal-Panel ein/aus', keys: k('J'), run: () => showBottom(!bottomOpen) },
      {
        id: 'problems',
        label: 'Probleme anzeigen',
        run: () => {
          setBottomTab(PROBLEMS_TAB)
          showBottom(true)
        },
      },
      { id: 'new-term', label: 'Neues Terminal im Projekt', run: () => void openTerminalIn('') },
      ...(active
        ? [
            {
              id: 'diff',
              label: 'Änderungen seit dem letzten Commit anzeigen',
              run: () => toggleDiff(group.id, active, 'head'),
            },
            { id: 'reveal', label: 'Im Dateibaum zeigen', run: () => revealInTree(group.id, active) },
            {
              id: 'copy-path',
              label: 'Relativen Pfad kopieren',
              run: () => void navigator.clipboard.writeText(active),
            },
          ]
        : []),
      {
        id: 'follow',
        label: g?.follow ? 'Folgen ausschalten' : 'Folgen einschalten (Änderungen von Claude mitverfolgen)',
        run: () => setFollow(group.id, !g?.follow),
      },
      { id: 'lang', label: 'Sprache der Datei wählen …', run: () => setPalette('language') },
      { id: 'indent', label: 'Einrückung ändern …', run: () => setPalette('indent') },
      {
        id: 'wrap',
        label: s.wordWrap ? 'Zeilenumbruch aus' : 'Zeilenumbruch ein',
        keys: '⌥Z',
        run: () => updateSettings({ wordWrap: !s.wordWrap }),
      },
      {
        id: 'minimap',
        label: s.minimap ? 'Minimap ausblenden' : 'Minimap einblenden',
        run: () => updateSettings({ minimap: !s.minimap }),
      },
      {
        id: 'settings',
        label: 'Editor-Einstellungen …',
        keys: IS_MAC ? '⌘,' : 'Strg+,',
        run: () => setSettingsOpen(true),
      },
    ]
    return [...own, ...monacoActions(editor, new Set(['editor.action.quickCommand']))]
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [palette, editor, g?.active, g?.follow, group.id, bottomOpen])

  if (!g) return null
  const active = g.open.find((f) => f.path === g.active) ?? null
  const unreadable = active ? g.unreadable[active.path] : undefined
  const diskChanged = !!active && g.diskChanged.includes(active.path)
  const deleted = !!active && g.deleted.includes(active.path)
  const readOnly = !!active && g.readOnly.includes(active.path)
  const saveError = active ? g.saveError[active.path] : undefined
  const peers = active ? conflicts.get(active.path) : undefined
  const session = active ? sessions.get(active.path) : undefined
  const entry = active ? getModel(group.id, active.path) : undefined

  const startSideResize = (e: React.MouseEvent): void => {
    e.preventDefault()
    const startX = e.clientX
    const startW = sideWidth
    let w = startW
    const move = (ev: MouseEvent): void => {
      w = Math.min(560, Math.max(160, startW + ev.clientX - startX))
      setSideWidth(w)
    }
    const up = (): void => {
      window.removeEventListener('mousemove', move)
      window.removeEventListener('mouseup', up)
      document.body.classList.remove('resizing')
      localStorage.setItem(SIDE_KEY, String(w))
    }
    document.body.classList.add('resizing')
    window.addEventListener('mousemove', move)
    window.addEventListener('mouseup', up)
  }

  const runningScripts = groupTabs.filter(
    (t) => t.customName && /^(pnpm|npm|yarn|bun) /.test(t.customName) && !isShell(t.process),
  ).length

  return (
    <div className={`editor-view ${visible ? 'visible' : ''}`}>
      <nav className="activity-bar">
        <ActivityButton
          icon="files"
          active={g.panel === 'files'}
          title="Dateien"
          onClick={() => openPanel('files')}
        />
        <ActivityButton
          icon="search"
          active={g.panel === 'search'}
          title={`Im Projekt suchen und ersetzen (${IS_MAC ? '⇧⌘F' : 'Strg+Umschalt+F'})`}
          onClick={() => openPanel('search')}
        />
        <ActivityButton
          icon="scripts"
          active={g.panel === 'scripts'}
          title="Scripts (package.json)"
          badge={runningScripts || undefined}
          onClick={() => openPanel('scripts')}
        />
        <span className="activity-spacer" />
        <ActivityButton
          icon="palette"
          active={false}
          title={`Befehlspalette (${IS_MAC ? '⇧⌘P' : 'Strg+Umschalt+P'})`}
          onClick={() => setPalette('commands')}
        />
        <ActivityButton
          icon="settings"
          active={false}
          title={`Editor-Einstellungen (${IS_MAC ? '⌘,' : 'Strg+,'})`}
          onClick={() => setSettingsOpen(true)}
        />
        <ActivityButton
          icon="terminal"
          active={bottomOpen}
          title={`Terminal-Panel (${k('J')})`}
          onClick={() => showBottom(!bottomOpen)}
        />
      </nav>

      <aside className="editor-side" style={{ width: sideWidth }}>
        {g.panel === 'files' && (
          <FileTree
            g={g}
            name={group.name}
            conflicts={conflicts}
            sessions={sessions}
            confirmDiscard={confirmDiscard}
            openTerminal={(dir) => void openTerminalIn(dir)}
          />
        )}
        <div style={{ display: g.panel === 'search' ? 'contents' : 'none' }}>
          <SearchPanel ref={searchRef} g={g} />
        </div>
        {g.panel === 'scripts' && (
          <ScriptsPanel
            g={g}
            tabs={groupTabs}
            onShow={(id) => {
              setBottomTab(id)
              showBottom(true)
            }}
          />
        )}
        <div className="col-resizer" onMouseDown={startSideResize} />
      </aside>

      <section className="editor-main">
        {g.open.length > 0 && (
          <EditorTabs g={g} onClose={(p) => void requestClose(p)} conflicts={conflicts} sessions={sessions} />
        )}
        {active && (diskChanged || deleted) && (
          <div className="editor-banner warn">
            <span className="banner-icon">↻</span>
            {deleted ? (
              <span className="banner-text">
                Die Datei wurde auf der Platte gelöscht – Speichern legt sie neu an.
              </span>
            ) : (
              <span className="banner-text">
                {session?.recent
                  ? `Claude „${session.name}“ hat die Datei geändert`
                  : 'Auf der Platte geändert'}{' '}
                – deine Änderungen sind noch nicht gespeichert.
              </span>
            )}
            <span className="side-spacer" />
            {!deleted && (
              <button
                className={`pill-btn ${active.diff === 'disk' ? 'on' : ''}`}
                onClick={() => toggleDiff(group.id, active.path, 'disk')}
              >
                Vergleichen
              </button>
            )}
            {!deleted && (
              <button className="pill-btn" onClick={() => takeDiskVersion(group.id, active.path)}>
                Platte übernehmen
              </button>
            )}
            <button className="pill-btn primary" onClick={() => keepMine(group.id, active.path)}>
              Meine behalten
            </button>
          </div>
        )}
        {active && saveError && (
          <div className="editor-banner error">
            <span className="banner-icon">!</span>
            <span className="banner-text">Speichern fehlgeschlagen: {saveError}</span>
            <span className="side-spacer" />
            <button className="pill-btn" onClick={() => void save(group.id, active.path)}>
              Erneut versuchen
            </button>
            <button className="pill-btn" onClick={() => dismissSaveError(group.id, active.path)}>
              Ausblenden
            </button>
          </div>
        )}
        {active && readOnly && (
          <div className="editor-banner">
            <span className="banner-icon">ⓘ</span>
            <span className="banner-text">
              Keine UTF-8-Datei – als Latin-1 angezeigt und nur lesend geöffnet, damit nichts kaputtgeht.
            </span>
          </div>
        )}
        {active && peers && !diskChanged && (
          <div className="editor-banner warn">
            <span className="banner-icon">⚠</span>
            <span className="banner-text">
              Auch geändert von {peers.map((p) => `„${p}“`).join(', ')} – mehrere Claude-Sessions arbeiten an
              dieser Datei.
            </span>
            <span className="side-spacer" />
            {g.marks[active.path] && (
              <button
                className={`pill-btn ${active.diff === 'head' ? 'on' : ''}`}
                onClick={() => toggleDiff(group.id, active.path, 'head')}
              >
                Änderungen ansehen
              </button>
            )}
          </div>
        )}
        <div className="editor-body">
          {active && !unreadable && (
            <CodeEditor
              g={g}
              path={active.path}
              diff={active.diff}
              visible={visible}
              readOnly={readOnly}
              onEditor={onEditor}
              onSendToClaude={() => void sendToClaude()}
            />
          )}
          {active && unreadable && (
            <div className="editor-empty">
              <div className="empty-title">{baseName(active.path)}</div>
              <div className="empty-sub">
                {unreadable === 'binary'
                  ? 'Binärdatei – kann hier nicht angezeigt werden.'
                  : 'Datei ist zu groß für den Editor (über 5 MB).'}
              </div>
              <button className="pill-btn" onClick={() => window.stellwerk.revealFile(group.id, active.path)}>
                {IS_MAC ? 'Im Finder zeigen' : 'Im Ordner zeigen'}
              </button>
            </div>
          )}
          {!active && (
            <div className="editor-empty">
              <div className="empty-mark">{'{ }'}</div>
              <div className="empty-title">{group.name}</div>
              <div className="empty-keys">
                <button onClick={() => setQuickOpen(true)}>
                  <kbd>{k('P')}</kbd> Datei öffnen
                </button>
                <button onClick={() => setPalette('commands')}>
                  <kbd>{IS_MAC ? '⇧⌘P' : 'Strg+Umschalt+P'}</kbd> Befehlspalette
                </button>
                <button onClick={() => openPanel('search')}>
                  <kbd>{IS_MAC ? '⇧⌘F' : 'Strg+Umschalt+F'}</kbd> Im Projekt suchen
                </button>
                <button onClick={() => showBottom(!bottomOpen)}>
                  <kbd>{k('J')}</kbd> Terminal-Panel
                </button>
                <span>
                  <kbd>{k('E')}</kbd> Zurück zum Terminal
                </span>
              </div>
            </div>
          )}
          {g.notice && (
            <div className={`editor-notice ${g.notice.error ? 'error' : ''}`}>{g.notice.text}</div>
          )}
        </div>
        {active && !unreadable && (
          <EditorStatus
            editor={editor}
            readOnly={readOnly}
            bom={entry?.bom ?? false}
            problems={problemCount}
            onProblems={() => {
              setBottomTab(PROBLEMS_TAB)
              showBottom(!(bottomOpen && bottomTab === PROBLEMS_TAB))
            }}
            onLanguage={() => setPalette('language')}
            onIndent={() => setPalette('indent')}
            follow={g.follow}
            onFollow={() => setFollow(group.id, !g.follow)}
          />
        )}
        {bottomOpen && (
          <BottomPanel
            problems={<ProblemsList g={g} problems={problems} />}
            problemCount={problemCount.errors + problemCount.warnings}
            tabs={groupTabs}
            selected={bottomTab ?? activeTabId}
            onSelect={setBottomTab}
            onClose={() => {
              showBottom(false)
              editorRef.current?.focus()
            }}
            height={bottomH}
            onResize={(h) => {
              setBottomH(h)
              localStorage.setItem(BOTTOM_KEY, String(Math.round(h)))
            }}
            visible={visible}
            home={home}
          />
        )}
      </section>

      {quickOpen && visible && <QuickOpen g={g} onClose={() => setQuickOpen(false)} />}
      {palette && visible && (
        <CommandPalette
          title={
            palette === 'language'
              ? `Sprache · jetzt ${languageName(editor?.getModel()?.getLanguageId() ?? '')}`
              : palette === 'indent'
                ? 'Einrückung'
                : undefined
          }
          placeholder={palette === 'commands' ? 'Befehl suchen …' : 'Auswählen …'}
          items={paletteItems}
          editor={palette === 'commands' ? editor : null}
          onClose={() => {
            setPalette(null)
            requestAnimationFrame(() => editorRef.current?.focus())
          }}
        />
      )}
      {settingsOpen && visible && <SettingsDialog onClose={() => setSettingsOpen(false)} />}
      {ask && (
        <div
          className="overlay"
          onMouseDown={() => ask.resolve(null)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') ask.resolve(null)
          }}
        >
          <div className="confirm" onMouseDown={(e) => e.stopPropagation()}>
            <div className="confirm-title">{ask.title}</div>
            <div className="confirm-sub">{ask.sub}</div>
            <div className="confirm-actions">
              {ask.actions.map((a, i) => (
                <span key={a.id} style={{ display: 'contents' }}>
                  {i === 1 && ask.actions.length > 2 && <span className="side-spacer" />}
                  {i === 0 && ask.actions.length <= 2 && <span className="side-spacer" />}
                  <button
                    className={`pill-btn ${a.primary ? 'primary' : ''} ${a.danger ? 'danger' : ''}`}
                    autoFocus={a.primary}
                    onClick={() => ask.resolve(a.id)}
                  >
                    {a.label}
                  </button>
                </span>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

const ICONS: Record<string, React.JSX.Element> = {
  files: (
    <svg viewBox="0 0 24 24">
      <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" />
      <path d="M14 3v5h5" />
    </svg>
  ),
  search: (
    <svg viewBox="0 0 24 24">
      <circle cx="11" cy="11" r="6" />
      <path d="m20 20-4.2-4.2" />
    </svg>
  ),
  scripts: (
    <svg viewBox="0 0 24 24">
      <path d="M8 5v14l11-7z" />
    </svg>
  ),
  palette: (
    <svg viewBox="0 0 24 24">
      <path d="M9 6a3 3 0 1 0-3 3h12a3 3 0 1 0-3-3v12a3 3 0 1 0 3-3H6a3 3 0 1 0 3 3z" />
    </svg>
  ),
  settings: (
    <svg viewBox="0 0 24 24">
      <path d="M4 7h10M18 7h2M4 17h4M12 17h8" />
      <circle cx="16" cy="7" r="2" />
      <circle cx="10" cy="17" r="2" />
    </svg>
  ),
  terminal: (
    <svg viewBox="0 0 24 24">
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <path d="m7 9 3 3-3 3M13 15h4" />
    </svg>
  ),
}

function ActivityButton(p: {
  icon: string
  active: boolean
  title: string
  badge?: number
  onClick(): void
}): React.JSX.Element {
  return (
    <button className={`activity-btn ${p.active ? 'active' : ''}`} title={p.title} onClick={p.onClick}>
      {ICONS[p.icon]}
      {p.badge ? <span className="activity-badge">{p.badge}</span> : null}
    </button>
  )
}
