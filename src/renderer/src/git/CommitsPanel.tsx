import { useCallback, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { locale } from '@shared/i18n'
import type { GitChange, GitCommit, GitDiffSpec, GitWorkdir } from '@shared/types'
import { relativeTime } from '../format'
import { DiffPane } from './DiffPane'
import { errMsg, splitPath } from './util'

interface Props {
  groupId: string
  wd: GitWorkdir
  /** Branch/Ref, dessen Verlauf gezeigt wird (sonst HEAD des Arbeitsordners). */
  logRef: string | null
  visible: boolean
  tick: number
  remotes: string[]
  onClearRef(): void
}

/** Verlauf eines Branches: Commits (nicht gepushte markiert), Dateien des gewählten Commits, Diff. */
export function CommitsPanel(p: Props): React.JSX.Element {
  const { groupId, wd } = p
  const { t } = useTranslation('git')
  const ref = p.logRef ?? 'HEAD'
  const [commits, setCommits] = useState<GitCommit[]>([])
  const [more, setMore] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [sel, setSel] = useState<string | null>(null)
  const [loaded, setLoaded] = useState<{ hash: string; files: GitChange[] } | null>(null)
  const [file, setFile] = useState<string | null>(null)

  const load = useCallback(
    (skip: number) => {
      window.stellwerk
        .gitLog(groupId, wd.path, ref, skip)
        .then((list) => {
          setCommits((old) => (skip ? [...old, ...list] : list))
          setMore(list.length >= 100)
          setError(null)
        })
        .catch((e: unknown) => setError(errMsg(e)))
    },
    [groupId, wd.path, ref],
  )

  useEffect(() => {
    load(0)
  }, [load, p.tick])
  useEffect(() => {
    if (!sel) return
    let off = false
    window.stellwerk
      .gitCommitFiles(groupId, wd.path, sel)
      .then((f) => {
        if (!off) setLoaded({ hash: sel, files: f })
      })
      .catch((e: unknown) => !off && setError(errMsg(e)))
    return () => {
      off = true
    }
  }, [groupId, wd.path, sel])

  const files = loaded && loaded.hash === sel ? loaded.files : []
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

  return (
    <div className="git-split">
      <div className="git-list-col">
        <div className="side-head">
          <span className="side-title">{t('commits.history', { ref: p.logRef ?? wd.branch ?? 'HEAD' })}</span>
          {unpushed > 0 && (
            <span className="side-badge" title={t('commits.unpushedTitle')}>
              ↑{unpushed}
            </span>
          )}
          <span className="side-spacer" />
          {p.logRef && (
            <button
              className="icon-btn"
              title={t('commits.backTo', { branch: wd.branch ?? 'HEAD', name: wd.name })}
              onClick={p.onClearRef}
            >
              ×
            </button>
          )}
        </div>
        <div className="git-commits">
          {error && <div className="side-empty git-error">{error}</div>}
          {!error && commits.length === 0 && <div className="side-empty">{t('commits.none')}</div>}
          {commits.map((c) => (
            <div
              key={c.hash}
              className={`git-commit ${sel === c.hash ? 'active' : ''} ${c.pushed ? '' : 'unpushed'}`}
              onClick={() => setSel(sel === c.hash ? null : c.hash)}
              title={`${c.hash}\n${c.author} · ${new Date(c.date).toLocaleString(locale())}${c.pushed ? '' : `\n${t('commits.notPushedYet')}`}`}
            >
              <span className={`git-node ${c.parents.length > 1 ? 'merge' : ''}`} />
              <span className="git-commit-main">
                <span className="git-commit-subject">
                  {c.refs.map((r) => (
                    <span
                      key={r}
                      className={`git-ref ${p.remotes.some((x) => r.startsWith(`${x}/`)) ? 'remote' : ''}`}
                    >
                      {r}
                    </span>
                  ))}
                  {c.subject}
                </span>
                <span className="git-commit-meta">
                  {c.short} · {c.author} · {relativeTime(c.date)}
                  {!c.pushed && <span className="git-ahead"> · {t('commits.notPushed')}</span>}
                </span>
              </span>
            </div>
          ))}
          {more && (
            <button className="pill-btn git-more" onClick={() => load(commits.length)}>
              {t('commits.loadOlder')}
            </button>
          )}
        </div>
        {sel && (
          <div className="git-commit-files">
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
        )}
      </div>
      <DiffPane groupId={groupId} spec={spec} reloadKey={0} visible={p.visible} />
    </div>
  )
}
