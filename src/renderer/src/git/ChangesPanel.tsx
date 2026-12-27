import { useCallback, useEffect, useRef, useState } from 'react'
import { Trans, useTranslation } from 'react-i18next'
import type { GitChange, GitChanges, GitDiffSpec, GitWorkdir } from '@shared/types'
import { popupChoices, stashChoices } from './actions'
import { DiffPane } from './DiffPane'
import { HunkBar } from './HunkBar'
import { IS_MAC, relativeTime } from '../format'
import { ChangesList } from './ChangesList'
import { drafts, errMsg, type Act, stashLabel } from './util'

interface Props {
  groupId: string
  wd: GitWorkdir
  visible: boolean
  tick: number
  act: Act
  onOpenFile(abs: string): void
}

const keyOf = (c: Pick<GitChange, 'path' | 'area'>): string => `${c.area}:${c.path}`

/** Offene Änderungen eines Arbeitsordners: Liste links (stagen, verwerfen, Konflikte), Diff rechts, Commit unten. */
export function ChangesPanel(p: Props): React.JSX.Element {
  const { groupId, wd, act } = p
  const { t } = useTranslation('git')
  const [data, setData] = useState<GitChanges | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [sel, setSel] = useState<string | null>(null)
  const [msg, setMsg] = useState(() => drafts.get(wd.path) ?? '')
  const [reload, setReload] = useState(0)
  const lastSig = useRef('')
  // „Commit ändern“: Nachricht des letzten Commits als Vorlage, der eigene Entwurf bleibt aufgehoben.
  const [amend, setAmend] = useState(false)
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
  const selected =
    changes.find((c) => keyOf(c) === sel) ??
    changes.find((c) => c.path === selPath && c.area !== 'staged') ??
    changes.find((c) => c.path === selPath) ??
    null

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
  // Im Rebase sind die Seiten vertauscht: „ours“ ist dort die neue Basis, „theirs“ der eigene Commit. Ebenso bei
  // Konflikten ohne laufenden Vorgang – die stammen vom Zurückholen eines Stashs: „theirs“ sind die eigenen Änderungen.
  const swapped = op === 'rebase' || op === null
  const mine = swapped ? 'theirs' : 'ours'
  const incoming = swapped ? 'ours' : 'theirs'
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
          {data && !error && (
            <ChangesList
              groupId={groupId}
              wd={wd}
              changes={changes}
              selected={selected}
              reloadKey={reload + p.tick}
              sides={{ mine, incoming }}
              onSelect={(c) => setSel(keyOf(c))}
              onOpenFile={p.onOpenFile}
              onRefresh={load}
              run={run}
            />
          )}
          {data && changes.length === 0 && !error && <div className="side-empty">{t('changes.none')}</div>}
          {(data?.stashes.length ?? 0) > 0 && (
            <div className="git-section">
              <div className="side-head git-section-head" title={t('changes.stashNote')}>
                <span className="side-title">{t('changes.stashes')}</span>
                <span className="side-badge git-plain">{data?.stashes.length}</span>
              </div>
              {data?.stashes.map((s) => (
                <div
                  key={s.hash}
                  className="tree-row git-row"
                  onClick={() => void popupChoices(stashChoices(s, wd.path, act))}
                  onContextMenu={(e) => {
                    e.preventDefault()
                    void popupChoices(stashChoices(s, wd.path, act))
                  }}
                  title={stashLabel(s)}
                >
                  <span className="git-icon">▤</span>
                  <span className="tree-name">{stashLabel(s)}</span>
                  <span className="git-date">{relativeTime(s.date)}</span>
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
                : t('changes.commitPlaceholderKey', {
                    name: wd.branch ?? wd.name,
                    key: IS_MAC ? '⌘↩' : 'Ctrl+Enter',
                  })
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
              title={t('changes.commitAndPushTitleKey', { key: IS_MAC ? '⌘⇧↩' : 'Ctrl+Shift+Enter' })}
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
