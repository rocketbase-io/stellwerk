import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { GitBranch, GitOverview, GitRemoteBranch, GitWorkdir, TabState } from '@shared/types'
import { dotState, relativeTime } from '../format'
import {
  branchChoices,
  popupChoices,
  remoteChoices,
  tagChoices,
  workdirChoices,
  type ChoiceDeps,
} from './actions'
import { tabsIn, wdLabel, type Act } from './util'

interface Props {
  overview: GitOverview
  tabs: TabState[]
  wd: GitWorkdir | null
  logRef: string | null
  remotesOpen: boolean
  fetching: boolean
  fetchInfo: string
  fetchError: string | null
  onSelectWd(path: string): void
  onShowLog(ref: string): void
  onToggleRemotes(): void
  onFetch(): void
  onNewBranch(from: string | null): void
  onMerge(source: string): void
  act: Act
}

const WD_ICON: Record<GitWorkdir['kind'], string> = { main: '◆', worktree: '⑂', clone: '⧉' }

function Counts({ ahead, behind }: { ahead: number; behind: number }): React.JSX.Element | null {
  const { t } = useTranslation('git')
  if (!ahead && !behind) return null
  return (
    <span className="git-counts">
      {ahead > 0 && (
        <span className="git-ahead" title={t('side.aheadTitle', { count: ahead })}>
          ↑{ahead}
        </span>
      )}
      {behind > 0 && (
        <span className="git-behind" title={t('side.behindTitle', { count: behind })}>
          ↓{behind}
        </span>
      )}
    </span>
  )
}

function ClaudeDots({ tabs }: { tabs: TabState[] }): React.JSX.Element | null {
  const withClaude = tabs.filter((t) => t.claude)
  if (withClaude.length === 0) return null
  return (
    <span className="git-dots">
      {withClaude.map((t) => (
        <span
          key={t.id}
          className={`dot dot-${dotState(t)}`}
          title={`${t.customName ?? t.claude?.name ?? 'Claude'}: ${t.claude?.status}`}
        />
      ))}
    </span>
  )
}

/** Linke Spalte: Arbeitsordner, lokale Branches, Remote-Branches. Ein Klick auf einen Branch zeigt, was geht. */
export function GitSide(p: Props): React.JSX.Element {
  const { overview, wd } = p
  const { t } = useTranslation('git')
  const [tagsOpen, setTagsOpen] = useState(false)
  const byRemote = new Map<string, GitRemoteBranch[]>()
  for (const r of overview.remoteBranches) {
    const list = byRemote.get(r.remote) ?? []
    list.push(r)
    byRemote.set(r.remote, list)
  }
  const wdOf = (path: string | null): GitWorkdir | undefined => overview.workdirs.find((w) => w.path === path)
  const deps: ChoiceDeps = {
    overview,
    wd,
    act: p.act,
    onSelectWd: p.onSelectWd,
    onShowLog: p.onShowLog,
    onNewBranch: p.onNewBranch,
    onMerge: p.onMerge,
  }

  return (
    <div className="git-side-scroll">
      <div className="side-head">
        <span className="side-title">{t('side.workdirs')}</span>
        <span className="side-spacer" />
      </div>
      {overview.workdirs.map((w) => (
        <WorkdirRow
          key={w.path}
          w={w}
          wdTabs={tabsIn(w.path, p.tabs)}
          active={w.path === wd?.path}
          onSelect={() => p.onSelectWd(w.path)}
          onMenu={() => void popupChoices(workdirChoices(w, deps))}
        />
      ))}

      <div className="side-head">
        <span className="side-title">{t('side.branches')}</span>
        <span className="side-badge git-plain">{overview.branches.length}</span>
        <span className="side-spacer" />
        <button className="git-text-btn" onClick={() => p.onNewBranch(null)}>
          {t('side.newBranch')}
        </button>
      </div>
      {overview.branches.length === 0 && <div className="side-empty">{t('side.noBranches')}</div>}
      {overview.branches.map((b) => {
        const choices = branchChoices(b, deps)
        return (
          <div key={b.name}>
            <BranchRow
              b={b}
              checkedOut={wdOf(b.worktree)}
              here={!!b.worktree && b.worktree === wd?.path}
              hasRemote={overview.remotes.length > 0}
              shown={p.logRef === b.name}
              onClick={() => p.onShowLog(b.name)}
              onMenu={() => void popupChoices(choices)}
            />
          </div>
        )
      })}

      <div className="side-head">
        <button className="git-fold" onClick={p.onToggleRemotes}>
          <span className={`chev-icon ${p.remotesOpen ? 'open' : ''}`}>›</span>
          <span className="side-title">{t('side.remote')}</span>
        </button>
        <span className="side-badge git-plain">{overview.remoteBranches.length}</span>
        <span className="side-spacer" />
        {overview.remotes.length > 0 && (
          <button className="git-text-btn" title={p.fetchInfo} onClick={p.onFetch} disabled={p.fetching}>
            {p.fetching ? <span className="spinner" /> : t('side.fetch')}
          </button>
        )}
      </div>
      {p.fetchError && (
        <div className="git-side-note git-bad-text" title={p.fetchError}>
          {t('side.fetchFailed')}
        </div>
      )}
      {p.remotesOpen &&
        [...byRemote].map(([remote, list]) => (
          <div key={remote}>
            <div className="git-remote-name">{remote}</div>
            {list.map((r) => {
              const choices = remoteChoices(r, deps)
              return (
                <div key={r.name}>
                  <div
                    className={`tree-row git-row ${p.logRef === r.name ? 'git-shown' : ''}`}
                    onClick={() => p.onShowLog(r.name)}
                    onContextMenu={(e) => {
                      e.preventDefault()
                      void popupChoices(choices)
                    }}
                  >
                    <span className="git-icon">⎇</span>
                    <span className="tree-name">{r.name.slice(remote.length + 1)}</span>
                    <span className="git-date">{relativeTime(r.date)}</span>
                  </div>
                </div>
              )
            })}
          </div>
        ))}
      {p.remotesOpen && overview.remoteBranches.length === 0 && (
        <div className="side-empty">
          {overview.remotes.length ? t('side.noRemoteBranches') : t('side.noRemote')}
        </div>
      )}

      {overview.tags.length > 0 && (
        <div className="side-head">
          <button className="git-fold" onClick={() => setTagsOpen((v) => !v)}>
            <span className={`chev-icon ${tagsOpen ? 'open' : ''}`}>›</span>
            <span className="side-title">{t('side.tags')}</span>
          </button>
          <span className="side-badge git-plain">{overview.tags.length}</span>
        </div>
      )}
      {tagsOpen &&
        overview.tags.map((tag) => {
          const choices = tagChoices(tag, deps)
          return (
            <div key={tag.name}>
              <div
                className={`tree-row git-row ${p.logRef === tag.name ? 'git-shown' : ''}`}
                onClick={() => p.onShowLog(tag.name)}
                onContextMenu={(e) => {
                  e.preventDefault()
                  void popupChoices(choices)
                }}
              >
                <span className="git-icon">◇</span>
                <span className="tree-name">{tag.name}</span>
                <span className="git-date">{relativeTime(tag.date)}</span>
              </div>
            </div>
          )
        })}
    </div>
  )
}

function WorkdirRow(p: {
  w: GitWorkdir
  wdTabs: TabState[]
  active: boolean
  onSelect(): void
  onMenu(): void
}): React.JSX.Element {
  const { w } = p
  const { t } = useTranslation('git')
  return (
    <div
      className={`tree-row git-row git-wd ${p.active ? 'active' : ''} ${w.error ? 'git-broken' : ''}`}
      title={`${wdLabel(w)}: ${w.path}${w.error ? `\n${w.error}` : ''}`}
      onClick={p.onSelect}
      onContextMenu={(e) => {
        e.preventDefault()
        p.onMenu()
      }}
    >
      <span className={`git-icon git-kind-${w.kind}`}>{WD_ICON[w.kind]}</span>
      <span className="git-wd-text">
        <span className="tree-name">
          {w.name} <span className="git-dir">{wdLabel(w)}</span>
        </span>
        <span className="git-wd-branch">
          {w.branch
            ? `⎇ ${w.branch}`
            : w.op === 'rebase'
              ? t('side.rebasing')
              : w.head
                ? t('side.detached', { hash: w.head.slice(0, 7) })
                : w.error
                  ? w.error
                  : '—'}
        </span>
      </span>
      <ClaudeDots tabs={p.wdTabs} />
      {w.conflicts > 0 && (
        <span className="git-conflicts" title={t('side.conflicts', { count: w.conflicts })}>
          ⚠{w.conflicts}
        </span>
      )}
      {w.changes > 0 && (
        <span className="git-changed" title={t('side.changedFiles', { count: w.changes })}>
          ✎{w.changes}
        </span>
      )}
      <Counts ahead={w.ahead} behind={w.behind} />
    </div>
  )
}

function BranchRow(p: {
  b: GitBranch
  checkedOut: GitWorkdir | undefined
  here: boolean
  hasRemote: boolean
  /** Der Verlauf zeigt gerade nur diesen Branch. */
  shown: boolean
  onClick(): void
  onMenu(): void
}): React.JSX.Element {
  const { b, checkedOut, here } = p
  const { t } = useTranslation('git')
  const state = b.upstream ? (
    b.gone ? (
      <span className="git-gone" title={t('side.upstreamGoneTitle', { upstream: b.upstream })}>
        {t('side.upstreamGone')}
      </span>
    ) : (
      <Counts ahead={b.ahead} behind={b.behind} />
    )
  ) : b.unpushed ? (
    <span className="git-ahead" title={t('side.noUpstream', { count: b.unpushed })}>
      ↑{b.unpushed}
    </span>
  ) : p.hasRemote ? (
    <span className="git-local" title={t('side.localOnlyTitle')}>
      {t('side.localOnly')}
    </span>
  ) : null
  return (
    <div
      className={`tree-row git-row ${here ? 'git-here' : ''} ${p.shown ? 'git-shown' : ''}`}
      onClick={p.onClick}
      onContextMenu={(e) => {
        e.preventDefault()
        p.onMenu()
      }}
    >
      <span className="git-icon">{here ? '●' : '⎇'}</span>
      <span className="tree-name">{b.name}</span>
      {here && <span className="git-here-chip">{t('side.current')}</span>}
      {checkedOut && !here && (
        <span className="git-wt-chip" title={t('side.checkedOutIn', { name: checkedOut.name })}>
          {checkedOut.name}
        </span>
      )}
      {state}
      <span className="git-date">{relativeTime(b.date)}</span>
    </div>
  )
}
