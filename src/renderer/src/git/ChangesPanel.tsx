import { useCallback, useEffect, useRef, useState } from 'react'
import type { GitChange, GitChanges, GitDiffSpec, GitWorkdir } from '@shared/types'
import { DiffPane } from './DiffPane'
import { drafts, errMsg, splitPath, type Act } from './util'

interface Props {
  groupId: string
  wd: GitWorkdir
  visible: boolean
  tick: number
  act: Act
  onOpenFile(abs: string): void
}

type Area = GitChange['area']
const SECTIONS: { area: Area; title: string }[] = [
  { area: 'conflict', title: 'Konflikte' },
  { area: 'staged', title: 'Gestaged' },
  { area: 'unstaged', title: 'Geändert' },
  { area: 'untracked', title: 'Neu' },
]
const KIND_TITLE: Record<string, string> = {
  M: 'geändert',
  A: 'neu',
  D: 'gelöscht',
  R: 'umbenannt',
  C: 'kopiert',
  T: 'Typ geändert',
  U: 'neu (nicht versioniert)',
  '!': 'Konflikt',
}

const keyOf = (c: { path: string; area: Area }): string => `${c.area}:${c.path}`

/** Offene Änderungen eines Arbeitsordners: Liste links (stagen, verwerfen, Konflikte), Diff rechts, Commit unten. */
export function ChangesPanel(p: Props): React.JSX.Element {
  const { groupId, wd, act } = p
  const [data, setData] = useState<GitChanges | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [sel, setSel] = useState<string | null>(null)
  const [msg, setMsg] = useState(() => drafts.get(wd.path) ?? '')
  const [reload, setReload] = useState(0)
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
      if (!(await run({ type: 'merge-continue', wd: wd.path }, 'Merge abschließen'))) return
    } else {
      // Nichts gestaged → alles committen (wie „Commit all“ in anderen Werkzeugen).
      if (staged.length === 0) {
        const all = changes.filter((c) => c.area === 'unstaged' || c.area === 'untracked').map((c) => c.path)
        if (!(await run({ type: 'stage', wd: wd.path, paths: [...new Set(all)] }, 'Stagen'))) return
      }
      if (!(await run({ type: 'commit', wd: wd.path, message: msg }, 'Commit'))) return
      drafts.delete(wd.path)
      setMsg('')
    }
    if (push) await run({ type: 'push', wd: wd.path }, 'Push')
  }

  const commitLabel = merging
    ? 'Merge abschließen'
    : staged.length === 0 && changes.length > 0
      ? 'Alles committen'
      : `Commit${staged.length ? ` (${staged.length})` : ''}`

  return (
    <div className="git-split">
      <div className="git-list-col">
        {merging && (
          <div className="git-merge-banner">
            <div>
              Merge von <b>{data?.mergeSource ?? '?'}</b> läuft
              {conflicts.length > 0
                ? ` – ${conflicts.length} Konflikt${conflicts.length === 1 ? '' : 'e'} offen`
                : ' – alle Konflikte gelöst'}
            </div>
            <div className="git-banner-actions">
              <button
                className="pill-btn"
                onClick={() => void run({ type: 'merge-abort', wd: wd.path }, 'Merge abbrechen')}
              >
                Abbrechen
              </button>
              <button
                className="pill-btn primary"
                disabled={conflicts.length > 0}
                onClick={() => void commit(false)}
                title={conflicts.length ? 'Erst alle Konflikte lösen' : 'Merge-Commit anlegen'}
              >
                Abschließen
              </button>
            </div>
          </div>
        )}
        <div className="git-files">
          {error && <div className="side-empty git-error">{error}</div>}
          {data && changes.length === 0 && !error && (
            <div className="side-empty">Keine Änderungen – alles committet.</div>
          )}
          {SECTIONS.map(({ area, title }) => {
            const list = changes.filter((c) => c.area === area)
            if (list.length === 0) return null
            const paths = [...new Set(list.map((c) => c.path))]
            return (
              <div key={area} className="git-section">
                <div className="side-head git-section-head">
                  <span className="side-title">{title}</span>
                  <span className={`side-badge ${area === 'conflict' ? 'git-bad' : 'git-plain'}`}>
                    {list.length}
                  </span>
                  <span className="side-spacer" />
                  {area === 'staged' && (
                    <button
                      className="icon-btn"
                      title="Alle aus dem Index nehmen"
                      onClick={() => void run({ type: 'unstage', wd: wd.path, paths }, 'Unstagen')}
                    >
                      −
                    </button>
                  )}
                  {(area === 'unstaged' || area === 'untracked') && (
                    <>
                      <button
                        className="icon-btn"
                        title="Alle verwerfen …"
                        onClick={() => void run({ type: 'discard', wd: wd.path, paths }, 'Verwerfen')}
                      >
                        ↺
                      </button>
                      <button
                        className="icon-btn"
                        title="Alle stagen"
                        onClick={() => void run({ type: 'stage', wd: wd.path, paths }, 'Stagen')}
                      >
                        ＋
                      </button>
                    </>
                  )}
                </div>
                {list.map((c) => (
                  <ChangeRow
                    key={keyOf(c)}
                    c={c}
                    active={!!selected && keyOf(c) === keyOf(selected)}
                    onSelect={() => setSel(keyOf(c))}
                    onOpen={() => p.onOpenFile(`${wd.path}/${c.path}`)}
                    run={run}
                    wd={wd.path}
                  />
                ))}
              </div>
            )
          })}
        </div>
        <div className="git-commit-box">
          <textarea
            className="git-commit-msg"
            placeholder={
              merging ? 'Merge-Nachricht kommt von git' : `Commit-Nachricht für ${wd.branch ?? wd.name} (⌘↩)`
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
              title="Committen und danach pushen (⌘⇧↩)"
            >
              & Push
            </button>
          </div>
        </div>
      </div>
      <DiffPane groupId={groupId} spec={spec} reloadKey={reload + p.tick} visible={p.visible} />
    </div>
  )
}

function ChangeRow(p: {
  c: GitChange
  wd: string
  active: boolean
  onSelect(): void
  onOpen(): void
  run(a: Parameters<Act>[0], label: string): Promise<boolean>
}): React.JSX.Element {
  const { c, wd, run } = p
  const { name, dir } = splitPath(c.path)
  const stop = (fn: () => void) => (e: React.MouseEvent) => {
    e.stopPropagation()
    fn()
  }
  return (
    <div
      className={`tree-row git-row git-change mark-${c.kind === '!' ? 'D' : c.kind} ${p.active ? 'active' : ''}`}
      onClick={p.onSelect}
      onDoubleClick={() => c.kind !== 'D' && p.onOpen()}
      title={`${c.origPath ? `${c.origPath} → ` : ''}${c.path} · ${KIND_TITLE[c.kind] ?? c.kind}`}
    >
      <span className="tree-mark">{c.kind === 'U' ? 'N' : c.kind}</span>
      <span className="tree-name">
        {name}
        {dir && <span className="git-dir"> {dir}</span>}
      </span>
      <span className="git-row-actions">
        {c.kind !== 'D' && (
          <button className="icon-btn" title="Im Editor öffnen" onClick={stop(p.onOpen)}>
            ↗
          </button>
        )}
        {c.area === 'conflict' && (
          <>
            <button
              className="icon-btn git-word"
              title="Deine Version übernehmen (ours)"
              onClick={stop(() => void run({ type: 'resolve', wd, path: c.path, side: 'ours' }, 'Ours'))}
            >
              ours
            </button>
            <button
              className="icon-btn git-word"
              title="Hereinkommende Version übernehmen (theirs)"
              onClick={stop(() => void run({ type: 'resolve', wd, path: c.path, side: 'theirs' }, 'Theirs'))}
            >
              theirs
            </button>
            <button
              className="icon-btn"
              title="Als gelöst markieren (Datei so stagen, wie sie ist)"
              onClick={stop(() => void run({ type: 'resolve', wd, path: c.path, side: 'mark' }, 'Gelöst'))}
            >
              ✓
            </button>
          </>
        )}
        {c.area === 'staged' && (
          <button
            className="icon-btn"
            title="Aus dem Index nehmen"
            onClick={stop(() => void run({ type: 'unstage', wd, paths: [c.path] }, 'Unstagen'))}
          >
            −
          </button>
        )}
        {(c.area === 'unstaged' || c.area === 'untracked') && (
          <>
            <button
              className="icon-btn"
              title="Änderungen verwerfen …"
              onClick={stop(() => void run({ type: 'discard', wd, paths: [c.path] }, 'Verwerfen'))}
            >
              ↺
            </button>
            <button
              className="icon-btn"
              title="Stagen"
              onClick={stop(() => void run({ type: 'stage', wd, paths: [c.path] }, 'Stagen'))}
            >
              ＋
            </button>
          </>
        )}
      </span>
    </div>
  )
}
