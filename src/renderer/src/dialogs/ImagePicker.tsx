import { useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { isImagePath } from '@shared/images'
import { baseName } from '@shared/paths'
import { systemPickerKey } from './paths'

const MAX_SHOWN = 300
/** Was wie ein Logo heißt, steht vorn. */
const LIKELY = [/(^|\/)[^/]*logo[^/]*$/i, /(^|\/)[^/]*(app|touch)?-?icon[^/]*$/i, /(^|\/)favicon[^/]*$/i]
const rank = (p: string): number => {
  const i = LIKELY.findIndex((re) => re.test(p))
  return i < 0 ? LIKELY.length : i
}

/** Logo des Projekts wählen: alle Bilder des Projekts als Kacheln, mit Filter. */
export function ImagePicker({
  groupId,
  onDone,
}: {
  groupId: string
  onDone(path: string | null): void
}): React.JSX.Element {
  const { t } = useTranslation('shell')
  const [files, setFiles] = useState<string[] | null>(null)
  const [query, setQuery] = useState('')
  useEffect(() => {
    let gone = false
    window.stellwerk
      .filesList(groupId)
      .catch(() => ({ files: [] as string[] }))
      .then(({ files: all }) => {
        if (gone) return
        const images = all.filter(isImagePath)
        setFiles(images.sort((a, b) => rank(a) - rank(b) || a.length - b.length || a.localeCompare(b)))
      })
    return () => {
      gone = true
    }
  }, [groupId])
  const shown = useMemo(() => {
    const q = query.trim().toLowerCase()
    return (files ?? []).filter((f) => f.toLowerCase().includes(q))
  }, [files, query])

  return (
    <>
      <div className="dialog-title">{t('image.title')}</div>
      <input
        data-autofocus
        className="folder-input"
        value={query}
        placeholder={t('image.placeholder')}
        aria-label={t('image.placeholder')}
        spellCheck={false}
        onChange={(e) => setQuery(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && shown[0]) onDone(shown[0])
        }}
      />
      <div className="image-grid">
        {shown.slice(0, MAX_SHOWN).map((f) => (
          <Tile key={f} groupId={groupId} path={f} onPick={() => onDone(f)} />
        ))}
        {files && !shown.length && <div className="folder-empty">{t('image.none')}</div>}
      </div>
      <div className="dialog-actions">
        <button
          className="dialog-btn plain"
          onClick={() => void window.stellwerk.pickProjectLogo(groupId).then((p) => p && onDone(p))}
        >
          {t(systemPickerKey())}
        </button>
        <span className="side-spacer" />
        <button className="dialog-btn" onClick={() => onDone(null)}>
          {t('folder.cancel')}
        </button>
      </div>
    </>
  )
}

function Tile({
  groupId,
  path,
  onPick,
}: {
  groupId: string
  path: string
  onPick(): void
}): React.JSX.Element {
  const ref = useRef<HTMLButtonElement>(null)
  const [src, setSrc] = useState<string | null>(null)
  // Bild erst laden, wenn die Kachel in Sicht kommt.
  useEffect(() => {
    let gone = false
    const io = new IntersectionObserver((seen) => {
      if (!seen.some((x) => x.isIntersecting)) return
      io.disconnect()
      void window.stellwerk
        .filesImage(groupId, path)
        .then((r) => !gone && setSrc(r?.src ?? null))
        .catch(() => undefined)
    })
    io.observe(ref.current!)
    return () => {
      gone = true
      io.disconnect()
    }
  }, [groupId, path])
  return (
    <button ref={ref} className="image-tile" title={path} onClick={onPick}>
      <span className="image-thumb">{src && <img src={src} alt="" draggable={false} />}</span>
      <span className="image-name">{baseName(path)}</span>
      <span className="image-dir">{path.slice(0, Math.max(0, path.length - baseName(path).length - 1))}</span>
    </button>
  )
}
