import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { AccountInfo, AppState, InitialState, MenuCommand, ResumeEntry } from '@shared/types'
import { TabList } from './sidebar/TabList'
import { ResumeList } from './sidebar/ResumeList'
import { AccountPanel } from './sidebar/AccountPanel'
import { TerminalView } from './terminal/TerminalView'
import { ContentHeader, type View } from './ContentHeader'
import { EditorView } from './editor/EditorView'
import { AllTimesView, ProjectView } from './project/ProjectView'
import { GitView } from './git/GitView'
import { TimeEntry } from './time/TimeEntry'
import { StatusBar } from './StatusBar'
import { editorCommand } from './editor/commands'
import { LookPicker } from './LookPicker'
import { closeGroup, ensureGroup, openFile } from './editor/state'
import { changeFontSize, clearTerm, disposeTerm, focusTerm, selectAll, selection } from './terminal/registry'

const VIEWS_KEY = 'stellwerk.views'

/** Gruppe → Tab, bei dem Editor bzw. Projekt-Sicht geöffnet wurde. */
interface EditorOpen {
  tab: string
  view: 'editor' | 'project' | 'git'
}

function loadViews(): Record<string, EditorOpen> {
  try {
    const raw = JSON.parse(localStorage.getItem(VIEWS_KEY) ?? '{}') as Record<string, unknown>
    const out: Record<string, EditorOpen> = {}
    for (const [k, v] of Object.entries(raw)) {
      const o = v as Partial<EditorOpen> | null
      if (typeof o?.tab === 'string')
        out[k] = { tab: o.tab, view: o.view === 'project' || o.view === 'git' ? o.view : 'editor' }
    }
    return out
  } catch {
    return {}
  }
}

interface MenuCtx {
  app: AppState
  view: View
  groupId: string | null
  setView(v: View): void
  openProject(groupId: string | null): void
  openTimes(): void
  setRenamingId(id: string | null): void
  setRenamingGroupId(id: string | null): void
  setRenamingSectionId(id: string | null): void
}

export function App({ initial }: { initial: InitialState }): React.JSX.Element {
  const { t } = useTranslation('shell')
  const [app, setApp] = useState<AppState>(initial.app)
  const [account, setAccount] = useState<AccountInfo>(initial.account)
  const [history, setHistory] = useState<ResumeEntry[]>(initial.history)
  const [sidebarWidth, setSidebarWidth] = useState(initial.sidebarWidth)
  const [picking, setPicking] = useState(!initial.lookChosen)
  const [renamingId, setRenamingId] = useState<string | null>(null)
  const [renamingGroupId, setRenamingGroupId] = useState<string | null>(null)
  const [renamingSectionId, setRenamingSectionId] = useState<string | null>(null)
  const [views, setViews] = useState<Record<string, EditorOpen>>(loadViews)
  // Editor-Sichten bleiben nach dem ersten Öffnen eingehängt (nur versteckt) – wie Terminals.
  const [mounted, setMounted] = useState<string[]>(() =>
    Object.entries(loadViews())
      .filter(([, v]) => v.view === 'editor')
      .map(([k]) => k),
  )
  /** Tab, bei dem die Gesamt-Zeiterfassung geöffnet wurde (Tab-Wechsel verlässt sie). */
  const [timesTab, setTimesTab] = useState<string | null>(null)
  /** Offene Projekt-Sicht: Gruppe + Tab, bei dem sie geöffnet wurde (geht auch für Gruppen ohne Terminal). */
  const [projectOpen, setProjectOpen] = useState<{ groupId: string; tab: string | null } | null>(null)
  const appRef = useRef(app)
  useEffect(() => {
    appRef.current = app
  }, [app])

  const activeTab = app.tabs.find((t) => t.id === app.activeTabId)
  const activeGroupId =
    activeTab?.groupId && app.groups.some((g) => g.id === activeTab.groupId) ? activeTab.groupId : null
  const activeGroup = app.groups.find((g) => g.id === activeGroupId) ?? null
  // Editor gilt nur, solange derselbe Tab aktiv ist: ein Tab-Wechsel (Sidebar, Kürzel, Benachrichtigung)
  // heißt, dieses Terminal sehen zu wollen.
  const groupView =
    activeGroupId && views[activeGroupId]?.tab === app.activeTabId ? views[activeGroupId] : null
  const projectGroup =
    projectOpen && projectOpen.tab === app.activeTabId
      ? (app.groups.find((g) => g.id === projectOpen.groupId) ?? null)
      : null
  const view: View =
    timesTab !== null && timesTab === app.activeTabId
      ? 'times'
      : projectGroup
        ? 'project'
        : groupView?.view === 'editor'
          ? 'editor'
          : groupView?.view === 'git'
            ? 'git'
            : 'terminal'

  const openProject = useCallback(
    (groupId: string | null) => {
      const gid = groupId ?? activeGroupId
      if (!gid) return
      setTimesTab(null)
      setProjectOpen({ groupId: gid, tab: app.activeTabId })
    },
    [activeGroupId, app.activeTabId],
  )
  const openTimes = useCallback(() => {
    setProjectOpen(null)
    setTimesTab(app.activeTabId)
  }, [app.activeTabId])

  const setView = useCallback(
    (v: View) => {
      const tab = app.activeTabId
      if (v === 'times') {
        openTimes()
        return
      }
      if (v === 'project') {
        openProject(null)
        return
      }
      setTimesTab(null)
      setProjectOpen(null)
      if (!activeGroupId) return
      setViews((cur) => {
        const next = { ...cur }
        if ((v === 'editor' || v === 'git') && tab) next[activeGroupId] = { tab, view: v }
        else delete next[activeGroupId]
        localStorage.setItem(VIEWS_KEY, JSON.stringify(next))
        return next
      })
      if (v === 'editor') setMounted((m) => (m.includes(activeGroupId) ? m : [...m, activeGroupId]))
    },
    [activeGroupId, app.activeTabId, openProject, openTimes],
  )

  /** Datei aus der Git-Sicht im Editor öffnen (nur Dateien im Projektordner der Gruppe). */
  const openInEditor = useCallback(
    (abs: string) => {
      const group = app.groups.find((g) => g.id === activeGroupId)
      if (!group) return
      const root = group.cwd.replace(/\/$/, '')
      if (!abs.startsWith(`${root}/`)) return
      setView('editor')
      ensureGroup(group.id, group.cwd)
      openFile(group.id, abs.slice(root.length + 1), true)
    },
    [app.groups, activeGroupId, setView],
  )

  const groupIds = app.groups.map((g) => g.id).join(',')
  // Gelöschte Gruppen: Editor-Zustand freigeben.
  useEffect(() => {
    const ids = new Set(groupIds.split(','))
    for (const g of mounted) if (!ids.has(g)) closeGroup(g)
  }, [groupIds, mounted])

  const menuCtx = useRef<MenuCtx | null>(null)
  useEffect(() => {
    menuCtx.current = {
      app,
      view,
      groupId: activeGroupId,
      setView,
      openProject,
      openTimes,
      setRenamingId,
      setRenamingGroupId,
      setRenamingSectionId,
    }
  }, [app, view, activeGroupId, setView, openProject, openTimes])

  useEffect(() => {
    const offs = [
      window.stellwerk.onAppState(setApp),
      window.stellwerk.onAccount(setAccount),
      window.stellwerk.onHistory(setHistory),
      window.stellwerk.onMenu((cmd) => menuCtx.current && handleMenu(cmd, menuCtx.current)),
    ]
    return () => offs.forEach((off) => off())
  }, [])

  // Terminals geschlossener Tabs freigeben.
  const known = useRef(new Set(initial.app.tabs.map((t) => t.id)))
  useEffect(() => {
    const ids = new Set(app.tabs.map((t) => t.id))
    for (const id of known.current) if (!ids.has(id)) disposeTerm(id)
    known.current = ids
  }, [app.tabs])

  const startResize = (e: React.MouseEvent): void => {
    e.preventDefault()
    const startX = e.clientX
    const startW = sidebarWidth
    let w = startW
    const move = (ev: MouseEvent): void => {
      w = Math.min(520, Math.max(180, startW + ev.clientX - startX))
      setSidebarWidth(w)
    }
    const up = (): void => {
      window.removeEventListener('mousemove', move)
      window.removeEventListener('mouseup', up)
      document.body.classList.remove('resizing')
      window.stellwerk.setSidebarWidth(w)
    }
    document.body.classList.add('resizing')
    window.addEventListener('mousemove', move)
    window.addEventListener('mouseup', up)
  }

  return (
    <div className="app" style={{ gridTemplateColumns: `${sidebarWidth}px 1fr` }}>
      <aside className="sidebar">
        <header className="sidebar-header">
          <span className="brand">
            {/* Ampel aus dem App-Icon (resources/icon.svg) – Logofarben, in jedem Stil gleich */}
            <svg className="brand-mark" viewBox="18 2.5 28 59" aria-hidden="true">
              <rect
                x="19"
                y="3.5"
                width="26"
                height="57"
                rx="10"
                fill="#18203a"
                stroke="#131b2d"
                strokeWidth="2"
              />
              <circle cx="32" cy="15.5" r="6.8" fill="#ff4b4b" />
              <circle cx="32" cy="32" r="6.8" fill="#ffc531" />
              <circle cx="32" cy="48.5" r="6.8" fill="#3ee06b" />
            </svg>
            stellwerk
          </span>
          {import.meta.env.DEV && <span className="dev-badge">DEV</span>}
        </header>
        <div className="sidebar-actions">
          <button
            className="sidebar-action"
            title={t('sidebar.newProjectTitle')}
            onClick={() => window.stellwerk.createGroup()}
          >
            <svg className="btn-icon" viewBox="0 0 16 16" aria-hidden="true">
              <path d="M1.75 4.25v8a1 1 0 0 0 1 1h10.5a1 1 0 0 0 1-1v-6.5a1 1 0 0 0-1-1H8L6.5 3.25H2.75a1 1 0 0 0-1 1Z" />
              <path d="M8 7.25v4M6 9.25h4" />
            </svg>
            <span>{t('sidebar.newProject')}</span>
          </button>
          <button
            className="sidebar-action"
            title={t('sidebar.terminalTitle')}
            onClick={() => void window.stellwerk.createTab({ groupId: null })}
          >
            <svg className="btn-icon" viewBox="0 0 16 16" aria-hidden="true">
              <path d="M8 3.5v9M3.5 8h9" />
            </svg>
            <span>{t('sidebar.terminal')}</span>
          </button>
        </div>
        <div className="sidebar-scroll">
          <TabList
            tabs={app.tabs}
            groups={app.groups}
            activeId={app.activeTabId}
            home={initial.home}
            renamingId={renamingId}
            onRename={(id) => {
              setRenamingId(id)
              if (id === null && appRef.current.activeTabId) focusTerm(appRef.current.activeTabId)
            }}
            renamingGroupId={renamingGroupId}
            onRenameGroup={(id) => {
              setRenamingGroupId(id)
              if (id === null && appRef.current.activeTabId) focusTerm(appRef.current.activeTabId)
            }}
            renamingSectionId={renamingSectionId}
            onRenameSection={(id) => {
              setRenamingSectionId(id)
              if (id === null && appRef.current.activeTabId) focusTerm(appRef.current.activeTabId)
            }}
            onOpenProject={openProject}
          />
        </div>
        <TimeEntry
          active={view === 'times'}
          onOpen={() => setView(view === 'times' ? 'terminal' : 'times')}
        />
        <ResumeList history={history} home={initial.home} />
        <AccountPanel account={account} />
        <div className="resizer" onMouseDown={startResize} />
      </aside>
      <main className="content">
        <ContentHeader
          app={app}
          home={initial.home}
          view={view}
          onView={setView}
          projectGroup={projectGroup}
        />
        <div className="stage">
          <div className={`terminals ${view === 'terminal' ? '' : 'away'}`}>
            {app.tabs.map((t) => (
              <TerminalView key={t.id} id={t.id} active={t.id === app.activeTabId && view === 'terminal'} />
            ))}
          </div>
          {mounted.map((gid) => {
            const group = app.groups.find((g) => g.id === gid)
            if (!group) return null
            return (
              <EditorView
                key={gid}
                group={group}
                tabs={app.tabs}
                activeTabId={activeGroupId === gid ? app.activeTabId : null}
                visible={view === 'editor' && activeGroupId === gid}
                home={initial.home}
              />
            )
          })}
          {view === 'project' && projectGroup && (
            <ProjectView key={projectGroup.id} app={app} group={projectGroup} home={initial.home} visible />
          )}
          {view === 'git' && activeGroup && (
            <GitView
              key={activeGroup.id}
              group={activeGroup}
              tabs={app.tabs.filter((t) => t.groupId === activeGroup.id)}
              activeTab={activeTab ?? null}
              visible
              onOpenFile={openInEditor}
            />
          )}
          {view === 'times' && <AllTimesView app={app} visible onOpenProject={openProject} />}
        </div>
        <StatusBar app={app} home={initial.home} />
      </main>
      {picking && <LookPicker onDone={() => setPicking(false)} />}
    </div>
  )
}

function isTextInput(el: Element | null): el is HTMLInputElement | HTMLTextAreaElement {
  return (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) && !el.closest('.xterm')
}

function handleMenu(cmd: MenuCommand, ctx: MenuCtx): void {
  const { app, view, groupId } = ctx
  const inEditor = view === 'editor' && groupId !== null
  const active = app.activeTabId
  const idx = app.tabs.findIndex((t) => t.id === active)
  const select = (i: number): void => {
    const t = app.tabs[(i + app.tabs.length) % app.tabs.length]
    if (t) window.stellwerk.setActiveTab(t.id)
  }
  const inMonaco = (): boolean => !!document.activeElement?.closest('.monaco-editor')
  switch (cmd.type) {
    case 'select-index':
      select(cmd.index === -1 ? app.tabs.length - 1 : cmd.index < app.tabs.length ? cmd.index : idx)
      return
    case 'select-next':
      select(idx + 1)
      return
    case 'select-prev':
      select(idx - 1)
      return
    case 'rename-active':
      if (active) ctx.setRenamingId(active)
      return
    case 'rename-tab':
      ctx.setRenamingId(cmd.id)
      return
    case 'rename-group':
      ctx.setRenamingGroupId(cmd.id)
      return
    case 'rename-section':
      ctx.setRenamingSectionId(cmd.id)
      return
    case 'copy': {
      if (isTextInput(document.activeElement)) {
        document.execCommand('copy')
        return
      }
      const text = active ? selection(active) : ''
      if (text) void navigator.clipboard.writeText(text)
      return
    }
    case 'select-all':
      if (inMonaco() && groupId) editorCommand(groupId, 'select-all')
      else if (isTextInput(document.activeElement)) document.activeElement.select()
      else if (active) selectAll(active)
      return
    case 'clear':
      if (!inEditor && active) clearTerm(active)
      return
    case 'font-size':
      changeFontSize(cmd.delta)
      return
    case 'close':
      if (view === 'project' || view === 'times' || view === 'git') ctx.setView('terminal')
      else if (inEditor) editorCommand(groupId, 'close')
      else if (active) window.stellwerk.closeTab(active)
      return
    case 'toggle-view':
      if (groupId) ctx.setView(view === 'editor' ? 'terminal' : 'editor')
      return
    case 'save':
      if (inEditor) editorCommand(groupId, 'save')
      return
    case 'quick-open':
    case 'search':
      if (!groupId) return
      if (!inEditor) ctx.setView('editor')
      editorCommand(groupId, cmd.type)
      return
    case 'open-project':
      ctx.openProject(cmd.id)
      return
    case 'open-times':
      if (view === 'times') ctx.setView('terminal')
      else ctx.openTimes()
      return
    case 'toggle-git':
      if (groupId) ctx.setView(view === 'git' ? 'terminal' : 'git')
      return
    case 'toggle-panel':
      if (inEditor) editorCommand(groupId, 'toggle-panel')
      return
  }
}
