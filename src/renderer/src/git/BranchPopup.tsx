import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { samePath } from '@shared/paths'
import type { GitBranch, GitRemoteBranch } from '@shared/types'
import { relativeTime } from '../format'
import { branchChoices, checkout, popupChoices, remoteChoices, type ChoiceDeps } from './actions'
import { branchSections } from './branchList'

/** Branch-Liste unter dem Branch-Namen im Kopf: suchen und mit Enter oder Klick auschecken. */
export function BranchPopup({ onClose, ...deps }: ChoiceDeps & { onClose(): void }): React.JSX.Element {
  const { t } = useTranslation('git')
  const { overview, wd } = deps
  const [query, setQuery] = useState('')
  const [index, setIndex] = useState(0)
  const box = useRef<HTMLDivElement>(null)
  const sections = branchSections(overview, query)
  const flat = sections.flatMap((s) => s.items)
  const sel = Math.min(index, flat.length - 1)

  useEffect(() => {
    // Der Knopf, der das Popup öffnet, schließt es selbst – deshalb zählt sein Rahmen mit.
    const down = (e: MouseEvent): void => {
      if (!box.current?.parentElement?.contains(e.target as Node)) onClose()
    }
    window.addEventListener('mousedown', down)
    return () => window.removeEventListener('mousedown', down)
  }, [onClose])
  useEffect(() => {
    box.current?.querySelector('.git-pop-row.active')?.scrollIntoView({ block: 'nearest' })
  }, [sel])

  const pick = (b: GitBranch | GitRemoteBranch): void => {
    onClose()
    checkout(b, deps)
  }
  const menu = (b: GitBranch | GitRemoteBranch): void => {
    onClose()
    void popupChoices('remote' in b ? remoteChoices(b, deps) : branchChoices(b, deps))
  }
  const onKey = (e: React.KeyboardEvent): void => {
    if (e.key === 'Escape') onClose()
    else if (e.key === 'ArrowDown') setIndex(Math.min(sel + 1, flat.length - 1))
    else if (e.key === 'ArrowUp') setIndex(Math.max(sel - 1, 0))
    else if (e.key === 'Enter' && e.target instanceof HTMLInputElement) {
      if (flat[sel]) pick(flat[sel])
    } else return
    e.preventDefault()
    e.stopPropagation()
  }

  let i = -1
  return (
    <div className="git-pop" ref={box} onKeyDown={onKey}>
      <input
        autoFocus
        className="search-input"
        value={query}
        spellCheck={false}
        placeholder={t('dialog.branches.search')}
        onChange={(e) => {
          setQuery(e.target.value)
          setIndex(0)
        }}
      />
      <button
        className="git-text-btn git-pop-new"
        onClick={() => {
          onClose()
          deps.onNewBranch(null)
        }}
      >
        {t('side.newBranch')}
      </button>
      <div className="git-pop-list">
        {flat.length === 0 && <div className="side-empty">{t('dialog.branches.none')}</div>}
        {sections.map((s) => (
          <div key={s.id}>
            <div className="git-pop-title">{t(`dialog.branches.${s.id}`)}</div>
            {s.items.map((b) => {
              const n = ++i
              const here = !('remote' in b) && !!b.worktree && !!wd && samePath(b.worktree, wd.path)
              const at =
                'remote' in b || here
                  ? undefined
                  : overview.workdirs.find((w) => !!b.worktree && samePath(w.path, b.worktree))
              return (
                <div
                  key={b.name}
                  className={`git-pop-row ${n === sel ? 'active' : ''}`}
                  title={b.name}
                  onMouseMove={() => n !== sel && setIndex(n)}
                  onClick={() => pick(b)}
                  onContextMenu={(e) => {
                    e.preventDefault()
                    menu(b)
                  }}
                >
                  <span className="git-icon">{here ? '●' : '⎇'}</span>
                  <span className="git-pop-name">{b.name}</span>
                  {here && <span className="git-here-chip">{t('side.current')}</span>}
                  {at && (
                    <span className="git-wt-chip" title={t('side.checkedOutIn', { name: at.name })}>
                      {at.name}
                    </span>
                  )}
                  <span className="git-date">{relativeTime(b.date)}</span>
                  <button
                    className="icon-btn"
                    title={t('changes.more')}
                    onClick={(e) => {
                      e.stopPropagation()
                      menu(b)
                    }}
                  >
                    ⋯
                  </button>
                </div>
              )
            })}
          </div>
        ))}
      </div>
    </div>
  )
}
