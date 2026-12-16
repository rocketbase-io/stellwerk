import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { TabGroup, TabState } from '@shared/types'
import type { monaco } from './monaco'
import { CodeEditor } from './CodeEditor'
import { EditorTabs } from './EditorTabs'
import { FileTree } from './FileTree'
import { QuickOpen } from './QuickOpen'
import { SearchPanel, type SearchPanelHandle } from './SearchPanel'
import { ScriptsPanel } from './ScriptsPanel'
import { BottomPanel } from './BottomPanel'
import { registerEditor, type EditorCommand } from './commands'
import { baseName } from './tree'
import { IS_MAC, isShell } from '../format'
import {
  closeFile,
  ensureGroup,
  keepMine,
  save,
  setPanel,
  takeDiskVersion,
  useGroupEditor,
  type SidePanel,
} from './state'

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

export function EditorView({ group, tabs, activeTabId, visible, home }: Props): React.JSX.Element | null {
  const { t } = useTranslation('editor')
  useEffect(() => ensureGroup(group.id, group.cwd), [group.id, group.cwd])
  const g = useGroupEditor(group.id)
  const [quickOpen, setQuickOpen] = useState(false)
  const [confirm, setConfirm] = useState<string | null>(null)
  const [sideWidth, setSideWidth] = useState(() => Number(localStorage.getItem(SIDE_KEY)) || 250)
  const [bottomH, setBottomH] = useState(() => Number(localStorage.getItem(BOTTOM_KEY)) || 240)
  const [bottomOpen, setBottomOpen] = useState(() => localStorage.getItem(BOTTOM_OPEN_KEY) === '1')
  const [bottomTab, setBottomTab] = useState<string | null>(null)
  const searchRef = useRef<SearchPanelHandle>(null)
  const editorRef = useRef<monaco.editor.ICodeEditor | null>(null)
  const onEditor = useCallback((ed: monaco.editor.ICodeEditor | null) => {
    editorRef.current = ed
  }, [])

  const groupTabs = useMemo(() => tabs.filter((t) => t.groupId === group.id), [tabs, group.id])
  const conflicts = useMemo(() => {
    const set = new Set<string>()
    for (const t of groupTabs)
      for (const c of t.conflicts)
        if (c.file.startsWith(`${group.cwd}/`)) set.add(c.file.slice(group.cwd.length + 1))
    return set
  }, [groupTabs, group.cwd])

  const showBottom = useCallback((open: boolean) => {
    setBottomOpen(open)
    localStorage.setItem(BOTTOM_OPEN_KEY, open ? '1' : '0')
  }, [])

  const requestClose = useCallback(
    (path: string) => {
      if (g?.dirty.includes(path)) setConfirm(path)
      else closeFile(group.id, path)
    },
    [g, group.id],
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

  // Befehle aus Menü/Kopfzeile.
  useEffect(() => {
    if (!visible) return
    return registerEditor(group.id, (cmd: EditorCommand) => {
      const active = g?.active ?? null
      switch (cmd) {
        case 'save':
          if (active) void save(group.id, active)
          return
        case 'close':
          if (active) requestClose(active)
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
      }
    })
  }, [visible, group.id, g?.active, requestClose, openPanel, showBottom, bottomOpen])

  if (!g) return null
  const active = g.open.find((f) => f.path === g.active) ?? null
  const unreadable = active ? g.unreadable[active.path] : undefined
  const diskChanged = active && g.diskChanged.includes(active.path)
  const deleted = active && g.deleted.includes(active.path)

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

  const key = (k: string): string => (IS_MAC ? `⌘${k}` : t('keys.ctrlShift', { key: k }))
  const searchKeys = IS_MAC ? '⇧⌘F' : t('keys.ctrlShift', { key: 'F' })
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
          title={t('view.searchProject', { keys: searchKeys })}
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
          icon="terminal"
          active={bottomOpen}
          title={t('view.terminalPanel', { keys: key('J') })}
          onClick={() => showBottom(!bottomOpen)}
        />
      </nav>

      <aside className="editor-side" style={{ width: sideWidth }}>
        {g.panel === 'files' && <FileTree g={g} name={group.name} conflicts={conflicts} />}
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
        {g.open.length > 0 && <EditorTabs g={g} onClose={requestClose} />}
        {active && (diskChanged || deleted) && (
          <div className="editor-banner">
            <span className="banner-icon">↻</span>
            {deleted ? (
              <span className="banner-text">{t('view.deletedOnDisk')}</span>
            ) : (
              <span className="banner-text">{t('view.changedOnDisk')}</span>
            )}
            <span className="side-spacer" />
            {!deleted && (
              <button className="pill-btn" onClick={() => takeDiskVersion(group.id, active.path)}>
                {t('view.reload')}
              </button>
            )}
            <button className="pill-btn" onClick={() => keepMine(group.id, active.path)}>
              {t('view.keepMine')}
            </button>
          </div>
        )}
        <div className="editor-body">
          {active && !unreadable && (
            <CodeEditor g={g} path={active.path} diff={active.diff} visible={visible} onEditor={onEditor} />
          )}
          {active && unreadable && (
            <div className="editor-empty">
              <div className="empty-title">{baseName(active.path)}</div>
              <div className="empty-sub">
                {unreadable === 'binary' ? t('view.binary') : t('view.tooLarge')}
              </div>
              <button className="pill-btn" onClick={() => window.stellwerk.revealFile(group.id, active.path)}>
                {t('view.revealInFinder')}
              </button>
            </div>
          )}
          {!active && (
            <div className="editor-empty">
              <div className="empty-mark">{'{ }'}</div>
              <div className="empty-title">{group.name}</div>
              <div className="empty-keys">
                <button onClick={() => setQuickOpen(true)}>
                  <kbd>{key('P')}</kbd> {t('view.openFile')}
                </button>
                <button onClick={() => openPanel('search')}>
                  <kbd>{searchKeys}</kbd> {t('view.searchInProject')}
                </button>
                <button onClick={() => showBottom(!bottomOpen)}>
                  <kbd>{key('J')}</kbd> {t('view.terminalPanelShort')}
                </button>
                <span>
                  <kbd>{key('E')}</kbd> {t('view.backToTerminal')}
                </span>
              </div>
            </div>
          )}
        </div>
        {bottomOpen && groupTabs.length > 0 && (
          <BottomPanel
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
      {confirm && (
        <ConfirmClose
          name={baseName(confirm)}
          onSave={async () => {
            const path = confirm
            setConfirm(null)
            if (await save(group.id, path)) closeFile(group.id, path)
          }}
          onDiscard={() => {
            closeFile(group.id, confirm)
            setConfirm(null)
          }}
          onCancel={() => setConfirm(null)}
        />
      )}
    </div>
  )
}

function ConfirmClose(p: {
  name: string
  onSave(): void
  onDiscard(): void
  onCancel(): void
}): React.JSX.Element {
  const { t } = useTranslation('editor')
  return (
    <div
      className="overlay"
      onMouseDown={p.onCancel}
      onKeyDown={(e) => {
        if (e.key === 'Escape') p.onCancel()
      }}
    >
      <div className="confirm" onMouseDown={(e) => e.stopPropagation()}>
        <div className="confirm-title">{t('confirmClose.title', { name: p.name })}</div>
        <div className="confirm-sub">{t('confirmClose.sub')}</div>
        <div className="confirm-actions">
          <button className="pill-btn" onClick={p.onDiscard}>
            {t('confirmClose.discard')}
          </button>
          <span className="side-spacer" />
          <button className="pill-btn" onClick={p.onCancel}>
            {t('confirmClose.cancel')}
          </button>
          <button className="pill-btn primary" autoFocus onClick={p.onSave}>
            {t('confirmClose.save')}
          </button>
        </div>
      </div>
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
