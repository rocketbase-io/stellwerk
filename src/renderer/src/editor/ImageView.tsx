import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { ImageFile } from '@shared/types'
import { locale } from '@shared/i18n'
import { IS_MAC } from '../format'
import { baseName } from './tree'

const sizeLabel = (bytes: number): string => {
  const mb = bytes >= 1024 * 1024
  const n = bytes / (mb ? 1024 * 1024 : 1024)
  return `${n.toLocaleString(locale(), { maximumFractionDigits: mb || n < 10 ? 1 : 0 })} ${mb ? 'MB' : 'KB'}`
}

/**
 * Bilddatei im Editor: eingepasst auf Schachbrett (Transparenz), Klick wechselt zur Originalgröße.
 * Ändert sich die Datei auf der Platte, hängt `state.ts` (`syncFromDisk`) die Ansicht neu ein. `fallback` = kein lesbares Bild.
 */
export function ImageView({
  groupId,
  path,
  fallback,
}: {
  groupId: string
  path: string
  fallback: React.ReactNode
}): React.JSX.Element | null {
  const { t } = useTranslation('editor')
  const [image, setImage] = useState<ImageFile | null | undefined>(undefined)
  const [dim, setDim] = useState<{ w: number; h: number } | null>(null)
  const [full, setFull] = useState(false)
  useEffect(() => {
    let gone = false
    window.stellwerk
      .filesImage(groupId, path)
      .catch(() => null)
      .then((r) => {
        if (!gone) setImage(r)
      })
    return () => {
      gone = true
    }
  }, [groupId, path])

  if (image === undefined) return null
  if (image === null) return <>{fallback}</>
  return (
    <div className="image-view">
      <div className={`image-stage ${full ? 'full' : ''}`}>
        <img
          src={image.src}
          alt={baseName(path)}
          title={full ? t('view.imageFit') : t('view.imageFull')}
          draggable={false}
          onClick={() => setFull(!full)}
          onLoad={(e) => setDim({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight })}
          onError={() => setImage(null)}
        />
      </div>
      <div className="image-info">
        <span>
          {dim && `${dim.w} × ${dim.h} px · `}
          {sizeLabel(image.size)}
        </span>
        <button className="pill-btn" onClick={() => window.stellwerk.revealFile(groupId, path)}>
          {IS_MAC ? t('view.revealInFinder') : t('view.revealInFolder')}
        </button>
      </div>
    </div>
  )
}
