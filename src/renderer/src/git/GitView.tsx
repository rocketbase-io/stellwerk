import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { samePath } from '@shared/paths'
import type { GitAction, GitOverview, GitResult, TabGroup, TabState } from '@shared/types'
import { relativeTime } from '../format'
import { ChangesPanel } from './ChangesPanel'
import { CommitsPanel } from './CommitsPanel'
import { BranchPopup } from './BranchPopup'
import {
  BlockedDialog,
  canRetry,
  MergeDialog,
  NewBranchDialog,
  TagDialog,
  type BlockedAction,
} from './dialogs'
import { popupChoices, workdirChoices } from './actions'
import { GitSide } from './GitSide'
import { errMsg, inside, lastFetch, postponed, uiState, wdLabel } from './util'

const FETCH_EVERY = 5 * 60_000

interface Props {
  group: TabGroup
  tabs: TabState[]
  activeTab: TabState | null
  visible: boolean
  onOpenFile(abs: string): void
}

type Dialog =
  | { type: 'branch'; from: string | null }
  | { type: 'merge'; source: string }
  | { type: 'tag'; target: string }
  | null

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
  // Eigener Zustand: der Merge- oder Branch-Dialog, aus dem die Aktion kam, schließt sich danach noch selbst.
  const [blocked, setBlocked] = useState<BlockedAction | null>(null)
  const [branchesOpen, setBranchesOpen] = useState(false)
  const closeBranches = useCallback(() => setBranchesOpen(false), [])
  const [, setPostponed] = useState(0)
  const [tick, setTick] = useState(0)
  const [fetching, setFetching] = useState(false)
  const [fetchError, setFetchError] = useState<string | null>(null)

  useEffect(() => {
    Object.assign(ui, { wd: wdPath, tab, logRef, sideWidth, remotesOpen })
  }, [ui, wdPath, tab, logRef, sideWidth, remotesOpen])

  // Branches und Remotes gehören zum Repo des gewählten Arbeitsordners (ein Klon hat eigene).
  const ctxWd = useRef<string | null>(wdPath)
  const loadOverview = useCallback(() => {
    window.stellwerk
      .gitOverview(group.id, ctxWd.current)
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
      if (r?.blocked && canRetry(a)) setBlocked({ action: a, label, blocked: r.blocked })
      else if (r && !r.cancelled && a.type !== 'open-terminal') setStatus({ ok: r.ok, text: r.message })
      if (r?.conflicts) setTab('changes')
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
  const wd = workdirs.find((w) => !!wdPath && samePath(w.path, wdPath)) ?? fallback
  const wdKey = wd?.path ?? null
  useEffect(() => {
    if (ctxWd.current === wdKey) return
    ctxWd.current = wdKey
    loadOverview()
  }, [wdKey, loadOverview])

  // Stand aller Branches: ändert er sich (Commit im Terminal, Fetch), lädt der Verlauf neu.
  const refSig = overview
    ? [
        wd?.head,
        ...overview.branches.map((b) => b.hash),
        ...overview.remoteBranches.map((b) => b.hash),
        ...overview.tags.map((x) => x.name),
      ].join(',')
    : ''
  const remote = !!overview?.remotes.length
  const diverged = !!wd && !!wd.upstream && wd.ahead > 0 && wd.behind > 0 && !wd.op
  const canPull = !!wd?.upstream && !wd.op
  const canPush = !!wd?.branch && remote && !wd.op
  const pushWanted = !!wd && canPush && wd.behind === 0 && (wd.ahead > 0 || !wd.upstream)

  const left =
    wd && !wd.op && !wd.conflicts && wd.branch
      ? overview?.left.find((s) => s.branch === wd.branch && !postponed.has(s.hash))
      : undefined
  const selectWd = (path: string): void => {
    setWdPath(path)
    setLogRef(null)
    // Arbeitsordner = seine Änderungen, Branch = sein Verlauf (`showLog`).
    setTab('changes')
  }
  const showLog = (ref: string): void => {
    setLogRef(ref)
    setTab('commits')
  }
  const newBranch = (from: string | null): void => setDialog({ type: 'branch', from })
  const merge = (source: string): void => setDialog({ type: 'merge', source })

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
  const fetchInfo = last ? t('view.fetchInfoLast', { time: relativeTime(last) }) : t('view.fetchInfo')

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
            fetchError={fetchError}
            onSelectWd={selectWd}
            onShowLog={showLog}
            onToggleRemotes={() => setRemotesOpen((v) => !v)}
            onFetch={() => void fetchNow(false)}
            onNewBranch={newBranch}
            onMerge={merge}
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
            {(wd.branch || wd.head) && (
              <span className="git-branch-pick">
                <button
                  className={`git-branch-btn ${branchesOpen ? 'on' : ''}`}
                  title={`${wd.branch ?? wd.head}\n${t('view.branchTitle', { wd: wd.name })} – ${t('view.switchBranch')}`}
                  aria-expanded={branchesOpen}
                  disabled={!!running}
                  onClick={() => setBranchesOpen((v) => !v)}
                >
                  <span className="git-branch-name">
                    ⎇ {wd.branch ?? t('side.detached', { hash: wd.head!.slice(0, 7) })}
                  </span>
                  <span aria-hidden="true">▾</span>
                </button>
                {branchesOpen && overview && (
                  <BranchPopup
                    overview={overview}
                    wd={wd}
                    act={act}
                    onSelectWd={selectWd}
                    onShowLog={showLog}
                    onNewBranch={newBranch}
                    onMerge={merge}
                    onClose={closeBranches}
                  />
                )}
              </span>
            )}
            {wd.branch &&
              (wd.upstream ? (
                <span className="git-dir" title={t('view.upstreamTitle', { upstream: wd.upstream })}>
                  → {wd.upstream}
                </span>
              ) : (
                remote && <span className="git-local">{t('view.notPublished')}</span>
              ))}
            {wd.op && (
              <button className="git-op-chip" onClick={() => setTab('changes')}>
                {t(`view.op.${wd.op}`)}
              </button>
            )}
            <div className="git-tabs" role="tablist">
              <button className={tab === 'changes' ? 'on' : ''} onClick={() => setTab('changes')}>
                {wd.changes ? t('view.tabChangesCount', { n: wd.changes }) : t('view.tabChanges')}
              </button>
              <button className={tab === 'commits' ? 'on' : ''} onClick={() => setTab('commits')}>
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
              className={`pill-btn ${wd.behind > 0 && wd.ahead === 0 ? 'primary' : ''}`}
              disabled={!!running || !canPull}
              onClick={() => void act({ type: 'pull', wd: wd.path }, t('action.pull'))}
              title={wd.upstream ? t('view.pullTitle', { upstream: wd.upstream }) : t('view.pullNoUpstream')}
            >
              ↓ {t('action.pull')}
              {wd.behind > 0 && <span className="git-btn-count">{wd.behind}</span>}
            </button>
            <button
              className={`pill-btn ${pushWanted ? 'primary' : ''}`}
              disabled={!!running || !canPush}
              onClick={() => void act({ type: 'push', wd: wd.path }, t('action.push'))}
              title={wd.upstream ? t('view.pushTitle', { upstream: wd.upstream }) : t('side.pushNew')}
            >
              ↑ {wd.upstream || !remote ? t('action.push') : t('view.publish')}
              {wd.ahead > 0 && <span className="git-btn-count">{wd.ahead}</span>}
            </button>
            <button
              className="pill-btn"
              title={t('side.openTerminal')}
              onClick={() => void act({ type: 'open-terminal', wd: wd.path }, t('action.terminal'))}
            >
              {t('action.terminal')}
            </button>
            {wd.kind === 'worktree' && (
              <button
                className="icon-btn"
                title={t('changes.more')}
                onClick={() =>
                  void popupChoices(
                    workdirChoices(wd, {
                      overview: overview!,
                      wd,
                      act,
                      onSelectWd: selectWd,
                      onShowLog: showLog,
                      onNewBranch: newBranch,
                      onMerge: merge,
                    }).filter((c) => c.id !== 'terminal'),
                  )
                }
              >
                ⋯
              </button>
            )}
          </header>
        )}
        {wd && diverged && wd.upstream && (
          <div className="git-sync">
            <div>
              <b>{t('view.divergedTitle', { branch: wd.branch, upstream: wd.upstream })}</b>{' '}
              {t('view.divergedDetail', { ahead: wd.ahead, behind: wd.behind })}
            </div>
            <div className="git-banner-actions">
              <button
                className="pill-btn primary"
                disabled={!!running}
                title={t('choice.syncMergeHint')}
                onClick={() => setDialog({ type: 'merge', source: wd.upstream! })}
              >
                {t('view.divergedMerge', { upstream: wd.upstream })}
              </button>
              <button
                className="pill-btn"
                disabled={!!running}
                title={t('choice.rebaseHint', { count: wd.ahead })}
                onClick={() => void act({ type: 'pull-rebase', wd: wd.path }, t('action.rebase'))}
              >
                {t('view.divergedRebase', { upstream: wd.upstream })}
              </button>
            </div>
          </div>
        )}
        {wd && left && (
          <div className="git-sync">
            <div>
              <b>{t('view.leftTitle', { branch: wd.branch, time: relativeTime(left.date) })}</b>{' '}
              {t('view.leftDetail')}
            </div>
            <div className="git-banner-actions">
              <button
                className="pill-btn primary"
                disabled={!!running}
                onClick={() =>
                  void act(
                    { type: 'stash-apply', wd: wd.path, hash: left.hash, drop: true },
                    t('action.stashApply'),
                  )
                }
              >
                {t('view.leftRestore')}
              </button>
              <button
                className="pill-btn"
                onClick={() => {
                  postponed.add(left.hash)
                  setPostponed((n) => n + 1)
                }}
              >
                {t('view.leftLater')}
              </button>
            </div>
          </div>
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
              refSig={refSig}
              onClearRef={() => setLogRef(null)}
              onNewBranch={(from) => setDialog({ type: 'branch', from })}
              onNewTag={(target) => setDialog({ type: 'tag', target })}
            />
          )
        ) : (
          <div className="git-empty">{wd?.error ?? (overview ? t('view.noWorkdir') : '')}</div>
        )}
      </section>

      {blocked && (
        <BlockedDialog
          b={blocked}
          wd={workdirs.find((w) => samePath(w.path, blocked.action.wd)) ?? null}
          canWorktree={!!overview?.main}
          act={act}
          onWorktree={selectWd}
          onClose={() => setBlocked(null)}
        />
      )}
      {dialog?.type === 'branch' && overview && (
        <NewBranchDialog
          overview={overview}
          wd={wd}
          from={dialog.from}
          act={act}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog?.type === 'tag' && wd && (
        <TagDialog
          wd={wd}
          target={dialog.target}
          taken={overview?.tags.map((x) => x.name) ?? []}
          act={act}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog?.type === 'merge' && wd && (
        <MergeDialog
          groupId={group.id}
          wd={wd}
          source={dialog.source}
          sync={dialog.source === wd.upstream}
          act={act}
          onClose={() => setDialog(null)}
        />
      )}
    </div>
  )
}
