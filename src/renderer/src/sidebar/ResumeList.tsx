import { useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { ResumeEntry } from '@shared/types'
import { relativeTime, resumeName, shortPath } from '../format'
import './resume.css'

const OPEN_KEY = 'stellwerk.resumeOpen'
/** Ab so vielen Einträgen gibt es ein Suchfeld. */
const SEARCH_FROM = 6

/**
 * Unten angedockte Schublade: eingeklappt nur eine ruhige Zeile, aufgeklappt wächst die Liste nach oben.
 * Die Gruppen darüber scrollen unabhängig davon.
 */
export function ResumeList({
  history,
  home,
}: {
  history: ResumeEntry[]
  home: string
}): React.JSX.Element | null {
  const { t } = useTranslation('shell')
  const [open, setOpenState] = useState(() => localStorage.getItem(OPEN_KEY) === '1')
  const [query, setQuery] = useState('')
  const searchRef = useRef<HTMLInputElement>(null)

  const setOpen = (next: boolean): void => {
    setOpenState(next)
    localStorage.setItem(OPEN_KEY, next ? '1' : '0')
    if (next) requestAnimationFrame(() => searchRef.current?.focus())
    else setQuery('')
  }

  if (history.length === 0) return null

  const q = query.trim().toLowerCase()
  const shown = q
    ? history.filter((r) =>
        [resumeName(r, home), r.cwd, r.branch ?? ''].some((s) => s.toLowerCase().includes(q)),
      )
    : history

  const resume = (r: ResumeEntry): void => {
    void window.stellwerk.createTab({ cwd: r.cwd, resumeSessionId: r.sessionId })
    setOpen(false)
  }

  return (
    <section
      className={`resume-drawer ${open ? 'open' : ''}`}
      onKeyDown={(e) => {
        if (e.key === 'Escape') setOpen(false)
      }}
    >
      <div className="resume-panel" inert={!open}>
        <div className="resume-panel-inner">
          {history.length >= SEARCH_FROM && (
            <input
              ref={searchRef}
              className="resume-search"
              placeholder={t('resume.search')}
              value={query}
              spellCheck={false}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && shown[0]) resume(shown[0])
              }}
            />
          )}
          <ul className="resume-list">
            {shown.map((r) => (
              <li
                key={r.sessionId}
                className="resume-item"
                title={`claude --resume ${r.sessionId}\n${r.cwd}`}
                onClick={() => resume(r)}
              >
                <div className="tab-row">
                  <span className="tool-icon tool-claude">✳</span>
                  <span className="tab-name">{resumeName(r, home)}</span>
                  <span className="resume-when">{relativeTime(r.closedAt)}</span>
                  <button
                    className="tab-close"
                    title={t('resume.remove')}
                    onClick={(e) => {
                      e.stopPropagation()
                      window.stellwerk.removeHistory(r.sessionId)
                    }}
                  >
                    ×
                  </button>
                </div>
                <div className="tab-meta">
                  <span className="path">{shortPath(r.cwd, home)}</span>
                  {r.branch && <span className="branch">⎇ {r.branch}</span>}
                </div>
              </li>
            ))}
            {shown.length === 0 && <li className="resume-empty">{t('resume.empty')}</li>}
          </ul>
        </div>
      </div>
      <button
        className="resume-toggle"
        aria-expanded={open}
        title={open ? t('resume.collapse') : t('resume.expand')}
        onClick={() => setOpen(!open)}
      >
        <span className="resume-glyph">↺</span>
        <span className="resume-label">{t('resume.label')}</span>
        <span className="count">{history.length}</span>
        <span className="resume-chevron">▴</span>
      </button>
    </section>
  )
}
