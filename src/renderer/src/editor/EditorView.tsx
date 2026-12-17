import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { t as tr } from '@shared/i18n'
import { isImagePath } from '@shared/images'
import type { TabGroup, TabState } from '@shared/types'
import { monaco } from './monaco'
import { CodeEditor } from './CodeEditor'
import { EditorTabs } from './EditorTabs'
import { EditorPath } from './EditorPath'
import { ImageView } from './ImageView'
import { FileTree } from './FileTree'
import { QuickOpen } from './QuickOpen'
import { SymbolSearch } from './SymbolSearch'
import { SearchPanel, type SearchPanelHandle } from './SearchPanel'
import { ScriptsPanel } from './ScriptsPanel'
import { BottomPanel, PROBLEMS_TAB } from './BottomPanel'
import { HIERARCHY_PANE, HierarchyView, useHierarchy } from './Hierarchy'
import { onBranchCompare, onPaneRequest } from './toolPanes'
import { HISTORY_PANE, HistoryView, useHistory } from './History'
import { DEBUG_PANE, useDebug } from './debug/debug'
import { DebugView } from './debug/DebugView'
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
import { usePlugins } from '../plugins/state'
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
  showDiffAgainst,
  useGroupEditor,
  getGroup,
  type NavLoc,
  type SidePanel,
} from './state'
import './editor.css'
import { ensureProjectServers, registerLsp } from './lsp/session'
import { projectServers } from './lsp/servers'
import { registerSqlKeywords } from './lsp/sqlKeywords'

// Language Server: Modelle beobachten, Provider anmelden (Server starten beim Projekt bzw. der ersten Datei).
registerLsp()
registerSqlKeywords()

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

type Palette = 'commands' | 'language' | 'indent' | 'branch' | null

const k = (key: string): string => (IS_MAC ? `⌘${key}` : tr('editor:keys.ctrlShift', { key }))

export function EditorView({ group, tabs, activeTabId, visible, home }: Props): React.JSX.Element | null {
  const { t } = useTranslation('editor')
  useEffect(() => ensureGroup(group.id, group.cwd), [group.id, group.cwd])
  const g = useGroupEditor(group.id)
  // Erkanntes Projekt (Maven/Gradle, tsconfig): Server gleich beim Öffnen starten, nicht erst bei der ersten Datei.
  const filesLoaded = !!g?.filesLoaded
  useEffect(() => {
    const cur = getGroup(group.id)
    if (filesLoaded && cur) ensureProjectServers(group.id, cur.root, cur.files)
  }, [group.id, filesLoaded])
  const [quickOpen, setQuickOpen] = useState(false)
  const [symbolSearch, setSymbolSearch] = useState(false)
  const [palette, setPalette] = useState<Palette>(null)
  /** „Mit Branch vergleichen“: Datei und gefundene Branches. */
  const [branchPick, setBranchPick] = useState<{ path: string; branches: string[] } | null>(null)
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
  const hierarchy = useHierarchy(group.id)
  const history = useHistory(group.id)
  const debugState = useDebug(group.id)
  useEffect(
    () =>
      onBranchCompare((gid, path) => {
        if (gid !== group.id) return
        void window.stellwerk
          .gitBranches(gid)
          .catch(() => [])
          .then((branches) => {
            setBranchPick({ path, branches })
            setPalette('branch')
          })
      }),
    [group.id],
  )
  // Ein Werkzeug (Hierarchie …) hat ein Ergebnis: Panel öffnen und seinen Reiter wählen.
  useEffect(
    () =>
      onPaneRequest((gid, pane) => {
        if (gid !== group.id) return
        setBottomTab(pane)
        setBottomOpen(true)
        localStorage.setItem(BOTTOM_OPEN_KEY, '1')
      }),
    [group.id],
  )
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
          title: t('confirmClose.title', { name: baseName(path) }),
          sub: t('confirmClose.sub'),
          actions: [
            { id: 'discard', label: t('confirmClose.discard'), danger: true },
            { id: 'cancel', label: t('confirmClose.cancel') },
            { id: 'save', label: t('confirmClose.save'), primary: true },
          ],
        })
        if (r === 'discard') closeFile(group.id, path)
        else if (r === 'save') {
          if ((await save(group.id, path)) === 'ok') closeFile(group.id, path)
          else return
        } else return
      }
    },
    [group.id, askUser, t],
  )

  /** Vor Papierkorb/Umbenennen von außen: Ungespeichertes unter `prefix`? */
  const confirmDiscard = useCallback(
    async (prefix: string) => {
      const cur = g
      const affected = cur?.dirty.filter((p) => p === prefix || p.startsWith(`${prefix}/`)) ?? []
      const r = await askUser({
        title: t('trash.title', { name: baseName(prefix) }),
        sub: affected.length ? t('trash.unsaved', { count: affected.length }) : t('trash.restorable'),
        actions: [
          { id: 'cancel', label: t('confirmClose.cancel') },
          { id: 'ok', label: t('tree.menu.trash'), primary: !affected.length, danger: affected.length > 0 },
        ],
      })
      return r === 'ok'
    },
    [g, askUser, t],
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
      notify(group.id, t('claude.noSession'), true)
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
  }, [g?.active, groupTabs, group.id, group.cwd, showBottom, t])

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
      case 'workspace-symbol':
        setSymbolSearch(true)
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

  const plugins = usePlugins()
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
    if (palette === 'branch') {
      const pick = branchPick
      if (!pick) return []
      return pick.branches.map((b) => ({
        id: b,
        label: b,
        run: () => showDiffAgainst(group.id, pick.path, `rev:${b}`, { label: b }),
      }))
    }
    if (palette === 'indent') {
      const model = editor?.getModel()
      const set = (insertSpaces: boolean, size: number) => () =>
        model?.updateOptions({ insertSpaces, tabSize: size, indentSize: size })
      return [
        { id: 's2', label: t('indent.spaces2'), run: set(true, 2) },
        { id: 's4', label: t('indent.spaces4'), run: set(true, 4) },
        { id: 't', label: t('indent.tabs'), run: set(false, model?.getOptions().tabSize ?? 4) },
        {
          id: 'detect',
          label: t('indent.detect'),
          run: () => model?.detectIndentation(getSettings().insertSpaces, getSettings().tabSize),
        },
        {
          id: 'to-spaces',
          label: t('indent.toSpaces'),
          run: () => runEditorAction('editor.action.indentationToSpaces'),
        },
        {
          id: 'to-tabs',
          label: t('indent.toTabs'),
          run: () => runEditorAction('editor.action.indentationToTabs'),
        },
      ]
    }
    if (palette !== 'commands') return []
    const s = getSettings()
    const active = g?.active
    const own: PaletteItem[] = [
      { id: 'open', label: t('cmd.open'), keys: k('P'), run: () => setQuickOpen(true) },
      {
        id: 'search',
        label: t('cmd.search'),
        keys: IS_MAC ? '⇧⌘F' : t('keys.ctrlShift', { key: 'F' }),
        run: () => openPanel('search'),
      },
      { id: 'save', label: t('cmd.save'), keys: k('S'), run: () => commandRef.current('save') },
      {
        id: 'save-all',
        label: t('cmd.saveAll'),
        keys: IS_MAC ? '⌥⌘S' : t('keys.ctrlAlt', { key: 'S' }),
        run: () => void saveAll(group.id),
      },
      { id: 'format', label: t('cmd.format'), keys: '⇧⌥F', run: () => void format() },
      {
        id: 'claude',
        label: t('cmd.sendToClaude'),
        keys: IS_MAC ? '⌥⌘K' : t('keys.ctrlAlt', { key: 'K' }),
        run: () => void sendToClaude(),
      },
      {
        id: 'symbol',
        label: t('cmd.gotoSymbol'),
        keys: IS_MAC ? '⇧⌘O' : t('keys.ctrlShift', { key: 'O' }),
        run: () => runEditorAction('editor.action.quickOutline'),
      },
      {
        id: 'line',
        label: t('cmd.gotoLine'),
        keys: '⌃G',
        run: () => runEditorAction('editor.action.gotoLine'),
      },
      {
        id: 'back',
        label: t('cmd.back'),
        keys: IS_MAC ? '⌃-' : 'Alt+←',
        run: () => goBack(group.id, here()),
      },
      {
        id: 'fwd',
        label: t('cmd.forward'),
        keys: IS_MAC ? '⌃⇧-' : 'Alt+→',
        run: () => goForward(group.id, here()),
      },
      { id: 'panel', label: t('cmd.togglePanel'), keys: k('J'), run: () => showBottom(!bottomOpen) },
      {
        id: 'problems',
        label: t('status.showProblems'),
        run: () => {
          setBottomTab(PROBLEMS_TAB)
          showBottom(true)
        },
      },
      { id: 'new-term', label: t('cmd.newTerminal'), run: () => void openTerminalIn('') },
      ...(active
        ? [
            {
              id: 'diff',
              label: t('tabs.diffTitle'),
              run: () => toggleDiff(group.id, active, 'head'),
            },
            { id: 'reveal', label: t('tabs.menu.revealInTree'), run: () => revealInTree(group.id, active) },
            {
              id: 'copy-path',
              label: t('tabs.menu.copyRelPath'),
              run: () => void navigator.clipboard.writeText(active),
            },
          ]
        : []),
      {
        id: 'follow',
        label: g?.follow ? t('cmd.followOff') : t('cmd.followOn'),
        run: () => setFollow(group.id, !g?.follow),
      },
      { id: 'lang', label: t('cmd.language'), run: () => setPalette('language') },
      { id: 'indent', label: t('cmd.indent'), run: () => setPalette('indent') },
      {
        id: 'wrap',
        label: s.wordWrap ? t('cmd.wrapOff') : t('cmd.wrapOn'),
        keys: '⌥Z',
        run: () => updateSettings({ wordWrap: !s.wordWrap }),
      },
      {
        id: 'minimap',
        label: s.minimap ? t('cmd.minimapOff') : t('cmd.minimapOn'),
        run: () => updateSettings({ minimap: !s.minimap }),
      },
      {
        id: 'settings',
        label: t('cmd.settings'),
        keys: IS_MAC ? '⌘,' : t('keys.ctrl', { key: ',' }),
        run: () => setSettingsOpen(true),
      },
    ]
    const fromPlugins = plugins.commands.map((c) => ({
      id: `plugin:${c.pluginId}/${c.id}`,
      label: `${c.pluginName}: ${c.title}`,
      run: () => void window.stellwerk.pluginCommand(c.pluginId, c.id, group.id),
    }))
    return [...own, ...fromPlugins, ...monacoActions(editor, new Set(['editor.action.quickCommand']))]
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [palette, editor, g?.active, g?.follow, group.id, bottomOpen, plugins.commands, t, branchPick])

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

  const unreadableNote = (path: string): React.JSX.Element => (
    <div className="editor-empty">
      <div className="empty-title">{baseName(path)}</div>
      <div className="empty-sub">{unreadable === 'binary' ? t('view.binary') : t('view.tooLarge')}</div>
      <button className="pill-btn" onClick={() => window.stellwerk.revealFile(group.id, path)}>
        {IS_MAC ? t('view.revealInFinder') : t('view.revealInFolder')}
      </button>
    </div>
  )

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
          title={t('view.files')}
          onClick={() => openPanel('files')}
        />
        <ActivityButton
          icon="search"
          active={g.panel === 'search'}
          title={t('view.searchReplace', { keys: IS_MAC ? '⇧⌘F' : t('keys.ctrlShift', { key: 'F' }) })}
          onClick={() => openPanel('search')}
        />
        <ActivityButton
          icon="scripts"
          active={g.panel === 'scripts'}
          title={t('view.scripts')}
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
          title={t('view.terminalPanel', { keys: k('J') })}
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
        {g.active && <EditorPath groupId={group.id} name={group.name} path={g.active} />}
        {active && (diskChanged || deleted) && (
          <div className="editor-banner warn">
            <span className="banner-icon">↻</span>
            {deleted ? (
              <span className="banner-text">{t('view.deletedOnDiskSave')}</span>
            ) : (
              <span className="banner-text">
                {session?.recent
                  ? t('view.changedByClaude', { name: session.name })
                  : t('view.changedOnDisk')}
              </span>
            )}
            <span className="side-spacer" />
            {!deleted && (
              <button
                className={`pill-btn ${active.diff === 'disk' ? 'on' : ''}`}
                onClick={() => toggleDiff(group.id, active.path, 'disk')}
              >
                {t('view.compare')}
              </button>
            )}
            {!deleted && (
              <button className="pill-btn" onClick={() => takeDiskVersion(group.id, active.path)}>
                {t('view.takeDisk')}
              </button>
            )}
            <button className="pill-btn primary" onClick={() => keepMine(group.id, active.path)}>
              {t('view.keepMine')}
            </button>
          </div>
        )}
        {active && saveError && (
          <div className="editor-banner error">
            <span className="banner-icon">!</span>
            <span className="banner-text">{t('view.saveFailed', { error: saveError })}</span>
            <span className="side-spacer" />
            <button className="pill-btn" onClick={() => void save(group.id, active.path)}>
              {t('view.retry')}
            </button>
            <button className="pill-btn" onClick={() => dismissSaveError(group.id, active.path)}>
              {t('view.dismiss')}
            </button>
          </div>
        )}
        {active && readOnly && (
          <div className="editor-banner">
            <span className="banner-icon">ⓘ</span>
            <span className="banner-text">{t('view.latin1Banner')}</span>
          </div>
        )}
        {active && peers && !diskChanged && (
          <div className="editor-banner warn">
            <span className="banner-icon">⚠</span>
            <span className="banner-text">
              {t('view.peers', { names: peers.map((p) => t('view.quoted', { name: p })).join(', ') })}
            </span>
            <span className="side-spacer" />
            {g.marks[active.path] && (
              <button
                className={`pill-btn ${active.diff === 'head' ? 'on' : ''}`}
                onClick={() => toggleDiff(group.id, active.path, 'head')}
              >
                {t('view.viewChanges')}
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
              diffSource={active.diffSource}
              visible={visible}
              readOnly={readOnly}
              onEditor={onEditor}
              onSendToClaude={() => void sendToClaude()}
            />
          )}
          {active &&
            unreadable &&
            (isImagePath(active.path) ? (
              <ImageView
                key={active.path}
                groupId={group.id}
                path={active.path}
                fallback={unreadableNote(active.path)}
              />
            ) : (
              unreadableNote(active.path)
            ))}
          {!active && (
            <div className="editor-empty">
              <div className="empty-mark">{'{ }'}</div>
              <div className="empty-title">{group.name}</div>
              <div className="empty-keys">
                <button onClick={() => setQuickOpen(true)}>
                  <kbd>{k('P')}</kbd> {t('view.openFile')}
                </button>
                <button onClick={() => setPalette('commands')}>
                  <kbd>{IS_MAC ? '⇧⌘P' : t('keys.ctrlShift', { key: 'P' })}</kbd> {t('view.commandPalette')}
                </button>
                <button onClick={() => openPanel('search')}>
                  <kbd>{IS_MAC ? '⇧⌘F' : t('keys.ctrlShift', { key: 'F' })}</kbd> {t('view.searchInProject')}
                </button>
                <button onClick={() => showBottom(!bottomOpen)}>
                  <kbd>{k('J')}</kbd> {t('view.terminalPanelShort')}
                </button>
                <span>
                  <kbd>{k('E')}</kbd> {t('view.backToTerminal')}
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
            groupId={group.id}
            root={group.cwd}
            projectLangs={projectServers(g.files).map((x) => x.id)}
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
            panes={[
              {
                id: PROBLEMS_TAB,
                label: t('bottom.problems'),
                title: t('bottom.problemsTitle'),
                badge: problemCount.errors + problemCount.warnings,
                node: <ProblemsList g={g} problems={problems} />,
              },
              ...(hierarchy
                ? [
                    {
                      id: HIERARCHY_PANE,
                      label: t('hierarchy.tab'),
                      node: <HierarchyView groupId={group.id} />,
                    },
                  ]
                : []),
              ...(history
                ? [{ id: HISTORY_PANE, label: t('history.tab'), node: <HistoryView groupId={group.id} /> }]
                : []),
              ...(debugState
                ? [{ id: DEBUG_PANE, label: t('debug.tab'), node: <DebugView groupId={group.id} /> }]
                : []),
            ]}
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
      {symbolSearch && visible && <SymbolSearch groupId={group.id} onClose={() => setSymbolSearch(false)} />}
      {palette && visible && (
        <CommandPalette
          title={
            palette === 'language'
              ? t('palette.languageTitle', { name: languageName(editor?.getModel()?.getLanguageId() ?? '') })
              : palette === 'indent'
                ? t('palette.indentTitle')
                : palette === 'branch'
                  ? branchPick?.branches.length
                    ? t('git.branchTitle')
                    : t('git.noBranches')
                  : undefined
          }
          placeholder={palette === 'commands' ? t('palette.searchCommand') : t('palette.choose')}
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
