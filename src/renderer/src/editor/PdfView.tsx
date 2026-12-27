import { useEffect, useEffectEvent, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ZOOM_STEPS } from '@shared/zoom'
import { IS_MAC } from '../format'
import { PdfViewer, type PdfState } from './pdf'

type Failed = 'missing' | 'locked' | 'broken'

/**
 * Eine PDF: Seiten zum Blättern, Zoom, Text zum Markieren, Suche (⌘F bzw. Strg+F). `load` liefert die Bytes; null =
 * gibt es nicht. `children` stehen rechts in der Leiste.
 */
export function PdfStage({
  load,
  label,
  missing,
  onViewer,
  children,
}: {
  load(): Promise<Uint8Array | null>
  label?: string
  /** Statt der Ansicht, wenn `load` nichts liefert. */
  missing: React.ReactNode
  onViewer?(v: PdfViewer | null): void
  children?: React.ReactNode
}): React.JSX.Element {
  const { t } = useTranslation('editor')
  const host = useRef<HTMLDivElement>(null)
  const viewer = useRef<PdfViewer | null>(null)
  const input = useRef<HTMLInputElement>(null)
  const [state, setState] = useState<PdfState | null>(null)
  const [failed, setFailed] = useState<Failed | null>(null)
  const [find, setFind] = useState<string | null>(null)
  const loadNow = useEffectEvent(load)
  const report = useEffectEvent((v: PdfViewer | null) => onViewer?.(v))

  useEffect(() => {
    const el = host.current
    if (!el) return
    let gone = false
    const v = new PdfViewer(el, (s) => !gone && setState(s))
    viewer.current = v
    void loadNow()
      .catch(() => null)
      .then(async (data) => {
        if (gone) return
        if (!data) return setFailed('missing')
        const r = await v.open(data)
        if (gone) return
        if (r !== 'ok') setFailed(r)
        else report(v)
      })
    return () => {
      gone = true
      viewer.current = null
      report(null)
      v.destroy()
    }
  }, [])

  // Suche erst nach einer kurzen Pause: jede Eingabe liest sonst alle Seiten neu.
  useEffect(() => {
    if (find === null) return void viewer.current?.search('')
    const timer = window.setTimeout(() => void viewer.current?.search(find), 200)
    return () => window.clearTimeout(timer)
  }, [find])

  if (failed === 'missing') return <>{missing}</>
  const v = viewer.current
  return (
    <div
      className="pdf-view"
      onKeyDown={(e) => {
        if ((IS_MAC ? e.metaKey : e.ctrlKey) && !e.altKey && e.key.toLowerCase() === 'f') {
          e.preventDefault()
          e.stopPropagation()
          setFind((f) => f ?? '')
          requestAnimationFrame(() => input.current?.select())
        } else if (e.key === 'Escape' && find !== null) {
          e.stopPropagation()
          setFind(null)
          host.current?.focus()
        }
      }}
    >
      {find !== null && state && (
        <div className="pdf-find">
          <input
            ref={input}
            autoFocus
            value={find}
            placeholder={t('view.pdfFind')}
            spellCheck={false}
            onChange={(e) => setFind(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') v?.step(e.shiftKey ? -1 : 1)
            }}
          />
          <span className="pdf-find-count">
            {state.hits
              ? t('view.pdfHits', { hit: state.hit, hits: state.hits })
              : find.trim() && !state.searching
                ? t('view.pdfNoHits')
                : ''}
          </span>
          <button
            className="icon-btn"
            title={t('view.pdfPrev')}
            disabled={!state.hits}
            onClick={() => v?.step(-1)}
          >
            ↑
          </button>
          <button
            className="icon-btn"
            title={t('view.pdfNext')}
            disabled={!state.hits}
            onClick={() => v?.step(1)}
          >
            ↓
          </button>
          <button
            className="icon-btn"
            title={t('view.pdfCloseFind')}
            onClick={() => {
              setFind(null)
              host.current?.focus()
            }}
          >
            ×
          </button>
        </div>
      )}
      <div className="pdf-scroll" ref={host} tabIndex={0} />
      {failed && (
        <div className="editor-empty">
          <div className="empty-sub">{t(failed === 'locked' ? 'view.pdfLocked' : 'view.pdfBroken')}</div>
          {children}
        </div>
      )}
      {state && !failed && (
        <div className="image-info pdf-bar">
          <span>
            {label && <b>{label}</b>}
            {t('view.pdfPage')}
            <input
              key={state.page}
              className="pdf-page-input"
              defaultValue={state.page}
              inputMode="numeric"
              aria-label={t('view.pdfPage')}
              onFocus={(e) => e.currentTarget.select()}
              onKeyDown={(e) => {
                if (e.key !== 'Enter') return
                const n = Number.parseInt(e.currentTarget.value, 10)
                if (n >= 1) v?.goTo(n)
                e.currentTarget.blur()
              }}
              onBlur={(e) => (e.currentTarget.value = String(state.page))}
            />
            {t('view.pdfOf', { pages: state.pages })}
          </span>
          <span className="pdf-zoom">
            <button
              className="icon-btn"
              title={t('view.zoomOut')}
              disabled={state.zoom <= ZOOM_STEPS[0]}
              onClick={() => v?.zoomBy(-1)}
            >
              −
            </button>
            <span className="pdf-zoom-value">{state.zoom} %</span>
            <button
              className="icon-btn"
              title={t('view.zoomIn')}
              disabled={state.zoom >= ZOOM_STEPS[ZOOM_STEPS.length - 1]}
              onClick={() => v?.zoomBy(1)}
            >
              +
            </button>
            <button className={`pill-btn ${state.fit ? 'on' : ''}`} onClick={() => v?.setFit()}>
              {t('view.pdfFit')}
            </button>
          </span>
          {children}
        </div>
      )}
    </div>
  )
}

/** Zwei Stände einer PDF nebeneinander, gemeinsam geblättert; null = gibt es in diesem Stand nicht. */
export function PdfDiff({
  original,
  modified,
  labels,
}: {
  original: (() => Promise<Uint8Array | null>) | null
  modified: (() => Promise<Uint8Array | null>) | null
  labels: [string, string]
}): React.JSX.Element {
  const { t } = useTranslation('editor')
  const viewers = useRef<[PdfViewer | null, PdfViewer | null]>([null, null])
  const link = (i: 0 | 1, v: PdfViewer | null): void => {
    viewers.current[i] = v
    if (v) v.onScrollRatio = (ratio) => viewers.current[i === 0 ? 1 : 0]?.scrollToRatio(ratio)
  }
  const side = (i: 0 | 1, load: (() => Promise<Uint8Array | null>) | null): React.JSX.Element => {
    const none = (
      <div className="editor-empty">
        <div className="empty-sub">{t('view.imageMissing', { label: labels[i] })}</div>
      </div>
    )
    return (
      <div className="image-side">
        {load ? <PdfStage load={load} label={labels[i]} missing={none} onViewer={(v) => link(i, v)} /> : none}
      </div>
    )
  }
  return (
    <div className="image-diff">
      {side(0, original)}
      {side(1, modified)}
    </div>
  )
}

/**
 * PDF-Datei im Editor, mit `diff` neben dem Stand des letzten Commits. Ändert sich die Datei auf der Platte, hängt
 * `state.ts` (`syncFromDisk`) die Ansicht neu ein. `fallback` = keine lesbare PDF.
 */
export function PdfView({
  groupId,
  path,
  diff,
  fallback,
}: {
  groupId: string
  path: string
  diff: boolean
  fallback: React.ReactNode
}): React.JSX.Element {
  const { t } = useTranslation('editor')
  const reveal = (
    <button className="pill-btn" onClick={() => window.stellwerk.revealFile(groupId, path)}>
      {IS_MAC ? t('view.revealInFinder') : t('view.revealInFolder')}
    </button>
  )
  if (diff)
    return (
      <PdfDiff
        key="diff"
        original={() => window.stellwerk.filesPdf(groupId, path, true)}
        modified={() => window.stellwerk.filesPdf(groupId, path)}
        labels={[t('view.imageCommitted'), t('view.imageCurrent')]}
      />
    )
  return (
    <PdfStage key="one" load={() => window.stellwerk.filesPdf(groupId, path)} missing={fallback}>
      {reveal}
    </PdfStage>
  )
}
