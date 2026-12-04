import { useState } from 'react'
import type { ResumeEntry } from '@shared/types'
import { relativeTime, resumeName, shortPath } from '../format'

const COLLAPSED = 5

export function ResumeList({
  history,
  home,
}: {
  history: ResumeEntry[]
  home: string
}): React.JSX.Element | null {
  const [open, setOpen] = useState(true)
  const [all, setAll] = useState(false)
  if (history.length === 0) return null
  const shown = all ? history : history.slice(0, COLLAPSED)

  return (
    <section className="resume">
      <button className="section-title" onClick={() => setOpen(!open)}>
        <span>{open ? '▾' : '▸'} Wiederaufnehmen</span>
        <span className="count">{history.length}</span>
      </button>
      {open && (
        <ul>
          {shown.map((r) => (
            <li
              key={r.sessionId}
              className="resume-item"
              title={`claude --resume ${r.sessionId}\n${r.cwd}`}
              onClick={() => void window.pitstop.createTab({ cwd: r.cwd, resumeSessionId: r.sessionId })}
            >
              <div className="tab-row">
                <span className="tool-icon tool-claude">✳</span>
                <span className="tab-name">{resumeName(r, home)}</span>
                <button
                  className="tab-close"
                  title="Aus der Liste entfernen"
                  onClick={(e) => {
                    e.stopPropagation()
                    window.pitstop.removeHistory(r.sessionId)
                  }}
                >
                  ×
                </button>
              </div>
              <div className="tab-meta">
                <span className="path">{shortPath(r.cwd, home)}</span>
                {r.branch && <span className="branch">⎇ {r.branch}</span>}
                <span className="when">{relativeTime(r.closedAt)}</span>
              </div>
            </li>
          ))}
          {history.length > COLLAPSED && (
            <li>
              <button className="more" onClick={() => setAll(!all)}>
                {all ? 'weniger' : `${history.length - COLLAPSED} weitere`}
              </button>
            </li>
          )}
        </ul>
      )}
    </section>
  )
}
