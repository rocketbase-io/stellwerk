import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { previewUrl } from '@shared/preview'

/**
 * Vorschau einer HTML-Datei: der gespeicherte Stand samt Skripten, Stilen und Bildern aus dem Projekt, in einem eigenen
 * Rahmen ohne Netz (`main/files/preview.ts`). Lädt neu, sobald sich im Projekt etwas ändert.
 */
export function HtmlView({ groupId, path }: { groupId: string; path: string }): React.JSX.Element {
  const { t } = useTranslation('editor')
  const [stamp, setStamp] = useState(1)

  useEffect(() => {
    let timer = 0
    const off = window.stellwerk.onFilesChanged((e) => {
      if (e.groupId !== groupId || e.paths.every((p) => /(^|\/)\.git\//.test(p))) return
      window.clearTimeout(timer)
      timer = window.setTimeout(() => setStamp((n) => n + 1), 250)
    })
    return () => {
      window.clearTimeout(timer)
      off()
    }
  }, [groupId])

  return (
    <div className="html-view">
      <iframe
        key={stamp}
        title={path}
        src={previewUrl(groupId, path, stamp)}
        sandbox="allow-scripts allow-same-origin"
      />
      <div className="image-info">
        <span>{t('view.htmlOffline')}</span>
        <button className="pill-btn" onClick={() => setStamp((n) => n + 1)}>
          {t('view.htmlReload')}
        </button>
      </div>
    </div>
  )
}
