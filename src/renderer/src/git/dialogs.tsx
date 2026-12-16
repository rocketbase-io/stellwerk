import { useEffect, useState } from 'react'
import { Trans, useTranslation } from 'react-i18next'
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
  const { t } = useTranslation('git')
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
        ? await p.act({ type: 'add-worktree', branch: n, from, newBranch: true }, t('action.addWorktree'))
        : await p.act(
            {
              type: 'create-branch',
              wd: p.wd?.path ?? p.overview.repo ?? '',
              name: n,
              from,
              checkout: mode === 'checkout',
            },
            t('action.createBranch'),
          )
    setBusy(false)
    if (r?.ok || r?.cancelled) p.onClose()
  }

  return (
    <Overlay onClose={p.onClose}>
      <div className="confirm-title">{t('dialog.newBranch.title')}</div>
      <label className="git-field">
        <span>{t('dialog.newBranch.name')}</span>
        <input
          autoFocus
          className="search-input"
          value={name}
          spellCheck={false}
          placeholder={t('dialog.newBranch.placeholder')}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && void submit()}
        />
      </label>
      <label className="git-field">
        <span>{t('dialog.newBranch.from')}</span>
        <select className="search-input" value={from} onChange={(e) => setFrom(e.target.value)}>
          <optgroup label={t('dialog.newBranch.local')}>
            {p.overview.branches.map((b) => (
              <option key={b.name} value={b.name}>
                {b.name}
              </option>
            ))}
          </optgroup>
          {p.overview.remoteBranches.length > 0 && (
            <optgroup label={t('dialog.newBranch.remote')}>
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
            <Trans
              t={t}
              i18nKey="dialog.newBranch.modeCheckout"
              values={{ name: p.wd.name }}
              components={{ b: <b /> }}
            />
          </label>
        )}
        <label>
          <input type="radio" checked={mode === 'worktree'} onChange={() => setMode('worktree')} />
          {t('dialog.newBranch.modeWorktree')}
        </label>
        <label>
          <input type="radio" checked={mode === 'branch'} onChange={() => setMode('branch')} />
          {t('dialog.newBranch.modeBranch')}
        </label>
      </div>
      <div className="confirm-actions">
        <span className="side-spacer" />
        <button className="pill-btn" onClick={p.onClose}>
          {t('dialog.cancel')}
        </button>
        <button className="pill-btn primary" disabled={!valid || busy} onClick={() => void submit()}>
          {busy ? <span className="spinner" /> : t('dialog.newBranch.create')}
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
  const { t } = useTranslation('git')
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
    await p.act(
      { type: 'merge', wd: p.wd.path, source: p.source, ff: preview.fastForward && !noFf },
      t('action.merge'),
    )
    setBusy(false)
    p.onClose()
  }

  return (
    <Overlay onClose={p.onClose}>
      <div className="confirm-title">
        <b>{p.source}</b> → <b>{p.wd.branch ?? p.wd.name}</b>
      </div>
      <div className="confirm-sub">{t('dialog.merge.in', { name: p.wd.name })}</div>
      {error && <div className="git-error git-dialog-block">{error}</div>}
      {!preview && !error && (
        <div className="git-dialog-block">
          <span className="spinner" /> {t('dialog.merge.preview')}
        </div>
      )}
      {preview?.upToDate && <div className="git-dialog-block">{t('dialog.merge.upToDate')}</div>}
      {preview && !preview.upToDate && (
        <>
          <div className="git-dialog-block">
            {preview.conflicts.length === 0 ? (
              <span className="git-ok">{t('dialog.merge.noConflicts')}</span>
            ) : (
              <span className="git-bad-text">
                {t('dialog.merge.conflicts', { count: preview.conflicts.length })}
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
            <div className="confirm-sub">{t('dialog.merge.commits', { count: preview.commits.length })}</div>
            <ul className="git-dialog-list">
              {preview.commits.slice(0, 15).map((c) => (
                <li key={c.hash}>
                  <span className="git-dir">{c.short}</span> {c.subject}{' '}
                  <span className="git-dir">· {relativeTime(c.date)}</span>
                </li>
              ))}
              {preview.commits.length > 15 && (
                <li className="git-dir">{t('dialog.merge.more', { count: preview.commits.length - 15 })}</li>
              )}
            </ul>
          </div>
          {preview.fastForward && (
            <label className="git-modes">
              <span>
                <input type="checkbox" checked={noFf} onChange={(e) => setNoFf(e.target.checked)} />{' '}
                {t('dialog.merge.noFf')}
              </span>
            </label>
          )}
          {dirty && (
            <div className="git-dialog-block git-warn-text">
              {t('dialog.merge.dirty', { name: p.wd.name })}
            </div>
          )}
        </>
      )}
      <div className="confirm-actions">
        <span className="side-spacer" />
        <button className="pill-btn" onClick={p.onClose}>
          {t('dialog.cancel')}
        </button>
        <button
          className="pill-btn primary"
          disabled={!preview || preview.upToDate || busy}
          onClick={() => void submit()}
        >
          {busy ? (
            <span className="spinner" />
          ) : preview?.conflicts.length ? (
            t('dialog.merge.mergeWithConflicts')
          ) : (
            t('dialog.merge.merge')
          )}
        </button>
      </div>
    </Overlay>
  )
}
