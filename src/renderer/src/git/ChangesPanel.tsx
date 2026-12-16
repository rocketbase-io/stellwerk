import { useCallback, useEffect, useRef, useState } from 'react'
import { Trans, useTranslation } from 'react-i18next'
import type { GitChange, GitChanges, GitDiffSpec, GitWorkdir } from '@shared/types'
import { stashChoices } from './actions'
import { Choices } from './Choices'
import { DiffPane } from './DiffPane'
import { HunkBar } from './HunkBar'
import { relativeTime } from '../format'
import { changeRows, drafts, errMsg, splitPath, type Act } from './util'

interface Props {
  /** Fläche im Hauptbereich für das Aktionsfeld (Stash-Einträge). */
  panel: HTMLElement | null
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
  // „Commit ändern“: Nachricht des letzten Commits als Vorlage, der eigene Entwurf bleibt aufgehoben.
  const [amend, setAmend] = useState(false)
  const [stashOpen, setStashOpen] = useState<string | null>(null)
  const closeStash = useCallback(() => setStashOpen(null), [])
  const [reveal, setReveal] = useState<{ line: number; n: number } | undefined>(undefined)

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
  // Angefangener Merge/Rebase/…: statt eines Commits wird der Vorgang fortgesetzt.
  const op = data?.op ?? null
  const merging = op !== null
  const canCommit = merging
    ? conflicts.length === 0
    : msg.trim() !== '' && (amend || changes.some((c) => c.area !== 'conflict'))
  const toggleAmend = (): void => {
    const on = !amend
    setAmend(on)
    setMsg(on ? (data?.lastMessage ?? '') : (drafts.get(wd.path) ?? ''))
  }
  // Im Rebase sind die Seiten vertauscht: „ours“ ist dort die neue Basis, „theirs“ der eigene Commit.
  const mine = op === 'rebase' ? 'theirs' : 'ours'
  const incoming = op === 'rebase' ? 'ours' : 'theirs'
  const committing = useRef(false)

  const commit = async (push: boolean): Promise<void> => {
    if (!canCommit || committing.current) return
    committing.current = true
    try {
      await commitNow(push)
    } finally {
      committing.current = false
    }
  }
  const commitNow = async (push: boolean): Promise<void> => {
    if (op) {
      if (!(await run({ type: 'op-continue', wd: wd.path }, t(`changes.op.${op}.continue`)))) return
      // Nach einem Rebase passt der Remote-Stand nicht mehr – nicht ungefragt pushen.
      if (op !== 'merge') return
    } else {
      // Nichts gestaged → alles committen (wie „Commit all“ in anderen Werkzeugen). Beim Ändern des letzten
      // Commits nicht: ohne Gestagtes wird dort nur die Nachricht geändert.
      if (staged.length === 0 && !amend) {
        const all = changes.filter((c) => c.area === 'unstaged' || c.area === 'untracked').map((c) => c.path)
        if (!(await run({ type: 'stage', wd: wd.path, paths: [...new Set(all)] }, t('action.stage')))) return
      }
      if (!(await run({ type: 'commit', wd: wd.path, message: msg, amend }, t('action.commit')))) return
      if (!amend) drafts.delete(wd.path)
      setAmend(false)
      setMsg(amend ? (drafts.get(wd.path) ?? '') : '')
      // Ein geänderter Commit passt nicht mehr zum Remote-Stand – nicht ungefragt pushen.
      if (amend) return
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

  const commitLabel = op
    ? t(`changes.op.${op}.continue`)
    : amend
      ? staged.length
        ? t('changes.amendCount', { n: staged.length })
        : t('changes.amendMessage')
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
              <Trans
                t={t}
                i18nKey={`changes.op.${op ?? 'merge'}.running`}
                values={{ name: data?.opLabel ?? '?' }}
                components={{ b: <b /> }}
              />{' '}
              {conflicts.length > 0
                ? t('changes.conflictsOpen', { count: conflicts.length })
                : t('changes.conflictsResolved')}
            </div>
            <div className="git-banner-actions">
              <button
                className="pill-btn"
                onClick={() => void run({ type: 'op-abort', wd: wd.path }, t('changes.abort'))}
              >
                {t('changes.abort')}
              </button>
              <button
                className="pill-btn primary"
                disabled={conflicts.length > 0}
                onClick={() => void commit(false)}
                title={conflicts.length ? t('changes.resolveFirst') : undefined}
              >
                {t(`changes.op.${op ?? 'merge'}.continue`)}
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
                        sides={{ mine, incoming }}
                      />
                    ),
                  )
                })()}
              </div>
            )
          })}
          {(data?.stashes.length ?? 0) > 0 && (
            <div className="git-section">
              <div className="side-head git-section-head" title={t('changes.stashNote')}>
                <span className="side-title">{t('changes.stashes')}</span>
                <span className="side-badge git-plain">{data?.stashes.length}</span>
              </div>
              {data?.stashes.map((s) => (
                <div key={s.hash}>
                  <div
                    className={`tree-row git-row ${stashOpen === s.hash ? 'active' : ''}`}
                    onClick={() => setStashOpen((o) => (o === s.hash ? null : s.hash))}
                    title={s.message}
                  >
                    <span className="git-icon">▤</span>
                    <span className="tree-name">{s.message}</span>
                    <span className="git-date">{relativeTime(s.date)}</span>
                    <span className="chev-icon">›</span>
                  </div>
                  {stashOpen === s.hash && (
                    <Choices
                      slot={p.panel}
                      title={t('changes.stashTitleOf', { name: s.message })}
                      onClose={closeStash}
                      choices={stashChoices(s, wd.path, act)}
                    />
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
        <div className="git-commit-box">
          <textarea
            className="git-commit-msg"
            placeholder={
              op
                ? t(`changes.op.${op}.placeholder`)
                : t('changes.commitPlaceholder', { name: wd.branch ?? wd.name })
            }
            value={msg}
            disabled={merging}
            spellCheck={false}
            onChange={(e) => {
              setMsg(e.target.value)
              if (!amend) drafts.set(wd.path, e.target.value)
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                e.preventDefault()
                void commit(e.shiftKey)
              }
            }}
          />
          {!op && data?.lastMessage && (
            <label className="git-amend" title={t('changes.amendTitle')}>
              <input type="checkbox" checked={amend} onChange={toggleAmend} />
              {t('changes.amend')}
            </label>
          )}
          <div className="git-commit-actions">
            <button className="pill-btn primary" disabled={!canCommit} onClick={() => void commit(false)}>
              {commitLabel}
            </button>
            <button
              className="pill-btn"
              disabled={!canCommit || !wd.branch || amend || (op !== null && op !== 'merge')}
              onClick={() => void commit(true)}
              title={t('changes.commitAndPushTitle')}
            >
              {t('changes.commitAndPush')}
            </button>
            <button
              className="pill-btn"
              disabled={!!op || changes.length === 0}
              onClick={() =>
                void run({ type: 'stash', wd: wd.path, message: amend ? '' : msg }, t('action.stash'))
              }
              title={t('changes.stashTitle')}
            >
              {t('action.stash')}
            </button>
          </div>
        </div>
      </div>
      <div className="git-diff-col">
        {selected &&
          selected.kind === 'M' &&
          (selected.area === 'staged' || selected.area === 'unstaged') && (
            <HunkBar
              groupId={groupId}
              wd={wd.path}
              path={selected.path}
              staged={selected.area === 'staged'}
              reloadKey={reload + p.tick}
              run={run}
              onReveal={(line) => setReveal((r) => ({ line, n: (r?.n ?? 0) + 1 }))}
            />
          )}
        <DiffPane
          groupId={groupId}
          spec={spec}
          reloadKey={reload + p.tick}
          visible={p.visible}
          reveal={reveal}
        />
      </div>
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
  /** Welche git-Seite „meine“ bzw. „eingehende“ Version ist (im Rebase vertauscht). */
  sides: { mine: 'ours' | 'theirs'; incoming: 'ours' | 'theirs' }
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
                () => void run({ type: 'resolve', wd, path: c.path, side: p.sides.mine }, t('action.ours')),
              )}
            >
              {t('changes.mine')}
            </button>
            <button
              className="icon-btn git-word"
              title={t('changes.takeTheirs')}
              onClick={stop(
                () =>
                  void run({ type: 'resolve', wd, path: c.path, side: p.sides.incoming }, t('action.theirs')),
              )}
            >
              {t('changes.incoming')}
            </button>
            <button
              className="icon-btn git-word"
              title={t('changes.markResolved')}
              onClick={stop(
                () => void run({ type: 'resolve', wd, path: c.path, side: 'mark' }, t('action.resolved')),
              )}
            >
              {t('changes.resolvedShort')}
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
