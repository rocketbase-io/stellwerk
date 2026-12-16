import { useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import '@fontsource/jetbrains-mono/400.css'
import '@fontsource/jetbrains-mono/700.css'
import '@fontsource/inter/400.css'
import '@fontsource/inter/500.css'
import '@fontsource/inter/600.css'
import '@fontsource/barlow-semi-condensed/600.css'
import '@fontsource/barlow-semi-condensed/700.css'
import './toast.css'
import type { Toast } from '@shared/types'
import { applyLook } from '../appearance'

window.stellwerk.onLook(applyLook)

const ICON = { done: '✓', question: '?' } as const
const LABEL = { done: 'fertig', question: 'nachfrage' } as const

function Toasts(): React.JSX.Element {
  const [toasts, setToasts] = useState<Toast[]>([])
  useEffect(() => {
    const off = window.stellwerk.onToasts(setToasts)
    window.stellwerk.toastReady()
    return off
  }, [])

  return (
    <div className="stack">
      {toasts.map((t) => (
        <div key={t.id} className={`toast ${t.kind}`} onClick={() => window.stellwerk.toastClick(t.id)}>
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
              window.stellwerk.toastDismiss(t.id)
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

// Erst Stil und Sprache, dann rendern.
void window.stellwerk.getLook().then((look) => {
  applyLook(look)
  createRoot(document.getElementById('root')!).render(<Toasts />)
})
