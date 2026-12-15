import { useEffect, useState } from 'react'
import type { GitMergePreview, GitOverview, GitWorkdir } from '@shared/types'
import { relativeTime } from '../format'
import { errMsg, type Act } from './util'

function Overlay({ onClose, children }: { onClose(): void; children: React.ReactNode }): React.JSX.Element {
  return (
    <div
      className="overlay"
      onMouseDown={onClose}
      onKeyDown={(e) => {
        if (e.key === 'Escape') onClose()
      }}
    >
      <div className="confirm git-dialog" onMouseDown={(e) => e.stopPropagation()}>
        {children}
      </div>
    </div>
  )
}

type Mode = 'branch' | 'checkout' | 'worktree'

/** Neuer Branch: nur anlegen, anlegen + auschecken oder als eigener Worktree. */
export function NewBranchDialog(p: {
  overview: GitOverview
  wd: GitWorkdir | null
  from: string | null
  act: Act
  onClose(): void
}): React.JSX.Element {
  const [name, setName] = useState('')
  const [from, setFrom] = useState(p.from ?? p.wd?.branch ?? p.overview.branches[0]?.name ?? 'HEAD')
  const [mode, setMode] = useState<Mode>(p.wd ? 'checkout' : 'branch')
  const [busy, setBusy] = useState(false)
  const valid = /^[^\s~^:?*[\\]+$/.test(name.trim()) && !name.startsWith('-')

  const submit = async (): Promise<void> => {
    if (!valid || busy) return
    setBusy(true)
    const n = name.trim()
    const r =
      mode === 'worktree'
        ? await p.act({ type: 'add-worktree', branch: n, from, newBranch: true }, 'Worktree anlegen')
        : await p.act(
            {
              type: 'create-branch',
              wd: p.wd?.path ?? p.overview.repo ?? '',
              name: n,
              from,
              checkout: mode === 'checkout',
            },
            'Branch anlegen',
          )
    setBusy(false)
    if (r?.ok || r?.cancelled) p.onClose()
  }

  return (
    <Overlay onClose={p.onClose}>
      <div className="confirm-title">Neuer Branch</div>
      <label className="git-field">
        <span>Name</span>
        <input
          autoFocus
          className="search-input"
          value={name}
          spellCheck={false}
          placeholder="feat/neue-sicht"
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && void submit()}
        />
      </label>
      <label className="git-field">
        <span>Von</span>
        <select className="search-input" value={from} onChange={(e) => setFrom(e.target.value)}>
          <optgroup label="Lokal">
            {p.overview.branches.map((b) => (
              <option key={b.name} value={b.name}>
                {b.name}
              </option>
            ))}
          </optgroup>
          {p.overview.remoteBranches.length > 0 && (
            <optgroup label="Remote">
              {p.overview.remoteBranches.map((b) => (
                <option key={b.name} value={b.name}>
                  {b.name}
                </option>
              ))}
            </optgroup>
          )}
        </select>
      </label>
      <div className="git-modes">
        {p.wd && (
          <label>
            <input type="radio" checked={mode === 'checkout'} onChange={() => setMode('checkout')} />
            Anlegen und in <b>{p.wd.name}</b> auschecken
          </label>
        )}
        <label>
          <input type="radio" checked={mode === 'worktree'} onChange={() => setMode('worktree')} />
          Als neuen Worktree anlegen (eigener Ordner neben dem Projekt)
        </label>
        <label>
          <input type="radio" checked={mode === 'branch'} onChange={() => setMode('branch')} />
          Nur anlegen
        </label>
      </div>
      <div className="confirm-actions">
        <span className="side-spacer" />
        <button className="pill-btn" onClick={p.onClose}>
          Abbrechen
        </button>
        <button className="pill-btn primary" disabled={!valid || busy} onClick={() => void submit()}>
          {busy ? <span className="spinner" /> : 'Anlegen'}
        </button>
      </div>
    </Overlay>
  )
}

/** Merge mit Vorschau: welche Commits kommen dazu, gibt es Konflikte, Fast-forward möglich? */
export function MergeDialog(p: {
  groupId: string
  wd: GitWorkdir
  source: string
  act: Act
  onClose(): void
}): React.JSX.Element {
  const [preview, setPreview] = useState<GitMergePreview | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [noFf, setNoFf] = useState(true)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    let off = false
    window.stellwerk
      .gitMergePreview(p.groupId, p.wd.path, p.source)
      .then((r) => !off && setPreview(r))
      .catch((e: unknown) => !off && setError(errMsg(e)))
    return () => {
      off = true
    }
  }, [p.groupId, p.wd.path, p.source])

  const dirty = p.wd.changes > 0
  const submit = async (): Promise<void> => {
    if (!preview || preview.upToDate || busy) return
    setBusy(true)
    await p.act({ type: 'merge', wd: p.wd.path, source: p.source, ff: preview.fastForward && !noFf }, 'Merge')
    setBusy(false)
    p.onClose()
  }

  return (
    <Overlay onClose={p.onClose}>
      <div className="confirm-title">
        <b>{p.source}</b> → <b>{p.wd.branch ?? p.wd.name}</b>
      </div>
      <div className="confirm-sub">in {p.wd.name}</div>
      {error && <div className="git-error git-dialog-block">{error}</div>}
      {!preview && !error && (
        <div className="git-dialog-block">
          <span className="spinner" /> Vorschau …
        </div>
      )}
      {preview?.upToDate && <div className="git-dialog-block">Schon enthalten – nichts zu mergen.</div>}
      {preview && !preview.upToDate && (
        <>
          <div className="git-dialog-block">
            {preview.conflicts.length === 0 ? (
              <span className="git-ok">✓ Ohne Konflikte</span>
            ) : (
              <span className="git-bad-text">
                ⚠ Konflikte erwartet in {preview.conflicts.length} Datei
                {preview.conflicts.length === 1 ? '' : 'en'}
              </span>
            )}
            {preview.conflicts.length > 0 && (
              <ul className="git-dialog-list">
                {preview.conflicts.slice(0, 12).map((f) => (
                  <li key={f} className="git-bad-text">
                    {f}
                  </li>
                ))}
              </ul>
            )}
          </div>
          <div className="git-dialog-block">
            <div className="confirm-sub">
              {preview.commits.length} Commit{preview.commits.length === 1 ? '' : 's'} kommen dazu
            </div>
            <ul className="git-dialog-list">
              {preview.commits.slice(0, 15).map((c) => (
                <li key={c.hash}>
                  <span className="git-dir">{c.short}</span> {c.subject}{' '}
                  <span className="git-dir">· {relativeTime(c.date)}</span>
                </li>
              ))}
              {preview.commits.length > 15 && (
                <li className="git-dir">… und {preview.commits.length - 15} weitere</li>
              )}
            </ul>
          </div>
          {preview.fastForward && (
            <label className="git-modes">
              <span>
                <input type="checkbox" checked={noFf} onChange={(e) => setNoFf(e.target.checked)} />{' '}
                Merge-Commit anlegen (sonst Fast-forward)
              </span>
            </label>
          )}
          {dirty && (
            <div className="git-dialog-block git-warn-text">
              {p.wd.name} hat offene Änderungen – git bricht ab, falls sie vom Merge berührt werden.
            </div>
          )}
        </>
      )}
      <div className="confirm-actions">
        <span className="side-spacer" />
        <button className="pill-btn" onClick={p.onClose}>
          Abbrechen
        </button>
        <button
          className="pill-btn primary"
          disabled={!preview || preview.upToDate || busy}
          onClick={() => void submit()}
        >
          {busy ? (
            <span className="spinner" />
          ) : preview?.conflicts.length ? (
            'Mergen (Konflikte lösen)'
          ) : (
            'Mergen'
          )}
        </button>
      </div>
    </Overlay>
  )
}
