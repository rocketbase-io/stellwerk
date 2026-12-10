import { useEffect, useRef, useState } from 'react'
import type { AccountInfo, AppState, InitialState, MenuCommand, ResumeEntry } from '@shared/types'
import { TabList } from './sidebar/TabList'
import { ResumeList } from './sidebar/ResumeList'
import { AccountPanel } from './sidebar/AccountPanel'
import { TerminalView } from './terminal/TerminalView'
import { GroupBar } from './GroupBar'
import { changeFontSize, clearTerm, disposeTerm, focusTerm, selectAll, selection } from './terminal/registry'

export function App({ initial }: { initial: InitialState }): React.JSX.Element {
  const [app, setApp] = useState<AppState>(initial.app)
  const [account, setAccount] = useState<AccountInfo>(initial.account)
  const [history, setHistory] = useState<ResumeEntry[]>(initial.history)
  const [sidebarWidth, setSidebarWidth] = useState(initial.sidebarWidth)
  const [renamingId, setRenamingId] = useState<string | null>(null)
  const [renamingGroupId, setRenamingGroupId] = useState<string | null>(null)
  const appRef = useRef(app)
  useEffect(() => {
    appRef.current = app
  }, [app])

  useEffect(() => {
    const offs = [
      window.pitstop.onAppState(setApp),
      window.pitstop.onAccount(setAccount),
      window.pitstop.onHistory(setHistory),
      window.pitstop.onMenu((cmd) => handleMenu(cmd, appRef.current, setRenamingId, setRenamingGroupId)),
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
      window.pitstop.setSidebarWidth(w)
    }
    document.body.classList.add('resizing')
    window.addEventListener('mousemove', move)
    window.addEventListener('mouseup', up)
  }

  return (
    <div className="app" style={{ gridTemplateColumns: `${sidebarWidth}px 1fr` }}>
      <aside className="sidebar">
        <header className="sidebar-header">
          <span className="brand">pitstop</span>
          <div className="header-actions">
            <button
              className="new-tab"
              title="Neue Gruppe (Projekt)"
              onClick={() => window.pitstop.createGroup()}
            >
              ⊞
            </button>
            <button className="new-tab" title="Neuer Tab" onClick={() => void window.pitstop.createTab()}>
              +
            </button>
          </div>
        </header>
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
          />
          <ResumeList history={history} home={initial.home} />
        </div>
        <AccountPanel account={account} />
        <div className="resizer" onMouseDown={startResize} />
      </aside>
      <main className="content">
        <GroupBar app={app} home={initial.home} />
        <div className="terminals">
          {app.tabs.map((t) => (
            <TerminalView key={t.id} id={t.id} active={t.id === app.activeTabId} />
          ))}
        </div>
      </main>
    </div>
  )
}

function isTextInput(el: Element | null): el is HTMLInputElement | HTMLTextAreaElement {
  return (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) && !el.closest('.xterm')
}

function handleMenu(
  cmd: MenuCommand,
  app: AppState,
  setRenamingId: (id: string | null) => void,
  setRenamingGroupId: (id: string | null) => void,
): void {
  const active = app.activeTabId
  const idx = app.tabs.findIndex((t) => t.id === active)
  const select = (i: number): void => {
    const t = app.tabs[(i + app.tabs.length) % app.tabs.length]
    if (t) window.pitstop.setActiveTab(t.id)
  }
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
      if (active) setRenamingId(active)
      return
    case 'rename-tab':
      setRenamingId(cmd.id)
      return
    case 'rename-group':
      setRenamingGroupId(cmd.id)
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
      if (isTextInput(document.activeElement)) document.activeElement.select()
      else if (active) selectAll(active)
      return
    case 'clear':
      if (active) clearTerm(active)
      return
    case 'font-size':
      changeFontSize(cmd.delta)
      return
  }
}
