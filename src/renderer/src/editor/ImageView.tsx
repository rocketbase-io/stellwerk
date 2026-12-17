import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { locale } from '@shared/i18n'
import type { ImageFile } from '@shared/types'
import { IS_MAC } from '../format'
import type { monaco } from './monaco'
import { baseName } from './tree'

const sizeLabel = (bytes: number): string => {
  const mb = bytes >= 1024 * 1024
  const n = bytes / (mb ? 1024 * 1024 : 1024)
  return `${n.toLocaleString(locale(), { maximumFractionDigits: mb || n < 10 ? 1 : 0 })} ${mb ? 'MB' : 'KB'}`
}

/**
 * Bild eingepasst auf Schachbrett (Transparenz), Klick wechselt zur Originalgröße. Darunter Beschriftung, Maße und
 * Dateigröße.
 */
export function ImageStage({
  image,
  label,
  onError,
  children,
}: {
  image: ImageFile
  label?: string
  onError?(): void
  children?: React.ReactNode
}): React.JSX.Element {
  const { t } = useTranslation('editor')
  const [dim, setDim] = useState<{ w: number; h: number } | null>(null)
  const [full, setFull] = useState(false)
  return (
    <div className="image-view">
      <div className={`image-stage ${full ? 'full' : ''}`}>
        <img
          src={image.src}
          alt=""
          title={full ? t('view.imageFit') : t('view.imageFull')}
          draggable={false}
          onClick={() => setFull(!full)}
          onLoad={(e) => setDim({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight })}
          onError={onError}
        />
      </div>
      <div className="image-info">
        <span>
          {label && <b>{label}</b>}
          {dim && `${dim.w} × ${dim.h} px · `}
          {sizeLabel(image.size)}
        </span>
        {children}
      </div>
    </div>
  )
}

/** Zwei Stände eines Bilds nebeneinander; null = gibt es in diesem Stand nicht. */
export function ImageDiff({
  original,
  modified,
  labels,
}: {
  original: ImageFile | null
  modified: ImageFile | null
  labels: [string, string]
}): React.JSX.Element {
  const { t } = useTranslation('editor')
  const side = (image: ImageFile | null, label: string): React.JSX.Element => (
    <div className="image-side">
      {image ? (
        <ImageStage key={image.src.length} image={image} label={label} />
      ) : (
        <div className="editor-empty">
          <div className="empty-sub">{t('view.imageMissing', { label })}</div>
        </div>
      )}
    </div>
  )
  return (
    <div className="image-diff">
      {side(original, labels[0])}
      {side(modified, labels[1])}
    </div>
  )
}

/**
 * Bilddatei im Editor, mit `diff` neben dem Stand des letzten Commits. Ändert sich die Datei auf der Platte, hängt
 * `state.ts` (`syncFromDisk`) die Ansicht neu ein. `fallback` = kein lesbares Bild.
 */
export function ImageView({
  groupId,
  path,
  diff,
  fallback,
}: {
  groupId: string
  path: string
  diff: boolean
  fallback: React.ReactNode
}): React.JSX.Element | null {
  const { t } = useTranslation('editor')
  const [image, setImage] = useState<ImageFile | null | undefined>(undefined)
  const [head, setHead] = useState<ImageFile | null | undefined>(undefined)
  useEffect(() => {
    let gone = false
    void window.stellwerk
      .filesImage(groupId, path)
      .catch(() => null)
      .then((r) => !gone && setImage(r))
    return () => {
      gone = true
    }
  }, [groupId, path])
  useEffect(() => {
    if (!diff) return
    let gone = false
    void window.stellwerk
      .filesImage(groupId, path, true)
      .catch(() => null)
      .then((r) => !gone && setHead(r))
    return () => {
      gone = true
    }
  }, [groupId, path, diff])

  if (image === undefined || (diff && head === undefined)) return null
  if (image === null) return <>{fallback}</>
  if (diff)
    return (
      <ImageDiff
        original={head ?? null}
        modified={image}
        labels={[t('view.imageCommitted'), t('view.imageCurrent')]}
      />
    )
  return (
    <ImageStage image={image} onError={() => setImage(null)}>
      <button className="pill-btn" onClick={() => window.stellwerk.revealFile(groupId, path)}>
        {IS_MAC ? t('view.revealInFinder') : t('view.revealInFolder')}
      </button>
    </ImageStage>
  )
}

/** Text eines Modells, nach Tippen kurz verzögert. Je Modell neu einhängen (`key`). */
export function useModelText(model: monaco.editor.ITextModel, delay = 200): string {
  const [text, setText] = useState(() => model.getValue())
  useEffect(() => {
    let timer = 0
    const sub = model.onDidChangeContent(() => {
      window.clearTimeout(timer)
      timer = window.setTimeout(() => !model.isDisposed() && setText(model.getValue()), delay)
    })
    return () => {
      window.clearTimeout(timer)
      sub.dispose()
    }
  }, [model, delay])
  return text
}

/** Vorschau einer SVG-Datei aus dem Text im Editor (als <img>, also ohne Skripte und Nachladen). */
export function SvgPreview({
  model,
  path,
}: {
  model: monaco.editor.ITextModel
  path: string
}): React.JSX.Element {
  const { t } = useTranslation('editor')
  const text = useModelText(model)
  const [broken, setBroken] = useState<string | null>(null)
  if (!text.trim() || broken === text)
    return (
      <div className="editor-empty">
        <div className="empty-title">{baseName(path)}</div>
        <div className="empty-sub">{t('view.svgBroken')}</div>
      </div>
    )
  const image = {
    src: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(text)}`,
    size: new Blob([text]).size,
  }
  return <ImageStage image={image} onError={() => setBroken(text)} />
}
