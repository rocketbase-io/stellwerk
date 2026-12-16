import { useTranslation } from 'react-i18next'
import type { GitBranch, GitOverview, GitRemoteBranch, GitWorkdir, TabState } from '@shared/types'
import { dotState, relativeTime } from '../format'
import { tabsIn, wdLabel, type Act } from './util'

interface Props {
  overview: GitOverview
  tabs: TabState[]
  wd: GitWorkdir | null
  logRef: string | null
  remotesOpen: boolean
  fetching: boolean
  fetchInfo: string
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

/** Linke Spalte: Arbeitsordner, lokale Branches, Remote-Branches. */
export function GitSide(p: Props): React.JSX.Element {
  const { overview, wd } = p
  const { t } = useTranslation('git')
  const byRemote = new Map<string, GitRemoteBranch[]>()
  for (const r of overview.remoteBranches) {
    const list = byRemote.get(r.remote) ?? []
    list.push(r)
    byRemote.set(r.remote, list)
  }
  const wdOf = (path: string | null): GitWorkdir | undefined => overview.workdirs.find((w) => w.path === path)
  const target = wd?.branch ?? null

  return (
    <div className="git-side-scroll">
      <div className="side-head">
        <span className="side-title">{t('side.workdirs')}</span>
        <span className="side-spacer" />
        <button
          className="icon-btn"
          title={t('side.newBranchOrWorktree')}
          onClick={() => p.onNewBranch(null)}
        >
          ＋
        </button>
      </div>
      {overview.workdirs.map((w) => (
        <WorkdirRow key={w.path} {...p} w={w} wdTabs={tabsIn(w.path, p.tabs)} active={w.path === wd?.path} />
      ))}

      <div className="side-head">
        <span className="side-title">{t('side.branches')}</span>
        <span className="side-badge git-plain">{overview.branches.length}</span>
      </div>
      {overview.branches.length === 0 && <div className="side-empty">{t('side.noBranches')}</div>}
      {overview.branches.map((b) => (
        <BranchRow
          key={b.name}
          b={b}
          checkedOut={wdOf(b.worktree)}
          selectedWd={wd}
          target={target}
          active={p.logRef === b.name}
          {...p}
        />
      ))}

      <div className="side-head">
        <button className="git-fold" onClick={p.onToggleRemotes}>
          <span className={`chev-icon ${p.remotesOpen ? 'open' : ''}`}>›</span>
          <span className="side-title">{t('side.remote')}</span>
        </button>
        <span className="side-badge git-plain">{overview.remoteBranches.length}</span>
        <span className="side-spacer" />
        <button className="icon-btn" title={p.fetchInfo} onClick={p.onFetch} disabled={p.fetching}>
          {p.fetching ? <span className="spinner" /> : '⟳'}
        </button>
      </div>
      {p.remotesOpen &&
        [...byRemote].map(([remote, list]) => (
          <div key={remote}>
            <div className="git-remote-name">{remote}</div>
            {list.map((r) => (
              <div
                key={r.name}
                className={`tree-row git-row ${p.logRef === r.name ? 'active' : ''}`}
                onClick={() => p.onShowLog(r.name)}
                title={`${r.name} · ${r.subject}`}
              >
                <span className="git-icon">⎇</span>
                <span className="tree-name">{r.name.slice(remote.length + 1)}</span>
                <span className="git-date">{relativeTime(r.date)}</span>
                <span className="git-row-actions">
                  {wd && (
                    <button
                      className="icon-btn"
                      title={t('side.checkoutTracking', { wd: wd.name, remote: r.name })}
                      onClick={(e) => {
                        e.stopPropagation()
                        void p.act({ type: 'switch', wd: wd.path, branch: r.name }, t('action.checkout'))
                      }}
                    >
                      ⇥
                    </button>
                  )}
                  {wd && target && (
                    <button
                      className="icon-btn"
                      title={t('side.mergeInto', { source: r.name, target })}
                      onClick={(e) => {
                        e.stopPropagation()
                        p.onMerge(r.name)
                      }}
                    >
                      ⤵
                    </button>
                  )}
                </span>
              </div>
            ))}
          </div>
        ))}
      {p.remotesOpen && overview.remoteBranches.length === 0 && (
        <div className="side-empty">
          {overview.remotes.length ? t('side.noRemoteBranches') : t('side.noRemote')}
        </div>
      )}
    </div>
  )
}

function WorkdirRow(p: Props & { w: GitWorkdir; wdTabs: TabState[]; active: boolean }): React.JSX.Element {
  const { w } = p
  const { t } = useTranslation('git')
  const canPush = !!w.branch && (w.ahead > 0 || (!w.upstream && p.overview.remotes.length > 0))
  return (
    <div
      className={`tree-row git-row git-wd ${p.active ? 'active' : ''} ${w.error ? 'git-broken' : ''}`}
      title={`${wdLabel(w)}: ${w.path}${w.error ? `\n${w.error}` : ''}`}
      onClick={() => p.onSelectWd(w.path)}
    >
      <span className={`git-icon git-kind-${w.kind}`}>{WD_ICON[w.kind]}</span>
      <span className="git-wd-text">
        <span className="tree-name">{w.name}</span>
        <span className="git-wd-branch">
          {w.branch
            ? `⎇ ${w.branch}`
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
      <span className="git-row-actions">
        {w.behind > 0 && (
          <button
            className="icon-btn"
            title={t('side.pullTitle')}
            onClick={(e) => {
              e.stopPropagation()
              void p.act({ type: 'pull', wd: w.path }, t('action.pull'))
            }}
          >
            ↓
          </button>
        )}
        {canPush && (
          <button
            className="icon-btn git-push-btn"
            title={w.upstream ? t('side.pushTo', { upstream: w.upstream }) : t('side.pushNew')}
            onClick={(e) => {
              e.stopPropagation()
              void p.act({ type: 'push', wd: w.path }, t('action.push'))
            }}
          >
            ↑
          </button>
        )}
        <button
          className="icon-btn"
          title={t('side.openTerminal')}
          onClick={(e) => {
            e.stopPropagation()
            void p.act({ type: 'open-terminal', wd: w.path }, t('action.terminal'))
          }}
        >
          ❯
        </button>
        {w.kind === 'worktree' && (
          <button
            className="icon-btn"
            title={t('side.removeWorktree')}
            onClick={(e) => {
              e.stopPropagation()
              void p.act({ type: 'remove-worktree', wd: w.path }, t('action.removeWorktree'))
            }}
          >
            ×
          </button>
        )}
      </span>
    </div>
  )
}

function BranchRow(
  p: Props & {
    b: GitBranch
    checkedOut: GitWorkdir | undefined
    selectedWd: GitWorkdir | null
    target: string | null
    active: boolean
  },
): React.JSX.Element {
  const { b, checkedOut, selectedWd } = p
  const { t } = useTranslation('git')
  const here = checkedOut && checkedOut.path === selectedWd?.path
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
  ) : p.overview.remotes.length ? (
    <span className="git-local" title={t('side.localOnlyTitle')}>
      {t('side.localOnly')}
    </span>
  ) : null
  const canPush = p.overview.remotes.length > 0 && (b.ahead > 0 || !b.upstream || b.gone)
  return (
    <div
      className={`tree-row git-row ${p.active ? 'active' : ''} ${here ? 'git-here' : ''}`}
      onClick={() => p.onShowLog(b.name)}
      title={`${b.name}${b.upstream ? ` → ${b.upstream}` : ''}\n${b.subject}${checkedOut ? `\n${t('side.checkedOutIn', { name: checkedOut.name })}` : ''}`}
    >
      <span className="git-icon">{here ? '●' : '⎇'}</span>
      <span className="tree-name">{b.name}</span>
      {checkedOut && !here && <span className="git-wt-chip">{checkedOut.name}</span>}
      {state}
      <span className="git-date">{relativeTime(b.date)}</span>
      <span className="git-row-actions">
        {selectedWd && !checkedOut && (
          <button
            className="icon-btn"
            title={t('side.checkoutIn', { name: selectedWd.name })}
            onClick={(e) => {
              e.stopPropagation()
              void p.act({ type: 'switch', wd: selectedWd.path, branch: b.name }, t('action.switch'))
            }}
          >
            ⇥
          </button>
        )}
        {selectedWd && p.target && p.target !== b.name && (
          <button
            className="icon-btn"
            title={t('side.mergeInto', { source: b.name, target: p.target })}
            onClick={(e) => {
              e.stopPropagation()
              p.onMerge(b.name)
            }}
          >
            ⤵
          </button>
        )}
        {canPush && (
          <button
            className="icon-btn git-push-btn"
            title={b.upstream && !b.gone ? t('side.pushTo', { upstream: b.upstream }) : t('side.pushNew')}
            onClick={(e) => {
              e.stopPropagation()
              void p.act({ type: 'push-branch', branch: b.name }, t('action.push'))
            }}
          >
            ↑
          </button>
        )}
        <button
          className="icon-btn"
          title={t('side.newBranchFromHere')}
          onClick={(e) => {
            e.stopPropagation()
            p.onNewBranch(b.name)
          }}
        >
          ＋
        </button>
        {!checkedOut && (
          <button
            className="icon-btn"
            title={t('side.checkoutAsWorktree')}
            onClick={(e) => {
              e.stopPropagation()
              void p.act(
                { type: 'add-worktree', branch: b.name, from: b.name, newBranch: false },
                t('action.addWorktree'),
              )
            }}
          >
            ⑂
          </button>
        )}
        {!checkedOut && (
          <button
            className="icon-btn"
            title={t('side.deleteBranch')}
            onClick={(e) => {
              e.stopPropagation()
              void p.act({ type: 'delete-branch', branch: b.name }, t('action.delete'))
            }}
          >
            ×
          </button>
        )}
      </span>
    </div>
  )
}
