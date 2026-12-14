import { useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import '@fontsource/jetbrains-mono/400.css'
import '@fontsource/jetbrains-mono/700.css'
import './toast.css'
import type { Toast } from '@shared/types'
import { applyLook } from '../appearance'

void window.pitstop.getLook().then(applyLook)
window.pitstop.onLook(applyLook)

const ICON = { done: '✓', question: '?' } as const
const LABEL = { done: 'fertig', question: 'nachfrage' } as const

function Toasts(): React.JSX.Element {
  const [toasts, setToasts] = useState<Toast[]>([])
  useEffect(() => {
    const off = window.pitstop.onToasts(setToasts)
    window.pitstop.toastReady()
    return off
  }, [])

  return (
    <div className="stack">
      {toasts.map((t) => (
        <div key={t.id} className={`toast ${t.kind}`} onClick={() => window.pitstop.toastClick(t.id)}>
          <div className="icon">{ICON[t.kind]}</div>
          <div className="body">
            <div className="top">
              <span className="title">{t.title}</span>
              <span className="label">{LABEL[t.kind]}</span>
            </div>
            <div className="detail">{t.detail}</div>
            <div className="where">{t.where}</div>
          </div>
          <button
            className="close"
            title="Schließen"
            onClick={(e) => {
              e.stopPropagation()
              window.pitstop.toastDismiss(t.id)
            }}
          >
            ×
          </button>
          <div className="timer" />
        </div>
      ))}
    </div>
  )
}

createRoot(document.getElementById('root')!).render(<Toasts />)
