import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { GitAction, GitOverview, GitResult, TabGroup, TabState } from '@shared/types'
import { relativeTime } from '../format'
import { ChangesPanel } from './ChangesPanel'
import { CommitsPanel } from './CommitsPanel'
import { MergeDialog, NewBranchDialog } from './dialogs'
import { GitSide } from './GitSide'
import { errMsg, inside, lastFetch, uiState, wdLabel } from './util'

const FETCH_EVERY = 5 * 60_000

interface Props {
  group: TabGroup
  tabs: TabState[]
  activeTab: TabState | null
  visible: boolean
  onOpenFile(abs: string): void
}

type Dialog = { type: 'branch'; from: string | null } | { type: 'merge'; source: string } | null

/** Git-Sicht einer Gruppe: Worktrees/Klone, Branches, Änderungen, Verlauf, Aktionen. */
export function GitView(p: Props): React.JSX.Element {
  const { group } = p
  const { t } = useTranslation('git')
  const ui = uiState(group.id)
  const [overview, setOverview] = useState<GitOverview | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [wdPath, setWdPath] = useState<string | null>(ui.wd)
  const [tab, setTab] = useState(ui.tab)
  const [logRef, setLogRef] = useState(ui.logRef)
  const [sideWidth, setSideWidth] = useState(ui.sideWidth)
  const [remotesOpen, setRemotesOpen] = useState(ui.remotesOpen)
  const [running, setRunning] = useState<string | null>(null)
  const [status, setStatus] = useState<{ ok: boolean; text: string } | null>(null)
  const [dialog, setDialog] = useState<Dialog>(null)
  const [tick, setTick] = useState(0)
  const [fetching, setFetching] = useState(false)
  const [fetchError, setFetchError] = useState<string | null>(null)

  useEffect(() => {
    Object.assign(ui, { wd: wdPath, tab, logRef, sideWidth, remotesOpen })
  }, [ui, wdPath, tab, logRef, sideWidth, remotesOpen])

  const loadOverview = useCallback(() => {
    window.stellwerk
      .gitOverview(group.id)
      .then((o) => {
        setOverview(o)
        setLoadError(null)
      })
      .catch((e: unknown) => setLoadError(errMsg(e)))
  }, [group.id])

  useEffect(() => {
    loadOverview()
    if (!p.visible) return
    const t = window.setInterval(loadOverview, 5000)
    return () => window.clearInterval(t)
  }, [loadOverview, p.visible])

  const busyRef = useRef(false)
  const act = useCallback(
    async (a: GitAction, label: string): Promise<GitResult | null> => {
      setRunning(label)
      setStatus(null)
      let r: GitResult | null
      try {
        r = await window.stellwerk.gitAction(group.id, a)
      } catch (e) {
        r = { ok: false, message: errMsg(e) }
      }
      setRunning(null)
      if (r && !r.cancelled && a.type !== 'open-terminal') setStatus({ ok: r.ok, text: r.message })
      loadOverview()
      setTick((t) => t + 1)
      return r
    },
    [group.id, loadOverview],
  )

  const fetchNow = useCallback(
    async (quiet: boolean) => {
      if (busyRef.current) return
      busyRef.current = true
      setFetching(true)
      lastFetch.set(group.id, Date.now())
      try {
        const r = await window.stellwerk.gitAction(group.id, { type: 'fetch' })
        setFetchError(r.ok ? null : r.message)
        if (!quiet) setStatus({ ok: r.ok, text: r.message })
      } catch (e) {
        setFetchError(errMsg(e))
      }
      busyRef.current = false
      setFetching(false)
      loadOverview()
      setTick((t) => t + 1)
    },
    [group.id, loadOverview],
  )

  // Im Hintergrund abrufen: beim Öffnen (wenn länger her) und alle 5 Min., solange sichtbar.
  useEffect(() => {
    if (!p.visible || !overview?.remotes.length) return
    const due = (): void => {
      if (Date.now() - (lastFetch.get(group.id) ?? 0) >= FETCH_EVERY) void fetchNow(true)
    }
    due()
    const t = window.setInterval(due, 30_000)
    return () => window.clearInterval(t)
  }, [p.visible, overview?.remotes.length, group.id, fetchNow])

  // Statusmeldung (Erfolg) verschwindet von selbst.
  useEffect(() => {
    if (!status?.ok) return
    const t = window.setTimeout(() => setStatus(null), 4000)
    return () => window.clearTimeout(t)
  }, [status])

  const workdirs = overview?.workdirs ?? []
  // Standard: Ordner des aktiven Tabs, sonst Hauptordner.
  const fallback =
    workdirs
      .filter((w) => p.activeTab && inside(w.path, p.activeTab.cwd))
      .sort((a, b) => b.path.length - a.path.length)[0] ??
    workdirs[0] ??
    null
  const wd = workdirs.find((w) => w.path === wdPath) ?? fallback

  const startResize = (e: React.MouseEvent): void => {
    e.preventDefault()
    const x0 = e.clientX
    const w0 = sideWidth
    let w = w0
    const move = (ev: MouseEvent): void => {
      w = Math.min(560, Math.max(220, w0 + ev.clientX - x0))
      setSideWidth(w)
    }
    const up = (): void => {
      window.removeEventListener('mousemove', move)
      window.removeEventListener('mouseup', up)
      document.body.classList.remove('resizing')
      localStorage.setItem('stellwerk.git.side', String(w))
    }
    document.body.classList.add('resizing')
    window.addEventListener('mousemove', move)
    window.addEventListener('mouseup', up)
  }

  const last = lastFetch.get(group.id)
  const fetchInfo = fetchError
    ? t('view.fetchFailed', { error: fetchError })
    : last
      ? t('view.fetchInfoLast', { time: relativeTime(last) })
      : t('view.fetchInfo')

  if (overview && !overview.repo && workdirs.length === 0) {
    return (
      <div className={`editor-view git-view ${p.visible ? 'visible' : ''}`}>
        <div className="git-empty">
          <div className="confirm-title">{t('view.noRepo')}</div>
          <div className="confirm-sub">{t('view.noRepoDetail', { path: group.cwd })}</div>
        </div>
      </div>
    )
  }

  return (
    <div className={`editor-view git-view ${p.visible ? 'visible' : ''}`}>
      <aside className="editor-side git-side" style={{ width: sideWidth }}>
        {overview ? (
          <GitSide
            overview={overview}
            tabs={p.tabs}
            wd={wd}
            logRef={tab === 'commits' ? logRef : null}
            remotesOpen={remotesOpen}
            fetching={fetching}
            fetchInfo={fetchInfo}
            onSelectWd={(path) => {
              setWdPath(path)
              setLogRef(null)
            }}
            onShowLog={(ref) => {
              setLogRef(ref)
              setTab('commits')
            }}
            onToggleRemotes={() => setRemotesOpen((v) => !v)}
            onFetch={() => void fetchNow(false)}
            onNewBranch={(from) => setDialog({ type: 'branch', from })}
            onMerge={(source) => setDialog({ type: 'merge', source })}
            act={act}
          />
        ) : (
          <div className="side-empty">{loadError ?? t('view.loading')}</div>
        )}
        <div className="col-resizer" onMouseDown={startResize} />
      </aside>

      <section className="git-main">
        {wd && (
          <header className="git-head">
            <span className="git-head-name" title={wd.path}>
              {wd.name}
            </span>
            <span className="git-dir">{wdLabel(wd)}</span>
            {wd.branch && <span className="crumb branch">⎇ {wd.branch}</span>}
            {wd.upstream && <span className="git-dir">→ {wd.upstream}</span>}
            {wd.ahead > 0 && <span className="git-ahead">↑{wd.ahead}</span>}
            {wd.behind > 0 && <span className="git-behind">↓{wd.behind}</span>}
            <div className="git-tabs" role="tablist">
              <button className={tab === 'changes' ? 'on' : ''} onClick={() => setTab('changes')}>
                {wd.changes ? t('view.tabChangesCount', { n: wd.changes }) : t('view.tabChanges')}
              </button>
              <button
                className={tab === 'commits' ? 'on' : ''}
                onClick={() => {
                  setTab('commits')
                }}
              >
                {t('view.tabCommits')}
              </button>
            </div>
            <span className="side-spacer" />
            {running && (
              <span className="git-running">
                <span className="spinner" /> {running} …
              </span>
            )}
            <button
              className="pill-btn"
              disabled={!!running || !wd.upstream}
              onClick={() => void act({ type: 'pull', wd: wd.path }, t('action.pull'))}
              title={t('side.pullTitle')}
            >
              ↓ Pull
            </button>
            <button
              className={`pill-btn ${wd.ahead > 0 || (!wd.upstream && wd.branch) ? 'primary' : ''}`}
              disabled={!!running || !wd.branch || !overview?.remotes.length}
              onClick={() => void act({ type: 'push', wd: wd.path }, t('action.push'))}
              title={wd.upstream ? t('side.pushTo', { upstream: wd.upstream }) : t('side.pushNew')}
            >
              ↑ Push
            </button>
          </header>
        )}
        {status && (
          <div className={`git-status ${status.ok ? 'ok' : 'error'}`}>
            <span>{status.text}</span>
            <button className="icon-btn" onClick={() => setStatus(null)} title={t('view.close')}>
              ×
            </button>
          </div>
        )}
        {wd && !wd.error ? (
          tab === 'changes' ? (
            <ChangesPanel
              key={wd.path}
              groupId={group.id}
              wd={wd}
              visible={p.visible}
              tick={tick}
              act={act}
              onOpenFile={p.onOpenFile}
            />
          ) : (
            <CommitsPanel
              key={`${wd.path}|${logRef ?? ''}`}
              groupId={group.id}
              wd={wd}
              logRef={logRef}
              remotes={overview?.remotes ?? []}
              visible={p.visible}
              tick={tick}
              onClearRef={() => setLogRef(null)}
            />
          )
        ) : (
          <div className="git-empty">{wd?.error ?? (overview ? t('view.noWorkdir') : '')}</div>
        )}
      </section>

      {dialog?.type === 'branch' && overview && (
        <NewBranchDialog
          overview={overview}
          wd={wd}
          from={dialog.from}
          act={act}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog?.type === 'merge' && wd && (
        <MergeDialog
          groupId={group.id}
          wd={wd}
          source={dialog.source}
          act={act}
          onClose={() => setDialog(null)}
        />
      )}
    </div>
  )
}
