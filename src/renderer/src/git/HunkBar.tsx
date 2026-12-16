import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { GitHunk } from '@shared/types'
import type { Act } from './util'

interface Props {
  groupId: string
  wd: string
  path: string
  /** Die Datei steht im Index (dann lassen sich Blöcke herausnehmen), sonst im Arbeitsordner (stagen, verwerfen). */
  staged: boolean
  reloadKey: number
  run(a: Parameters<Act>[0], label: string): Promise<boolean>
  onReveal(line: number): void
}

/** Leiste über dem Diff: die geänderten Blöcke einer Datei, jeder einzeln zu stagen, zu verwerfen oder herauszunehmen. */
export function HunkBar(p: Props): React.JSX.Element | null {
  const { t } = useTranslation('git')
  const [loaded, setLoaded] = useState<{ key: string; hunks: GitHunk[] } | null>(null)
  const key = `${p.wd}\0${p.path}\0${p.staged}`

  useEffect(() => {
    let off = false
    window.stellwerk
      .gitHunks(p.groupId, p.wd, p.path, p.staged)
      .then((hunks) => !off && setLoaded({ key, hunks }))
      .catch(() => !off && setLoaded({ key, hunks: [] }))
    return () => {
      off = true
    }
  }, [p.groupId, p.wd, p.path, p.staged, p.reloadKey, key])

  const hunks = loaded?.key === key ? loaded.hunks : []
  // Bei einem einzigen Block ist „Datei stagen“ dasselbe.
  if (hunks.length < 2) return null
  const hunk = (h: GitHunk, mode: 'stage' | 'unstage' | 'discard', label: string): void =>
    void p.run({ type: 'hunk', wd: p.wd, path: p.path, header: h.header, mode }, label)

  return (
    <div className="git-hunks">
      <div className="git-hunks-title">{t('hunks.title', { count: hunks.length })}</div>
      {hunks.map((h) => (
        <div key={h.header} className="git-hunk">
          <button className="git-hunk-where" onClick={() => p.onReveal(h.from)} title={t('hunks.reveal')}>
            {h.from === h.to
              ? t('hunks.line', { line: h.from })
              : t('hunks.lines', { from: h.from, to: h.to })}
            <span className="git-ahead">+{h.added}</span>
            <span className="git-conflicts">−{h.removed}</span>
          </button>
          {p.staged ? (
            <button className="git-text-btn" onClick={() => hunk(h, 'unstage', t('action.unstage'))}>
              {t('hunks.unstage')}
            </button>
          ) : (
            <>
              <button className="git-text-btn" onClick={() => hunk(h, 'stage', t('action.stage'))}>
                {t('hunks.stage')}
              </button>
              <button className="git-text-btn" onClick={() => hunk(h, 'discard', t('action.discard'))}>
                {t('hunks.discard')}
              </button>
            </>
          )}
        </div>
      ))}
    </div>
  )
}
