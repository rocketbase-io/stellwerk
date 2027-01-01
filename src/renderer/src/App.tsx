import { showMenu } from './menu/store'
import { setHosts } from './hosts'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { isPluginView, type PluginViewInfo, type PluginViewKey } from '@shared/plugins'
import type { AccountInfo, AppState, InitialState, MenuCommand, ProjectTab, ResumeEntry } from '@shared/types'
import { TabList } from './sidebar/TabList'
import { ResumeList } from './sidebar/ResumeList'
import { AccountPanel } from './sidebar/AccountPanel'
import { TerminalView } from './terminal/TerminalView'
import { DictationOverlay } from './terminal/DictationOverlay'
import { Watermark } from './terminal/Watermark'
import { TerminalFooter } from './terminal/TerminalFooter'
import { ProjectFlash } from './project/ProjectFlash'
import type { ProjectPlace } from './project/entries'
import { toggleDictation } from './terminal/dictation'
import { isRunId } from '@shared/run'
import { isRemoteId } from '@shared/remote'
import { relativeTo } from '@shared/paths'
import { Devices } from './remote/Devices'
import { PairingPrompt } from './remote/PairingPrompt'
import { SyncBanner, SyncEntry } from './sync/SyncEntry'
import { SyncView } from './sync/SyncView'
import { RemoteEntry } from './remote/RemoteEntry'
import { RemoteOthers } from './remote/RemoteRows'
import { RemoteView } from './remote/RemoteView'
import { WatchBanner } from './remote/WatchBanner'
import { hideRemote, setPresenter, useRemote, useShownRemote } from './remote/state'
import { openInPreview } from './run/state'
import { RunView } from './run/RunView'
import { UpdateEntry } from './update/UpdateEntry'
import { MenuHost } from './menu/MenuHost'
import { closeMenu } from './menu/store'
import { DialogHost } from './dialogs/DialogHost'
import { BrandMark } from './BrandMark'
import { cancelDialog, customizeProjectBar, dialogOpen, showAbout } from './dialogs/store'
import { ContentHeader, type View } from './ContentHeader'
import { EditorView } from './editor/EditorView'
import { lastTimesTab, AllTimesView, ProjectView } from './project/ProjectView'
import { GitView } from './git/GitView'
import { TimeEntry } from './time/TimeEntry'
import { StatusBar } from './StatusBar'
import { ListView } from './plugins/ListView'
import { PluginEntries } from './plugins/PluginEntries'
import { PluginManager } from './plugins/PluginManager'
import { appViews, projectViews, usePlugins } from './plugins/state'
import { UrlView } from './plugins/UrlView'
import { WebviewFrame } from './plugins/WebviewFrame'
import { editorCommand } from './editor/commands'
import { LookPicker } from './LookPicker'
import { closeGroup, ensureGroup, openFile, revealLine } from './editor/state'
import { filesOf, linkContext, resolveLinkPath } from './editor/links'
import { monaco } from './editor/monaco'
import {
  changeFontSize,
  clearTerm,
  searchTerm,
  disposeTerm,
  focusTerm,
  selectAll,
  selection,
  setFileLinkTarget,
  setWebLinkTarget,
} from './terminal/registry'
import { BrowserView } from './browser/BrowserView'
import { PinBar } from './browser/PinBar'

const VIEWS_KEY = 'stellwerk.views'
const SIDE_WIDTH_KEY = 'stellwerk.browser.sideWidth'
const MIN_SIDE = 280

/** Ansichten ohne Projektbezug (aus Seitenleiste, Menü oder Statusleiste). */
type GlobalView = 'times' | 'plugins' | 'devices' | 'sync' | PluginViewKey

/**
 * Sicht, die nicht zum aktiven Tab gehört, sondern zu einem Projekt (auch einem anderen, auch ohne Terminal) oder zur
 * App. Höchstens eine ist offen; sie liegt über dem, was der Tab zeigt, und verschwindet beim Wechsel des Tabs.
 */
type Overlay =
  | { kind: 'global'; view: GlobalView }
  | { kind: 'project'; groupId: string; show: ProjectTab }
  | { kind: 'plugin'; groupId: string; view: PluginViewKey }
  | { kind: 'run'; groupId: string; profileId: string }

/** Gruppe → Tab, bei dem Editor oder Git geöffnet wurde. */
interface EditorOpen {
  tab: string
  view: 'editor' | 'git'
}

function loadViews(): Record<string, EditorOpen> {
  try {
    const raw = JSON.parse(localStorage.getItem(VIEWS_KEY) ?? '{}') as Record<string, unknown>
    const out: Record<string, EditorOpen> = {}
    for (const [k, v] of Object.entries(raw)) {
      const o = v as { tab?: unknown; view?: unknown } | null
      // Frühere Stände kennen hier auch Projekt- und Plugin-Ansichten: die sind jetzt `Overlay`.
      if (typeof o?.tab === 'string' && (o.view === 'editor' || o.view === 'git'))
        out[k] = { tab: o.tab, view: o.view }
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
  /** Entferntes Terminal, das gerade zu sehen ist. */
  remote: string | null
  setView(v: View): void
  openProject(groupId: string | null, tab?: ProjectTab): void
  openTimes(): void
  /** Offene Sicht, die nicht zum aktiven Tab gehört (null = keine), und ihr Schließen. */
  overlay: Overlay | null
  closeOverlay(): void
  selectTab(id: string): void
  showTerminal(id: string): void
  setRenamingId(id: string | null): void
  setRenamingGroupId(id: string | null): void
  setRenamingSectionId(id: string | null): void
}

export function App({ initial }: { initial: InitialState }): React.JSX.Element {
  const { t } = useTranslation('shell')
  const [app, setApp] = useState<AppState>(() => {
    setHosts(initial.app.hosts)
    return initial.app
  })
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
  const [overlay, setOverlay] = useState<{ target: Overlay; tab: string | null } | null>(null)
  const plugins = usePlugins()
  /** Offener Tab eines anderen Geräts und der eigene Tab, bei dem er geöffnet wurde (Tab-Wechsel verlässt ihn). */
  const remoteShown = useShownRemote()
  const [remoteAt, setRemoteAt] = useState<string | null>(null)
  const remote = useRemote()
  /** Eigene Oberflächen von Plugins bleiben nach dem ersten Öffnen eingehängt (nur versteckt). */
  const [frames, setFrames] = useState<{ key: PluginViewKey; groupId: string | null }[]>([])
  /** Tab, dessen eingebauter Browser offen ist (gilt nur, solange dieser Tab aktiv ist). */
  const [browserOpen, setBrowserOpen] = useState<string | null>(null)
  const browserOpenRef = useRef(browserOpen)
  useEffect(() => {
    browserOpenRef.current = browserOpen
  }, [browserOpen])
  /** Tabs, deren Browser als Spalte neben dem Terminal steht (statt die ganze Fläche zu füllen). */
  const [docked, setDocked] = useState<string[]>([])
  const dockedRef = useRef(docked)
  useEffect(() => {
    dockedRef.current = docked
  }, [docked])
  const [sideWidth, setSideWidth] = useState(() => {
    const w = Number(localStorage.getItem(SIDE_WIDTH_KEY))
    return Number.isFinite(w) && w >= MIN_SIDE ? w : 520
  })
  /** Zuletzt geladene Adresse je Browser (markiert den passenden angehefteten Link). */
  const [browserUrls, setBrowserUrls] = useState<Record<string, string>>({})
  useEffect(
    () =>
      window.stellwerk.onBrowserState((s) =>
        setBrowserUrls((cur) => (cur[s.tabId] === s.url ? cur : { ...cur, [s.tabId]: s.url })),
      ),
    [],
  )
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
  // Ein Tab-Wechsel verlässt die Sicht endgültig, sonst stünde sie bei der Rückkehr zum Tab wieder da.
  if (overlay && overlay.tab !== app.activeTabId) setOverlay(null)
  const target = overlay && overlay.tab === app.activeTabId ? overlay.target : null
  const overlayGroup =
    target && target.kind !== 'global' ? (app.groups.find((g) => g.id === target.groupId) ?? null) : null
  const runProfile =
    (target?.kind === 'run' && overlayGroup?.runs.find((r) => r.id === target.profileId)) || null
  // Ansichten eines ausgeschalteten Plugins und gelöschte Gruppen oder Profile gibt es nicht mehr → der Tab.
  const overlayView = ((): View | null => {
    if (!target) return null
    if (target.kind === 'global') {
      const { view: v } = target
      return !isPluginView(v) || appViews(plugins).some((x) => x.key === v) ? v : null
    }
    if (!overlayGroup) return null
    if (target.kind === 'project') return 'project'
    if (target.kind === 'run') return runProfile ? 'run' : null
    return projectViews(plugins, overlayGroup.id).some((v) => v.key === target.view) ? target.view : null
  })()
  /** Alles, was nicht zum aktiven Tab gehört: eine Sicht von oben oder der offene Tab eines anderen Geräts. */
  const awayView = overlayView ?? (remoteShown && remoteAt === app.activeTabId ? 'remote' : null)
  const view: View =
    awayView ?? (browserOpen && browserOpen === app.activeTabId ? 'browser' : (groupView?.view ?? 'terminal'))
  /** Offener Eintrag der Projektzeile in der Seitenleiste. */
  const place: { groupId: string; place: ProjectPlace } | null =
    overlayView && target?.kind === 'project'
      ? { groupId: target.groupId, place: target.show }
      : overlayView && target?.kind === 'plugin'
        ? { groupId: target.groupId, place: target.view }
        : null
  /** Browser als Spalte neben dem Terminal des aktiven Tabs. */
  const sideOpen = view === 'terminal' && app.activeTabId !== null && docked.includes(app.activeTabId)
  /** Im Browser von stellwerk sichtbare Adresse des aktiven Tabs (markiert den angehefteten Link). */
  const pinOpenUrl =
    app.activeTabId && (view === 'browser' || sideOpen) ? (browserUrls[app.activeTabId] ?? null) : null
  const pluginView: PluginViewInfo | null = isPluginView(view)
    ? (plugins.views.find((v) => v.key === view) ?? null)
    : null
  const pluginGroup = pluginView?.scope === 'project' ? (overlayGroup?.id ?? null) : null
  const frameKey = pluginView?.type === 'webview' ? pluginView.key : null
  if (frameKey && !frames.some((f) => f.key === frameKey && f.groupId === pluginGroup))
    setFrames([...frames, { key: frameKey, groupId: pluginGroup }])

  const openOverlay = useCallback(
    (next: Overlay) => {
      hideRemote()
      setOverlay({ target: next, tab: app.activeTabId })
    },
    [app.activeTabId],
  )
  const openProject = useCallback(
    (groupId: string | null, show: ProjectTab = lastTimesTab()) => {
      const gid = groupId ?? activeGroupId
      if (gid) openOverlay({ kind: 'project', groupId: gid, show })
    },
    [activeGroupId, openOverlay],
  )
  const openTimes = useCallback(() => openOverlay({ kind: 'global', view: 'times' }), [openOverlay])
  /** Sicht schließen – der Tab zeigt wieder, was davor offen war (Terminal, Editor, Git, Browser). */
  const closeOverlay = useCallback(() => {
    hideRemote()
    setOverlay(null)
  }, [])
  /** Tab wählen; ist er schon aktiv, führt der Klick aus einer Sicht ohne Bezug zum Tab zu ihm zurück. */
  const selectTab = useCallback((id: string) => {
    hideRemote()
    setOverlay(null)
    window.stellwerk.setActiveTab(id)
  }, [])
  /** Terminal dieses Tabs zeigen, egal was davor offen war (Benachrichtigung, Browser daneben). */
  const showTerminal = useCallback((tabId: string) => {
    if (appRef.current.activeTabId !== tabId) window.stellwerk.setActiveTab(tabId)
    hideRemote()
    setOverlay(null)
    setBrowserOpen(null)
    setViews((cur) => {
      const gid = appRef.current.tabs.find((t) => t.id === tabId)?.groupId
      if (!gid || cur[gid]?.tab !== tabId) return cur
      const next = { ...cur }
      delete next[gid]
      localStorage.setItem(VIEWS_KEY, JSON.stringify(next))
      return next
    })
  }, [])
  /** Browser des Tabs geteilt neben dem Terminal zeigen. */
  const showSplit = useCallback(
    (tabId: string) => {
      showTerminal(tabId)
      setDocked((cur) => (cur.includes(tabId) ? cur : [...cur, tabId]))
    },
    [showTerminal],
  )
  /**
   * Adresse im eingebauten Browser eines Tabs öffnen (⌘-Klick, Pin): geteilt neben dem Terminal – außer der Browser
   * des Tabs füllt gerade die ganze Fläche, dann lädt sie dort.
   */
  const openBrowser = useCallback(
    (tabId: string, url: string) => {
      window.stellwerk.browserOpen(tabId, url)
      const full = browserOpenRef.current === tabId && appRef.current.activeTabId === tabId
      if (!full) showSplit(tabId)
    },
    [showSplit],
  )
  /** Geteilt (true) oder nur Browser (false). */
  const dockBrowser = useCallback(
    (tabId: string, side: boolean) => {
      if (side) return showSplit(tabId)
      setDocked((cur) => cur.filter((x) => x !== tabId))
      setBrowserOpen(tabId)
    },
    [showSplit],
  )
  /** Browser schließen: nur noch das Terminal (die Seite bleibt geladen, der Globus holt sie zurück). */
  const closeBrowser = useCallback((tabId: string) => {
    setDocked((cur) => cur.filter((x) => x !== tabId))
    setBrowserOpen((cur) => (cur === tabId ? null : cur))
  }, [])
  const startSideResize = (e: React.MouseEvent): void => {
    e.preventDefault()
    const startX = e.clientX
    const startW = sideWidth
    let w = startW
    const move = (ev: MouseEvent): void => {
      w = Math.min(window.innerWidth - 420, Math.max(MIN_SIDE, startW - (ev.clientX - startX)))
      setSideWidth(w)
    }
    const up = (): void => {
      window.removeEventListener('mousemove', move)
      window.removeEventListener('mouseup', up)
      document.body.classList.remove('resizing')
      localStorage.setItem(SIDE_WIDTH_KEY, String(Math.round(w)))
    }
    document.body.classList.add('resizing')
    window.addEventListener('mousemove', move)
    window.addEventListener('mouseup', up)
  }
  useEffect(() => {
    setWebLinkTarget((id, url) => {
      // Ausgabe eines Startprofils gehört zu keinem Tab: der Link lädt in dessen Vorschau.
      if (isRemoteId(id)) window.stellwerk.openExternal(url)
      else if (!isRunId(id)) openBrowser(id, url)
      else if (!openInPreview(id, url)) window.stellwerk.openExternal(url)
    })
    // Dev: Browser ohne ⌘-Klick öffnen (für `js:`-Dev-Hooks).
    if (import.meta.env.DEV)
      (window as unknown as { __browser: (url: string) => void }).__browser = (url) => {
        const id = appRef.current.activeTabId
        if (id) openBrowser(id, url)
      }
    return () => setWebLinkTarget(null)
  }, [openBrowser])

  const setView = useCallback(
    (v: View) => {
      const tab = app.activeTabId
      if (v === 'times' || v === 'plugins' || v === 'devices' || v === 'sync')
        return openOverlay({ kind: 'global', view: v })
      if (v === 'project') return openProject(null)
      if (isPluginView(v)) {
        if (appViews(plugins).some((x) => x.key === v)) openOverlay({ kind: 'global', view: v })
        else if (activeGroupId) openOverlay({ kind: 'plugin', groupId: activeGroupId, view: v })
        return
      }
      hideRemote()
      setOverlay(null)
      setBrowserOpen(null)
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
    [activeGroupId, app.activeTabId, openProject, openOverlay, plugins],
  )

  /** Datei aus der Git-Sicht im Editor öffnen (nur Dateien im Projektordner der Gruppe). */
  const openInEditor = useCallback(
    (abs: string) => {
      const group = app.groups.find((g) => g.id === activeGroupId)
      if (!group) return
      // Git nennt Pfade unter Windows mit `/` und teils anderer Großschreibung als der Projektordner.
      const rel = relativeTo(group.cwd, abs)
      if (!rel) return
      setView('editor')
      ensureGroup(group.id, group.cwd)
      openFile(group.id, rel, true)
    },
    [app.groups, activeGroupId, setView],
  )

  // Entfernten Tab zeigen: andere Sichten schließen und an den aktiven Tab binden.
  useEffect(() => {
    setPresenter(() => {
      setOverlay(null)
      setRemoteAt(appRef.current.activeTabId)
    })
    return () => setPresenter(null)
  }, [])
  // Zugeschaut wird nur, solange der entfernte Tab zu sehen ist (Tab-Wechsel beendet es).
  useEffect(() => {
    if (remoteShown && remoteAt !== app.activeTabId) hideRemote()
  }, [remoteShown, remoteAt, app.activeTabId])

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
      remote: view === 'remote' ? remoteShown : null,
      setView,
      openProject,
      openTimes,
      overlay: overlayView ? target : null,
      closeOverlay,
      selectTab,
      showTerminal,
      setRenamingId,
      setRenamingGroupId,
      setRenamingSectionId,
    }
  }, [
    app,
    view,
    activeGroupId,
    remoteShown,
    setView,
    openProject,
    openTimes,
    overlayView,
    target,
    closeOverlay,
    selectTab,
    showTerminal,
  ])

  // Datei:Zeile im Terminal (⌘-Klick) → Editor der Gruppe.
  const linkState = useRef({ app, setView })
  useEffect(() => {
    linkState.current = { app, setView }
  })
  useEffect(() => {
    setFileLinkTarget({
      resolve: (tabId, path) => {
        const ctx = linkContext(linkState.current.app, tabId)
        const files = ctx ? filesOf(ctx.groupId) : null
        return ctx && files ? resolveLinkPath(path, { ...ctx, home: initial.home, files }) : null
      },
      open: (tabId, rel, line, col) => {
        const { app: a, setView: show } = linkState.current
        const ctx = linkContext(a, tabId)
        if (!ctx) return
        // Links aus Hintergrund-Tabs erst zum Tab wechseln – die Editor-Sicht hängt am aktiven Tab.
        if (a.activeTabId !== tabId && a.tabs.find((t) => t.id === a.activeTabId)?.groupId !== ctx.groupId)
          window.stellwerk.setActiveTab(tabId)
        ensureGroup(ctx.groupId, ctx.root)
        show('editor')
        if (line > 0) revealLine(ctx.groupId, rel, line, '', col)
        else openFile(ctx.groupId, rel, true)
      },
    })
    return () => setFileLinkTarget(null)
  }, [initial.home])

  useEffect(() => {
    const offs = [
      window.stellwerk.onAppState((s) => {
        setHosts(s.hosts)
        setApp(s)
      }),
      window.stellwerk.onAccount(setAccount),
      window.stellwerk.onHistory(setHistory),
      window.stellwerk.onMenu((cmd) => {
        // Offene Rückfrage: wie beim Systemdialog wirken nur die Befehle fürs Eingabefeld, ⌘W bricht sie ab.
        if (dialogOpen() && !IN_DIALOG.has(cmd.type)) {
          if (cmd.type === 'close') cancelDialog()
          return
        }
        closeMenu()
        if (menuCtx.current) handleMenu(cmd, menuCtx.current)
      }),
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
      {/* `view-away`: offen ist eine Sicht ohne Bezug zum aktiven Tab – markiert ist dann ihr Eintrag, nicht der Tab. */}
      <aside className={`sidebar ${awayView ? 'view-away' : ''}`}>
        <header className="sidebar-header">
          <span className="brand">
            <BrandMark className="brand-mark" />
            stellwerk
          </span>
          {import.meta.env.DEV && <span className="dev-badge">DEV</span>}
        </header>
        <div className="sidebar-actions">
          <button
            className="sidebar-action"
            title={t('sidebar.newProjectTitle')}
            onClick={(e) => {
              // Menü unter dem Knopf: wo das Projekt liegt, entscheidet, wie es geöffnet wird.
              const r = e.currentTarget.getBoundingClientRect()
              void showMenu(
                [
                  { id: 'local', label: t('sidebar.openLocal'), icon: 'folder' },
                  { id: 'remote', label: t('sidebar.openRemote') },
                  { id: 'dev', label: t('sidebar.openDevContainer') },
                ],
                { x: r.left, y: r.bottom + 4 },
              ).then((choice) => {
                if (choice === 'local') window.stellwerk.createGroup()
                else if (choice === 'remote') window.stellwerk.createRemoteGroup()
                else if (choice === 'dev') window.stellwerk.createDevContainerGroup()
              })
            }}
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
            onSelect={selectTab}
            place={place}
            onPlace={(groupId, next) => {
              if (place?.groupId === groupId && place.place === next) closeOverlay()
              else if (isPluginView(next)) openOverlay({ kind: 'plugin', groupId, view: next })
              else openProject(groupId, next)
            }}
            runOpen={view === 'run' && target?.kind === 'run' ? target : null}
            onOpenRun={(groupId, profileId) =>
              view === 'run' &&
              target?.kind === 'run' &&
              target.groupId === groupId &&
              target.profileId === profileId
                ? closeOverlay()
                : openOverlay({ kind: 'run', groupId, profileId })
            }
          />
          <RemoteOthers />
        </div>
        <TimeEntry
          active={view === 'times'}
          onOpen={() => (view === 'times' ? closeOverlay() : openTimes())}
        />
        <RemoteEntry
          active={view === 'devices'}
          onOpen={() => (view === 'devices' ? closeOverlay() : setView('devices'))}
        />
        <SyncEntry
          active={view === 'sync'}
          onOpen={() => (view === 'sync' ? closeOverlay() : setView('sync'))}
        />
        <PluginEntries active={view} onOpen={(key) => (view === key ? closeOverlay() : setView(key))} />
        <ResumeList history={history} home={initial.home} />
        <UpdateEntry />
        <AccountPanel account={account} />
        <div className="resizer" onMouseDown={startResize} />
      </aside>
      <main className="content">
        <ContentHeader
          app={app}
          home={initial.home}
          view={view}
          onView={setView}
          away={awayView !== null}
          onClose={closeOverlay}
          overlayGroup={overlayGroup}
          projectTab={target?.kind === 'project' ? target.show : null}
          browserShown={view === 'browser' || sideOpen}
          onToggleBrowser={() => {
            const id = app.activeTabId
            if (!id) return
            if (view === 'browser' || sideOpen) closeBrowser(id)
            else showSplit(id)
          }}
          remoteTitle={remote.tabs.find((x) => x.remoteId === remoteShown)?.deviceName ?? null}
        />
        {activeTab && !awayView && (
          <PinBar tab={activeTab} openUrl={pinOpenUrl} onOpen={(url) => openBrowser(activeTab.id, url)} />
        )}
        <div className="stage">
          <div
            className={`terminals ${view === 'terminal' ? '' : 'away'}`}
            style={sideOpen ? { right: sideWidth } : undefined}
          >
            {app.tabs.map((t) => (
              <TerminalView key={t.id} id={t.id} active={t.id === app.activeTabId && view === 'terminal'} />
            ))}
            {activeGroup?.watermark && <Watermark group={activeGroup} tabId={app.activeTabId} />}
            <WatchBanner tabId={app.activeTabId} />
            <SyncBanner />
            <TerminalFooter group={activeGroup} tabs={app.tabs} tabId={app.activeTabId} home={initial.home} />
          </div>
          {sideOpen && activeTab && (
            <div className="browser-side" style={{ width: sideWidth }}>
              <div className="browser-side-grip" onMouseDown={startSideResize} />
              <BrowserView
                key={`side-${activeTab.id}`}
                tabId={activeTab.id}
                pins={activeTab.pins}
                docked
                hasPage={activeTab.id in browserUrls}
                onDock={(side) => dockBrowser(activeTab.id, side)}
                onClose={() => closeBrowser(activeTab.id)}
              />
            </div>
          )}
          <DictationOverlay />
          <ProjectFlash group={activeGroup} />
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
          {view === 'project' && overlayGroup && target?.kind === 'project' && (
            <ProjectView
              key={overlayGroup.id}
              app={app}
              group={overlayGroup}
              home={initial.home}
              visible
              tab={target.show}
            />
          )}
          {view === 'run' && overlayGroup && runProfile && (
            <RunView
              key={`${overlayGroup.id}:${runProfile.id}`}
              group={overlayGroup}
              profile={runProfile}
              tabs={app.tabs.filter((x) => x.groupId === overlayGroup.id)}
              onProfile={(profileId) => openOverlay({ kind: 'run', groupId: overlayGroup.id, profileId })}
              onSettings={() => openProject(overlayGroup.id, 'settings')}
              onSent={(tabId) => {
                showTerminal(tabId)
                requestAnimationFrame(() => focusTerm(tabId))
              }}
            />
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
          {view === 'browser' && activeTab && (
            <BrowserView
              key={activeTab.id}
              tabId={activeTab.id}
              pins={activeTab.pins}
              docked={false}
              hasPage={activeTab.id in browserUrls}
              onDock={(side) => dockBrowser(activeTab.id, side)}
              onClose={() => closeBrowser(activeTab.id)}
            />
          )}
          {view === 'times' && <AllTimesView app={app} visible onOpenProject={(gid) => openProject(gid)} />}
          {view === 'plugins' && <PluginManager />}
          {view === 'devices' && <Devices />}
          {view === 'sync' && <SyncView />}
          {view === 'remote' && remoteShown && <RemoteView key={remoteShown} remoteId={remoteShown} />}
          {pluginView?.type === 'list' && (
            <ListView key={`${pluginView.key}@${pluginGroup}`} view={pluginView} groupId={pluginGroup} />
          )}
          {pluginView?.type === 'url' && (
            <UrlView
              key={`${pluginView.key}@${pluginGroup}`}
              view={pluginView}
              groupId={pluginGroup}
              onManage={() => setView('plugins')}
            />
          )}
          {frames.map((f) => {
            const info = plugins.views.find((v) => v.key === f.key)
            if (!info || (f.groupId !== null && !app.groups.some((g) => g.id === f.groupId))) return null
            return (
              <WebviewFrame
                key={`${f.key}@${f.groupId}@${info.revision}`}
                view={info}
                groupId={f.groupId}
                visible={view === f.key && pluginGroup === f.groupId}
              />
            )
          })}
        </div>
        <StatusBar
          app={app}
          home={initial.home}
          away={awayView ? { group: overlayGroup } : null}
          onOpenView={setView}
        />
      </main>
      {picking && <LookPicker onDone={() => setPicking(false)} />}
      <PairingPrompt />
      <MenuHost />
      <DialogHost />
    </div>
  )
}

const IN_DIALOG = new Set<MenuCommand['type']>(['cut', 'copy', 'select-all', 'undo', 'redo'])

function isTextInput(el: Element | null): el is HTMLInputElement | HTMLTextAreaElement {
  return (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) && !el.closest('.xterm')
}

/**
 * Kopieren/Ausschneiden in Monaco über das Modell: mit EditContext (Standard in Monaco 0.58) hat ein div den Fokus,
 * kein textarea – `execCommand` liefe ins Leere. Ohne Auswahl gilt wie in Monaco die ganze Zeile.
 */
function editorClipboard(ed: monaco.editor.ICodeEditor, cut: boolean): void {
  const model = ed.getModel()
  const sels = ed.getSelections()
  if (!model || !sels?.length) return
  let text: string
  let ranges: monaco.IRange[]
  if (sels.every((s) => s.isEmpty())) {
    const lines = [...new Set(sels.map((s) => s.startLineNumber))].sort((a, b) => a - b)
    text = lines.map((l) => model.getLineContent(l) + model.getEOL()).join('')
    ranges = lines.map((l) =>
      l < model.getLineCount()
        ? new monaco.Range(l, 1, l + 1, 1)
        : new monaco.Range(l, 1, l, model.getLineMaxColumn(l)),
    )
  } else {
    ranges = sels.filter((s) => !s.isEmpty())
    text = ranges.map((r) => model.getValueInRange(r)).join(model.getEOL())
  }
  void navigator.clipboard.writeText(text)
  if (!cut || ed.getOption(monaco.editor.EditorOption.readOnly)) return
  ed.pushUndoStop()
  ed.executeEdits(
    'cut',
    ranges.map((range) => ({ range, text: '' })),
  )
  ed.pushUndoStop()
}

function handleMenu(cmd: MenuCommand, ctx: MenuCtx): void {
  const { app, view, groupId } = ctx
  const inEditor = view === 'editor' && groupId !== null
  const active = app.activeTabId
  /** Terminal, das zu sehen ist: beim Blick auf ein anderes Gerät dessen Tab, nicht der verdeckte eigene. */
  const shownTerm = ctx.remote ?? active
  const idx = app.tabs.findIndex((t) => t.id === active)
  const select = (i: number): void => {
    const t = app.tabs[(i + app.tabs.length) % app.tabs.length]
    if (t) ctx.selectTab(t.id)
  }
  const inMonaco = (): boolean => !!document.activeElement?.closest('.monaco-editor')
  /** Monaco-Editor mit Fokus (auch im Diff, in der Projekt-Sicht …). */
  const focusedEditor = (): monaco.editor.ICodeEditor | undefined =>
    [...monaco.editor.getEditors(), ...monaco.editor.getDiffEditors().map((d) => d.getModifiedEditor())].find(
      (e) => e.hasTextFocus(),
    )
  switch (cmd.type) {
    case 'undo':
    case 'redo': {
      const ed = focusedEditor()
      if (ed) ed.trigger('menu', cmd.type, null)
      else if (isTextInput(document.activeElement)) document.execCommand(cmd.type)
      return
    }
    case 'cut': {
      const ed = focusedEditor()
      if (ed) editorClipboard(ed, true)
      else if (isTextInput(document.activeElement)) document.execCommand('cut')
      return
    }
    case 'save-all':
    case 'command-palette':
    case 'goto-symbol':
    case 'goto-line':
    case 'go-back':
    case 'go-forward':
    case 'format':
    case 'send-to-claude':
      if (inEditor) editorCommand(groupId, cmd.type)
      return
    case 'editor-settings':
      if (!groupId) return
      if (!inEditor) ctx.setView('editor')
      editorCommand(groupId, 'settings')
      return
    case 'select-index':
      select(cmd.index === -1 ? app.tabs.length - 1 : cmd.index < app.tabs.length ? cmd.index : idx)
      return
    // In der Editor-Sicht wechseln ⌃Tab/⌘⇧[ ] die Editor-Tabs (wie VS Code) statt der Terminal-Tabs.
    case 'select-next':
      if (inEditor) editorCommand(groupId, 'next-tab')
      else select(idx + 1)
      return
    case 'select-prev':
      if (inEditor) editorCommand(groupId, 'prev-tab')
      else select(idx - 1)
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
      const ed = focusedEditor()
      if (ed) {
        editorClipboard(ed, false)
        return
      }
      if (isTextInput(document.activeElement)) {
        document.execCommand('copy')
        return
      }
      // In HTML markierter Text (Plugin-Meldungen, Listen …) geht vor; xterm markiert nicht im DOM.
      const dom = window.getSelection()
      const node = dom?.anchorNode
      const el = node instanceof Element ? node : node?.parentElement
      if (dom && !dom.isCollapsed && dom.toString() && !el?.closest('.xterm')) {
        void navigator.clipboard.writeText(dom.toString())
        return
      }
      const text = shownTerm ? selection(shownTerm) : ''
      if (text) void navigator.clipboard.writeText(text)
      return
    }
    case 'select-all':
      if (inMonaco() && groupId) editorCommand(groupId, 'select-all')
      else if (isTextInput(document.activeElement)) document.activeElement.select()
      else if (shownTerm) selectAll(shownTerm)
      return
    case 'clear':
      if ((view === 'terminal' || ctx.remote) && shownTerm) clearTerm(shownTerm)
      return
    case 'find':
      if ((view === 'terminal' || ctx.remote) && shownTerm) searchTerm(shownTerm)
      return
    case 'dictate':
      // Nie blind in den verdeckten eigenen Tab diktieren.
      if (!ctx.remote) toggleDictation(active)
      return
    case 'font-size':
      changeFontSize(cmd.delta)
      return
    case 'close':
      if (ctx.overlay || ctx.remote) ctx.closeOverlay()
      else if (view !== 'terminal' && view !== 'editor') ctx.setView('terminal')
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
    case 'workspace-symbol':
      if (!groupId) return
      if (!inEditor) ctx.setView('editor')
      editorCommand(groupId, cmd.type)
      return
    case 'split-editor':
      if (inEditor) editorCommand(groupId, 'split')
      return
    case 'open-project':
      // Aus der Menüleiste bzw. per Kürzel (ohne Gruppe) schließt derselbe Befehl die Sicht wieder.
      if (
        cmd.id === null &&
        ctx.overlay?.kind === 'project' &&
        (ctx.overlay.show === 'settings') === (cmd.tab === 'settings')
      )
        ctx.closeOverlay()
      else ctx.openProject(cmd.id, cmd.tab)
      return
    case 'show-terminal':
      ctx.showTerminal(cmd.id)
      return
    case 'open-times':
      if (view === 'times') ctx.closeOverlay()
      else ctx.openTimes()
      return
    case 'toggle-git':
      if (groupId) ctx.setView(view === 'git' ? 'terminal' : 'git')
      return
    case 'customize-bar':
      void customizeProjectBar()
      return
    case 'open-about':
      void showAbout(cmd.version)
      return
    case 'open-plugins':
      if (view === 'plugins') ctx.closeOverlay()
      else ctx.setView('plugins')
      return
    case 'open-sync':
      if (view === 'sync') ctx.closeOverlay()
      else ctx.setView('sync')
      return
    case 'open-devices':
      if (view === 'devices') ctx.closeOverlay()
      else ctx.setView('devices')
      return
    case 'toggle-panel':
      if (inEditor) editorCommand(groupId, 'toggle-panel')
      return
  }
}
