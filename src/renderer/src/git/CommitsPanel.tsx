import { useCallback, useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { layoutGraph, type GraphRow } from '@shared/gitgraph'
import { locale } from '@shared/i18n'
import type { GitCommit, GitCommitDetail, GitDiffSpec, GitWorkdir } from '@shared/types'
import { relativeTime } from '../format'
import { DiffPane } from './DiffPane'
import { errMsg, splitPath } from './util'
import { showMenu } from '../menu/store'

interface Props {
  groupId: string
  wd: GitWorkdir
  /** Nur dieser Branch (mit seinem Upstream); sonst alle lokalen Branches. */
  logRef: string | null
  visible: boolean
  /** Ändert sich nach eigenen Aktionen. */
  tick: number
  /** Stand aller Branches – ändert er sich (z. B. Commit im Terminal), wird neu geladen. */
  refSig: string
  remotes: string[]
  onClearRef(): void
  onNewBranch(from: string): void
  onNewTag(target: string): void
}

const PAGE = 200
const LANE = 14
const ROW = 28
const PAD = 10
/** Mehr Spuren nebeneinander zeigt der Graph nicht – der Rest wird abgeschnitten. */
const MAX_LANES = 12
const REMOTES_KEY = 'stellwerk.git.logRemotes'

const x = (lane: number): number => PAD + lane * LANE

/** Die Linien einer Zeile: durchlaufende Spuren, die Linie zum Punkt und die Bögen zu den Eltern. */
function GraphCell({
  row,
  width,
  hollow,
}: {
  row: GraphRow
  width: number
  hollow: boolean
}): React.JSX.Element {
  const mid = ROW / 2
  const cx = x(row.col)
  return (
    <svg className="git-graph-cell" width={width} height={ROW} aria-hidden>
      {row.through.map((l) => (
        <line
          key={`t${l.lane}`}
          className={`git-lane-${l.color}`}
          x1={x(l.lane)}
          y1={0}
          x2={x(l.lane)}
          y2={ROW}
        />
      ))}
      {row.top && <line className={`git-lane-${row.color}`} x1={cx} y1={0} x2={cx} y2={mid} />}
      {row.joins.map((l) => (
        <path
          key={`j${l.lane}`}
          className={`git-lane-${l.color}`}
          d={`M ${x(l.lane)} 0 C ${x(l.lane)} ${mid}, ${cx} 0, ${cx} ${mid}`}
        />
      ))}
      {row.out.map((l) =>
        l.lane === row.col ? (
          <line key={`o${l.lane}`} className={`git-lane-${l.color}`} x1={cx} y1={mid} x2={cx} y2={ROW} />
        ) : (
          <path
            key={`o${l.lane}`}
            className={`git-lane-${l.color}`}
            d={`M ${cx} ${mid} C ${cx} ${ROW}, ${x(l.lane)} ${mid}, ${x(l.lane)} ${ROW}`}
          />
        ),
      )}
      <circle className={`git-dot git-lane-${row.color} ${hollow ? 'hollow' : ''}`} cx={cx} cy={mid} r={4} />
    </svg>
  )
}

/** Verlauf als Graph: Linien je Branch, Abzweige und Merges; unten Nachricht, Dateien und Diff des gewählten Commits. */
export function CommitsPanel(p: Props): React.JSX.Element {
  const { groupId, wd } = p
  const { t } = useTranslation('git')
  const [commits, setCommits] = useState<GitCommit[]>([])
  const [more, setMore] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [withRemotes, setWithRemotes] = useState(() => localStorage.getItem(REMOTES_KEY) === '1')
  const [sel, setSel] = useState<string | null>(null)
  const [loaded, setLoaded] = useState<{ hash: string; detail: GitCommitDetail } | null>(null)
  const [file, setFile] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)
  const [limit, setLimit] = useState(PAGE)
  const [search, setSearch] = useState('')
  // Erst suchen, wenn kurz nichts mehr getippt wurde.
  const [query, setQuery] = useState('')
  useEffect(() => {
    const id = window.setTimeout(() => setQuery(search.trim()), 250)
    return () => window.clearTimeout(id)
  }, [search])

  const load = useCallback(() => {
    window.stellwerk
      .gitLog(groupId, wd.path, { ref: p.logRef, remotes: withRemotes, limit, query })
      .then((r) => {
        setCommits(r.commits)
        setMore(r.more)
        setError(null)
      })
      .catch((e: unknown) => setError(errMsg(e)))
      .finally(() => setLoading(false))
  }, [groupId, wd.path, p.logRef, withRemotes, limit, query])

  useEffect(() => {
    load()
  }, [load, p.tick, p.refSig])

  useEffect(() => {
    if (!sel) return
    let off = false
    window.stellwerk
      .gitCommitDetail(groupId, wd.path, sel)
      .then((detail) => {
        if (!off) setLoaded({ hash: sel, detail })
      })
      .catch((e: unknown) => !off && setError(errMsg(e)))
    return () => {
      off = true
    }
  }, [groupId, wd.path, sel])

  // Suchtreffer sind eine Liste ohne Zusammenhang – dort gibt es keine Linien.
  const rows = useMemo(() => (query ? [] : layoutGraph(commits)), [commits, query])
  const lanes = Math.min(MAX_LANES, Math.max(1, ...rows.map((r) => r.lanes)))
  const graphWidth = PAD * 2 + (lanes - 1) * LANE
  const selected = commits.find((c) => c.hash === sel) ?? null
  const detail = loaded && loaded.hash === sel ? loaded.detail : null
  const files = detail?.files ?? []
  const current = files.find((f) => f.path === file) ?? files[0] ?? null
  const spec: GitDiffSpec | null =
    sel && current
      ? {
          source: 'commit',
          wd: wd.path,
          hash: sel,
          path: current.path,
          origPath: current.origPath,
          kind: current.kind,
        }
      : null
  const unpushed = commits.filter((c) => !c.pushed).length
  const isRemote = (r: string): boolean => p.remotes.some((n) => r.startsWith(`${n}/`))

  const copy = (hash: string): void => {
    void navigator.clipboard.writeText(hash)
    setCopied(true)
    window.setTimeout(() => setCopied(false), 1500)
  }

  const menu = async (c: GitCommit): Promise<void> => {
    const id = await showMenu([
      { id: 'copy', label: t('commits.copyHash', { hash: c.short }), icon: 'copy' },
      { separator: true },
      { id: 'branch', label: t('commits.branchFromHere'), icon: 'branch' },
      { id: 'tag', label: t('commits.tagHere'), icon: 'tag' },
    ])
    if (id === 'copy') copy(c.hash)
    else if (id === 'branch') p.onNewBranch(c.hash)
    else if (id === 'tag') p.onNewTag(c.hash)
  }

  return (
    <div className="git-history">
      <div className="git-history-bar">
        <span className="side-title">
          {p.logRef ? t('commits.historyOf', { ref: p.logRef }) : t('commits.historyAll')}
        </span>
        {p.logRef ? (
          <button className="pill-btn" onClick={p.onClearRef}>
            {t('commits.showAll')}
          </button>
        ) : (
          <button
            className={`pill-btn ${withRemotes ? 'on' : ''}`}
            title={t('commits.withRemotesTitle')}
            onClick={() => {
              localStorage.setItem(REMOTES_KEY, withRemotes ? '0' : '1')
              setWithRemotes(!withRemotes)
            }}
          >
            {t('commits.withRemotes')}
          </button>
        )}
        <input
          className="search-input git-log-search"
          value={search}
          spellCheck={false}
          placeholder={t('commits.search')}
          onChange={(e) => setSearch(e.target.value)}
          onKeyDown={(e) => e.key === 'Escape' && setSearch('')}
        />
        {query && <span className="git-dir">{t('commits.hits', { count: commits.length })}</span>}
        <span className="side-spacer" />
        <span className="git-legend">
          <svg width={12} height={12} aria-hidden>
            <circle className="git-dot git-lane-0" cx={6} cy={6} r={4} />
          </svg>
          {t('commits.legendPushed')}
          <svg width={12} height={12} aria-hidden>
            <circle className="git-dot git-lane-0 hollow" cx={6} cy={6} r={4} />
          </svg>
          {unpushed > 0 ? t('commits.legendUnpushedCount', { count: unpushed }) : t('commits.legendUnpushed')}
        </span>
      </div>
      <div className="git-graph">
        {error && <div className="side-empty git-error">{error}</div>}
        {!error && !loading && commits.length === 0 && (
          <div className="side-empty">{query ? t('commits.noHits', { query }) : t('commits.none')}</div>
        )}
        {commits.map((c, i) => (
          <div
            key={c.hash}
            className={`git-graph-row ${sel === c.hash ? 'active' : ''} ${c.pushed ? '' : 'unpushed'}`}
            onClick={() => {
              setSel(sel === c.hash ? null : c.hash)
              setFile(null)
            }}
            onContextMenu={(e) => {
              e.preventDefault()
              void menu(c)
            }}
            title={`${c.hash}\n${c.author} · ${new Date(c.date).toLocaleString(locale())}${c.pushed ? '' : `\n${t('commits.notPushedYet')}`}`}
          >
            {rows[i] ? (
              <GraphCell row={rows[i]} width={graphWidth} hollow={!c.pushed} />
            ) : (
              <svg className="git-graph-cell" width={PAD * 2} height={ROW} aria-hidden>
                <circle
                  className={`git-dot git-lane-0 ${c.pushed ? '' : 'hollow'}`}
                  cx={PAD}
                  cy={ROW / 2}
                  r={4}
                />
              </svg>
            )}
            <span className="git-graph-subject">
              {c.refs.map((r) => (
                <span
                  key={r}
                  className={`git-ref ${isRemote(r) ? 'remote' : ''} ${c.head && r === wd.branch ? 'head' : ''}`}
                  title={
                    c.head && r === wd.branch
                      ? t('commits.refHead', { name: wd.name })
                      : isRemote(r)
                        ? t('commits.refRemote')
                        : t('commits.refLocal')
                  }
                >
                  {r}
                </span>
              ))}
              {c.head && !wd.branch && <span className="git-ref head">HEAD</span>}
              {c.tags.map((tag) => (
                <span key={tag} className="git-ref tag" title={t('commits.refTag')}>
                  {tag}
                </span>
              ))}
              <span className={c.parents.length > 1 ? 'git-merge-subject' : ''}>{c.subject}</span>
            </span>
            <span className="git-graph-author">{c.author}</span>
            <span className="git-graph-date">{relativeTime(c.date)}</span>
          </div>
        ))}
        {more && limit < 2000 && (
          <button className="pill-btn git-more" onClick={() => setLimit((n) => n + PAGE)}>
            {t('commits.loadOlder')}
          </button>
        )}
      </div>
      {selected && (
        <div className="git-split git-commit-detail">
          <div className="git-list-col">
            <div className="git-detail-head">
              <div className="git-detail-message">{detail?.message || selected.subject}</div>
              <div className="git-detail-meta">
                {selected.author} · {new Date(selected.date).toLocaleString(locale())}
              </div>
              <div className="git-detail-meta">
                <span className="git-detail-hash">{selected.short}</span>
                <button className="git-text-btn" onClick={() => copy(selected.hash)}>
                  {copied ? t('commits.copied') : t('commits.copy')}
                </button>
                {!selected.pushed && <span className="git-ahead">{t('commits.notPushed')}</span>}
                <button className="git-text-btn" onClick={() => p.onNewBranch(selected.hash)}>
                  {t('commits.branchFromHere')}
                </button>
                <button className="git-text-btn" onClick={() => p.onNewTag(selected.hash)}>
                  {t('commits.tagHere')}
                </button>
                <span className="side-spacer" />
                <button className="git-text-btn" onClick={() => setSel(null)}>
                  {t('view.close')}
                </button>
              </div>
            </div>
            <div className="side-head git-section-head">
              <span className="side-title">{t('commits.files')}</span>
              <span className="side-badge git-plain">{files.length}</span>
              {selected.parents.length > 1 && <span className="git-dir">{t('commits.mergeFilesNote')}</span>}
            </div>
            <div className="git-files">
              {files.map((f) => {
                const { name, dir } = splitPath(f.path)
                return (
                  <div
                    key={f.path}
                    className={`tree-row git-row mark-${f.kind} ${f.path === current?.path ? 'active' : ''}`}
                    onClick={() => setFile(f.path)}
                    title={f.origPath ? `${f.origPath} → ${f.path}` : f.path}
                  >
                    <span className="tree-mark">{f.kind}</span>
                    <span className="tree-name">
                      {name}
                      {dir && <span className="git-dir"> {dir}</span>}
                    </span>
                  </div>
                )
              })}
            </div>
          </div>
          <DiffPane groupId={groupId} spec={spec} reloadKey={0} visible={p.visible} />
        </div>
      )}
    </div>
  )
}
