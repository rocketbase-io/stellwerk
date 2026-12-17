import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { PinIcon } from './PinBar'
import { pinTarget, type BrowserAction, type BrowserState, type PinnedLink } from '@shared/types'

/**
 * Eingebauter Browser eines Tabs. Die Seite liegt als eigene Ansicht über dem Fenster (`main/browser/BrowserViews.ts`);
 * hier stehen Leiste und Platzhalter, der ihre Fläche meldet. Dialoge (`.overlay`) und Ziehen blenden sie aus.
 */
export function BrowserView({
  tabId,
  pins,
  docked,
  onDock,
  onClose,
}: {
  tabId: string
  pins: PinnedLink[]
  /** Steht als Spalte neben dem Terminal. */
  docked: boolean
  onDock(side: boolean): void
  /** Spalte schließen (nur neben dem Terminal; sonst führt „Zurück“ zum Terminal). */
  onClose?(): void
}): React.JSX.Element {
  const { t } = useTranslation('shell')
  const slot = useRef<HTMLDivElement>(null)
  const [state, setState] = useState<BrowserState | null>(null)
  const failed = state?.error ?? null

  useEffect(() => window.stellwerk.onBrowserState((s) => s.tabId === tabId && setState(s)), [tabId])

  useEffect(() => {
    const place = (): void => {
      const el = slot.current
      if (!el) return
      const covered =
        failed !== null ||
        document.querySelector('.overlay') !== null ||
        /\bresizing/.test(document.body.className)
      const r = el.getBoundingClientRect()
      window.stellwerk.browserShow(
        tabId,
        covered ? null : { x: r.x, y: r.y, width: r.width, height: r.height },
      )
    }
    place()
    const size = new ResizeObserver(place)
    if (slot.current) size.observe(slot.current)
    const dom = new MutationObserver((list) => {
      if (
        list.some((m) =>
          [...m.addedNodes, ...m.removedNodes].some(
            (n) => n instanceof Element && (n.matches('.overlay') || n.querySelector('.overlay')),
          ),
        )
      )
        place()
    })
    dom.observe(document.body, { childList: true, subtree: true })
    const cls = new MutationObserver(place)
    cls.observe(document.body, { attributes: true, attributeFilter: ['class'] })
    return () => {
      size.disconnect()
      dom.disconnect()
      cls.disconnect()
      window.stellwerk.browserShow(tabId, null)
    }
  }, [tabId, failed])

  const go = (what: BrowserAction): void => window.stellwerk.browserNavigate(tabId, what)
  const url = state?.url ?? ''
  const target = state ? pinTarget(state) : null
  // Angeheftet gilt auch für die ursprüngliche Adresse, solange eine Anmeldung davorsteht.
  const pinnedUrl = pins.find((p) => p.url === url || p.url === target?.url)?.url ?? null
  const pinned = pinnedUrl !== null
  const togglePin = (): void => {
    if (pinnedUrl) window.stellwerk.unpinLink(tabId, pinnedUrl)
    else if (target) window.stellwerk.pinLink(tabId, target.url, target.title)
  }

  return (
    <div className="plugin-view browser-view">
      <div className="pl-bar">
        <button
          className="icon-btn"
          title={t('browser.back')}
          disabled={!state?.canGoBack}
          onClick={() => go('back')}
        >
          ‹
        </button>
        <button
          className="icon-btn"
          title={t('browser.forward')}
          disabled={!state?.canGoForward}
          onClick={() => go('forward')}
        >
          ›
        </button>
        <button
          className={`icon-btn ${state?.loading ? 'pl-loading' : ''}`}
          title={t('browser.reload')}
          onClick={() => go('reload')}
        >
          ↻
        </button>
        <span className="pl-url" title={url}>
          {state?.title && <span className="bv-title">{state.title}</span>}
          <span className="bv-url">{url}</span>
        </span>
        <button
          className={`pill-btn bv-pin ${pinned ? 'on' : ''}`}
          disabled={!url}
          title={pinned ? t('browser.unpinTitle') : t('browser.pinTitle')}
          onClick={togglePin}
        >
          <PinIcon />
          {pinned ? t('browser.pinned') : t('browser.pin')}
        </button>
        <button
          className="icon-btn"
          disabled={!url}
          title={`${t('browser.openExternal')}: ${url}`}
          onClick={() => go('external')}
        >
          ↗
        </button>
        <button
          className="icon-btn"
          title={docked ? t('browser.undock') : t('browser.dock')}
          onClick={() => onDock(!docked)}
        >
          {docked ? '⤢' : '◫'}
        </button>
        {docked && onClose && (
          <button className="icon-btn" title={t('browser.close')} onClick={onClose}>
            ×
          </button>
        )}
      </div>
      <div className="pl-slot" ref={slot}>
        {failed ? (
          <div className="pl-empty">
            <p>{t('browser.loadFailed', { error: failed })}</p>
            <button className="pill-btn" onClick={() => go('reload')}>
              {t('browser.reload')}
            </button>
          </div>
        ) : (
          <div className="pl-empty">{t('browser.loading')}</div>
        )}
      </div>
    </div>
  )
}
