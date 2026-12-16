import { useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { I18nextProvider, useTranslation } from 'react-i18next'
import { i18n } from '@shared/i18n'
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

function Toasts(): React.JSX.Element {
  const { t } = useTranslation('shell')
  const [toasts, setToasts] = useState<Toast[]>([])
  useEffect(() => {
    const off = window.stellwerk.onToasts(setToasts)
    window.stellwerk.toastReady()
    return off
  }, [])

  return (
    <div className="stack">
      {toasts.map((toast) => (
        <div
          key={toast.id}
          className={`toast ${toast.kind}`}
          data-pc={toast.color ?? undefined}
          onClick={() => window.stellwerk.toastClick(toast.id)}
        >
          <div className="icon">{ICON[toast.kind]}</div>
          <div className="body">
            <div className="top">
              <span className="title">{toast.title}</span>
              <span className="label">{t(`toast.${toast.kind}`)}</span>
            </div>
            <div className="detail">{toast.detail}</div>
            <div className="where">{toast.where}</div>
          </div>
          <button
            className="close"
            title={t('toast.close')}
            onClick={(e) => {
              e.stopPropagation()
              window.stellwerk.toastDismiss(toast.id)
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
  document.title = i18n.t('shell:toast.windowTitle')
  createRoot(document.getElementById('root')!).render(
    <I18nextProvider i18n={i18n}>
      <Toasts />
    </I18nextProvider>,
  )
})
