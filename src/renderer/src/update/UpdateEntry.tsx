import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { releasePage, type UpdateState } from '@shared/update'
import './update.css'

/** Hinweis in der Seitenleiste, sobald eine neue Version geladen ist. Vorher und ohne Update steht hier nichts. */
export function UpdateEntry(): React.JSX.Element | null {
  const { t } = useTranslation('shell')
  const [s, setS] = useState<UpdateState | null>(null)
  useEffect(() => {
    void window.stellwerk.updateState().then((x) => setS((cur) => cur ?? x))
    return window.stellwerk.onUpdate(setS)
  }, [])
  if (s?.status !== 'ready' || !s.version) return null
  const { version } = s
  return (
    <div className="update-entry" role="status">
      <div className="update-text">
        <span className="update-title">{t('update.ready', { version })}</span>
        <button className="update-notes" onClick={() => window.stellwerk.openExternal(releasePage(version))}>
          {t('update.notes')}
        </button>
      </div>
      <button
        className="pill-btn primary"
        title={t('update.restartTitle')}
        onClick={() => window.stellwerk.installUpdate()}
      >
        {t('update.restart')}
      </button>
    </div>
  )
}
