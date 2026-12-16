import { useCallback, useEffect, useRef, useState } from 'react'
import { Trans, useTranslation } from 'react-i18next'
import type { GitChange, GitChanges, GitDiffSpec, GitWorkdir } from '@shared/types'
import { DiffPane } from './DiffPane'
import { changeRows, drafts, errMsg, splitPath, type Act } from './util'

interface Props {
  groupId: string
  wd: GitWorkdir
  visible: boolean
  tick: number
  act: Act
  onOpenFile(abs: string): void
}

type Area = GitChange['area']
const SECTIONS = ['conflict', 'staged', 'unstaged', 'untracked'] as const satisfies readonly Area[]
// Schlüssel unter `changes.kind`; Texte erst beim Rendern übersetzen.
const KIND_KEY = { M: 'M', A: 'A', D: 'D', R: 'R', C: 'C', T: 'T', U: 'U', '!': 'conflict' } as const
const kindKey = (k: string): (typeof KIND_KEY)[keyof typeof KIND_KEY] | null =>
  k in KIND_KEY ? KIND_KEY[k as keyof typeof KIND_KEY] : null

const keyOf = (c: { path: string; area: Area }): string => `${c.area}:${c.path}`

type ViewMode = 'tree' | 'flat'
const VIEW_KEY = 'stellwerk.git.changesView'
const INDENT = 12

/** Offene Änderungen eines Arbeitsordners: Liste links (stagen, verwerfen, Konflikte), Diff rechts, Commit unten. */
export function ChangesPanel(p: Props): React.JSX.Element {
  const { groupId, wd, act } = p
  const { t } = useTranslation('git')
  const [data, setData] = useState<GitChanges | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [sel, setSel] = useState<string | null>(null)
  const [msg, setMsg] = useState(() => drafts.get(wd.path) ?? '')
  const [reload, setReload] = useState(0)
  const [mode, setMode] = useState<ViewMode>(() =>
    localStorage.getItem(VIEW_KEY) === 'flat' ? 'flat' : 'tree',
  )
  // Zugeklappte Ordner je Bereich (`area:pfad`).
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set())
  const lastSig = useRef('')

  const load = useCallback(() => {
    window.stellwerk
      .gitChanges(groupId, wd.path)
      .then((d) => {
        // Diff neu laden, wenn sich die Liste geändert hat (z. B. nach Stagen oder neuen Dateien).
        const sig = JSON.stringify(d.changes)
        if (sig !== lastSig.current) {
          lastSig.current = sig
          setReload((r) => r + 1)
        }
        setData(d)
        setError(null)
      })
      .catch((e: unknown) => setError(errMsg(e)))
  }, [groupId, wd.path])

  useEffect(() => {
    load()
  }, [load, p.tick])
  useEffect(() => {
    if (!p.visible) return
    const t = window.setInterval(load, 3000)
    return () => window.clearInterval(t)
  }, [load, p.visible])

  const changes = data?.changes ?? []
  // Auswahl fällt weg (z. B. nach dem Stagen): dieselbe Datei im anderen Bereich nehmen.
  const selPath = sel ? sel.slice(sel.indexOf(':') + 1) : null
  const selected = changes.find((c) => keyOf(c) === sel) ?? changes.find((c) => c.path === selPath) ?? null

  const spec: GitDiffSpec | null = selected
    ? {
        source: 'change',
        wd: wd.path,
        path: selected.path,
        origPath: selected.origPath,
        area: selected.area,
        kind: selected.kind,
      }
    : null

  const run = async (a: Parameters<Act>[0], label: string): Promise<boolean> => {
    const r = await act(a, label)
    load()
    setReload((x) => x + 1)
    return !!r?.ok
  }

  const staged = changes.filter((c) => c.area === 'staged')
  const conflicts = changes.filter((c) => c.area === 'conflict')
  const merging = !!data?.merging
  const canCommit = merging
    ? conflicts.length === 0
    : msg.trim() !== '' && changes.some((c) => c.area !== 'conflict')

  const commit = async (push: boolean): Promise<void> => {
    if (!canCommit) return
    if (merging) {
      if (!(await run({ type: 'merge-continue', wd: wd.path }, t('action.completeMerge')))) return
    } else {
      // Nichts gestaged → alles committen (wie „Commit all“ in anderen Werkzeugen).
      if (staged.length === 0) {
        const all = changes.filter((c) => c.area === 'unstaged' || c.area === 'untracked').map((c) => c.path)
        if (!(await run({ type: 'stage', wd: wd.path, paths: [...new Set(all)] }, t('action.stage')))) return
      }
      if (!(await run({ type: 'commit', wd: wd.path, message: msg }, t('action.commit')))) return
      drafts.delete(wd.path)
      setMsg('')
    }
    if (push) await run({ type: 'push', wd: wd.path }, t('action.push'))
  }

  const toggleDir = (key: string): void =>
    setCollapsed((c) => {
      const n = new Set(c)
      if (!n.delete(key)) n.add(key)
      return n
    })

  // Selten gebrauchtes (und Gefährliches) hinter „⋯“ statt als Knopf im Kopf.
  const sectionMenu = async (area: Area, paths: string[]): Promise<void> => {
    const canDiscard = area === 'unstaged' || area === 'untracked'
    const choice = await window.stellwerk.popupMenu([
      { id: 'tree', label: t('changes.viewTree'), checked: mode === 'tree' },
      { id: 'flat', label: t('changes.viewFlat'), checked: mode === 'flat' },
      ...(canDiscard
        ? [{ separator: true } as const, { id: 'discard', label: t('changes.discardAll') }]
        : []),
    ])
    if (choice === 'tree' || choice === 'flat') {
      setMode(choice)
      localStorage.setItem(VIEW_KEY, choice)
    } else if (choice === 'discard') void run({ type: 'discard', wd: wd.path, paths }, t('action.discard'))
  }

  const commitLabel = merging
    ? t('action.completeMerge')
    : staged.length === 0 && changes.length > 0
      ? t('changes.commitAll')
      : staged.length
        ? t('changes.commitCount', { n: staged.length })
        : t('action.commit')

  return (
    <div className="git-split">
      <div className="git-list-col">
        {merging && (
          <div className="git-merge-banner">
            <div>
              {conflicts.length > 0 ? (
                <Trans
                  t={t}
                  i18nKey="changes.merging"
                  count={conflicts.length}
                  values={{ source: data?.mergeSource ?? '?' }}
                  components={{ b: <b /> }}
                />
              ) : (
                <Trans
                  t={t}
                  i18nKey="changes.mergingResolved"
                  values={{ source: data?.mergeSource ?? '?' }}
                  components={{ b: <b /> }}
                />
              )}
            </div>
            <div className="git-banner-actions">
              <button
                className="pill-btn"
                onClick={() => void run({ type: 'merge-abort', wd: wd.path }, t('action.abortMerge'))}
              >
                {t('changes.abort')}
              </button>
              <button
                className="pill-btn primary"
                disabled={conflicts.length > 0}
                onClick={() => void commit(false)}
                title={conflicts.length ? t('changes.resolveFirst') : t('changes.createMergeCommit')}
              >
                {t('changes.complete')}
              </button>
            </div>
          </div>
        )}
        <div className="git-files">
          {error && <div className="side-empty git-error">{error}</div>}
          {data && changes.length === 0 && !error && <div className="side-empty">{t('changes.none')}</div>}
          {SECTIONS.map((area) => {
            const list = changes.filter((c) => c.area === area)
            if (list.length === 0) return null
            const paths = [...new Set(list.map((c) => c.path))]
            return (
              <div key={area} className="git-section">
                <div className="side-head git-section-head">
                  <span className="side-title">{t(`changes.section.${area}`)}</span>
                  <span className={`side-badge ${area === 'conflict' ? 'git-bad' : 'git-plain'}`}>
                    {list.length}
                  </span>
                  <span className="side-spacer" />
                  {area === 'staged' && (
                    <button
                      className="icon-btn"
                      title={t('changes.unstageAll')}
                      onClick={() => void run({ type: 'unstage', wd: wd.path, paths }, t('action.unstage'))}
                    >
                      −
                    </button>
                  )}
                  {(area === 'unstaged' || area === 'untracked') && (
                    <button
                      className="icon-btn"
                      title={t('changes.stageAll')}
                      onClick={() => void run({ type: 'stage', wd: wd.path, paths }, t('action.stage'))}
                    >
                      ＋
                    </button>
                  )}
                  <button
                    className="icon-btn"
                    title={t('changes.more')}
                    onClick={() => void sectionMenu(area, paths)}
                  >
                    ⋯
                  </button>
                </div>
                {(() => {
                  const byPath = new Map(list.map((c) => [c.path, c]))
                  const shut = new Set(
                    [...collapsed]
                      .filter((k) => k.startsWith(`${area}:`))
                      .map((k) => k.slice(area.length + 1)),
                  )
                  return changeRows(paths, mode, shut).map((row) =>
                    row.kind === 'dir' ? (
                      <DirRow
                        key={`${area}:dir:${row.path}`}
                        name={row.name}
                        depth={row.depth}
                        files={row.files}
                        area={area}
                        open={!shut.has(row.path)}
                        onToggle={() => toggleDir(`${area}:${row.path}`)}
                        run={run}
                        wd={wd.path}
                      />
                    ) : (
                      <ChangeRow
                        key={`${area}:${row.path}`}
                        c={byPath.get(row.path)!}
                        depth={row.depth}
                        showDir={mode === 'flat'}
                        active={!!selected && `${area}:${row.path}` === keyOf(selected)}
                        onSelect={() => setSel(`${area}:${row.path}`)}
                        onOpen={() => p.onOpenFile(`${wd.path}/${row.path}`)}
                        run={run}
                        wd={wd.path}
                      />
                    ),
                  )
                })()}
              </div>
            )
          })}
        </div>
        <div className="git-commit-box">
          <textarea
            className="git-commit-msg"
            placeholder={
              merging
                ? t('changes.mergeMessagePlaceholder')
                : t('changes.commitPlaceholder', { name: wd.branch ?? wd.name })
            }
            value={msg}
            disabled={merging}
            spellCheck={false}
            onChange={(e) => {
              setMsg(e.target.value)
              drafts.set(wd.path, e.target.value)
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                e.preventDefault()
                void commit(e.shiftKey)
              }
            }}
          />
          <div className="git-commit-actions">
            <button className="pill-btn primary" disabled={!canCommit} onClick={() => void commit(false)}>
              {commitLabel}
            </button>
            <button
              className="pill-btn"
              disabled={!canCommit || !wd.branch}
              onClick={() => void commit(true)}
              title={t('changes.commitAndPushTitle')}
            >
              {t('changes.commitAndPush')}
            </button>
          </div>
        </div>
      </div>
      <DiffPane groupId={groupId} spec={spec} reloadKey={reload + p.tick} visible={p.visible} />
    </div>
  )
}

/** Ordner in der Baumansicht: auf-/zuklappen, alle Dateien darin stagen, verwerfen oder aus dem Index nehmen. */
function DirRow(p: {
  name: string
  depth: number
  files: string[]
  area: Area
  open: boolean
  wd: string
  onToggle(): void
  run(a: Parameters<Act>[0], label: string): Promise<boolean>
}): React.JSX.Element {
  const { files, wd, run } = p
  const { t } = useTranslation('git')
  const stop = (fn: () => void) => (e: React.MouseEvent) => {
    e.stopPropagation()
    fn()
  }
  return (
    <div
      className="tree-row git-row git-change git-change-dir"
      style={{ paddingLeft: 12 + p.depth * INDENT }}
      onClick={p.onToggle}
      title={p.name}
    >
      <span className={`chev-icon ${p.open ? 'open' : ''}`}>›</span>
      <span className="tree-name">{p.name}</span>
      <span className="git-dir-count">{t('changes.fileCount', { count: files.length })}</span>
      <span className="git-row-actions">
        {p.area === 'staged' && (
          <button
            className="icon-btn"
            title={t('changes.unstage')}
            onClick={stop(() => void run({ type: 'unstage', wd, paths: files }, t('action.unstage')))}
          >
            −
          </button>
        )}
        {(p.area === 'unstaged' || p.area === 'untracked') && (
          <>
            <button
              className="icon-btn"
              title={t('changes.discard')}
              onClick={stop(() => void run({ type: 'discard', wd, paths: files }, t('action.discard')))}
            >
              ↺
            </button>
            <button
              className="icon-btn"
              title={t('changes.stage')}
              onClick={stop(() => void run({ type: 'stage', wd, paths: files }, t('action.stage')))}
            >
              ＋
            </button>
          </>
        )}
      </span>
    </div>
  )
}

function ChangeRow(p: {
  c: GitChange
  depth: number
  showDir: boolean
  wd: string
  active: boolean
  onSelect(): void
  onOpen(): void
  run(a: Parameters<Act>[0], label: string): Promise<boolean>
}): React.JSX.Element {
  const { c, wd, run } = p
  const { t } = useTranslation('git')
  const kk = kindKey(c.kind)
  const { name, dir } = splitPath(c.path)
  const stop = (fn: () => void) => (e: React.MouseEvent) => {
    e.stopPropagation()
    fn()
  }
  return (
    <div
      className={`tree-row git-row git-change mark-${c.kind === '!' ? 'D' : c.kind} ${p.active ? 'active' : ''}`}
      style={{ paddingLeft: 12 + p.depth * INDENT + (p.showDir ? 0 : 14) }}
      onClick={p.onSelect}
      onDoubleClick={() => c.kind !== 'D' && p.onOpen()}
      title={`${c.origPath ? `${c.origPath} → ` : ''}${c.path} · ${kk ? t(`changes.kind.${kk}`) : c.kind}`}
    >
      <span className="tree-mark">{c.kind === 'U' ? 'N' : c.kind}</span>
      <span className="tree-name">
        {name}
        {p.showDir && dir && <span className="git-dir"> {dir}</span>}
      </span>
      <span className="git-row-actions">
        {c.kind !== 'D' && (
          <button className="icon-btn" title={t('changes.openInEditor')} onClick={stop(p.onOpen)}>
            ↗
          </button>
        )}
        {c.area === 'conflict' && (
          <>
            <button
              className="icon-btn git-word"
              title={t('changes.takeOurs')}
              onClick={stop(
                () => void run({ type: 'resolve', wd, path: c.path, side: 'ours' }, t('action.ours')),
              )}
            >
              ours
            </button>
            <button
              className="icon-btn git-word"
              title={t('changes.takeTheirs')}
              onClick={stop(
                () => void run({ type: 'resolve', wd, path: c.path, side: 'theirs' }, t('action.theirs')),
              )}
            >
              theirs
            </button>
            <button
              className="icon-btn"
              title={t('changes.markResolved')}
              onClick={stop(
                () => void run({ type: 'resolve', wd, path: c.path, side: 'mark' }, t('action.resolved')),
              )}
            >
              ✓
            </button>
          </>
        )}
        {c.area === 'staged' && (
          <button
            className="icon-btn"
            title={t('changes.unstage')}
            onClick={stop(() => void run({ type: 'unstage', wd, paths: [c.path] }, t('action.unstage')))}
          >
            −
          </button>
        )}
        {(c.area === 'unstaged' || c.area === 'untracked') && (
          <>
            <button
              className="icon-btn"
              title={t('changes.discard')}
              onClick={stop(() => void run({ type: 'discard', wd, paths: [c.path] }, t('action.discard')))}
            >
              ↺
            </button>
            <button
              className="icon-btn"
              title={t('changes.stage')}
              onClick={stop(() => void run({ type: 'stage', wd, paths: [c.path] }, t('action.stage')))}
            >
              ＋
            </button>
          </>
        )}
      </span>
    </div>
  )
}
