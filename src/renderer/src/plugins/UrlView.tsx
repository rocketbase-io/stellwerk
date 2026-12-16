import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { PluginViewInfo, UrlViewState } from '@shared/plugins'

/**
 * Eingebettete Website. Die Seite selbst liegt als eigene Ansicht über dem Fenster (`main/plugins/urlViews.ts`);
 * hier steht nur der Platzhalter, der ihre Fläche meldet. Dialoge und Ziehen blenden sie aus, sonst lägen sie darunter.
 */
export function UrlView({
  view,
  groupId,
  onManage,
}: {
  view: PluginViewInfo
  groupId: string | null
  onManage(): void
}): React.JSX.Element {
  const { t } = useTranslation('plugins')
  const slot = useRef<HTMLDivElement>(null)
  const [state, setState] = useState<UrlViewState | null>(null)
  const [missing, setMissing] = useState(false)
  const { key } = view
  const failed = state?.error ?? null

  useEffect(
    () => window.stellwerk.onPluginUrlState((s) => s.key === key && s.groupId === groupId && setState(s)),
    [key, groupId],
  )

  useEffect(() => {
    let alive = true
    const place = (): void => {
      const el = slot.current
      if (!el) return
      const covered =
        failed !== null ||
        document.querySelector('.overlay') !== null ||
        /\bresizing/.test(document.body.className)
      const r = el.getBoundingClientRect()
      void window.stellwerk
        .pluginUrlShow(key, groupId, covered ? null : { x: r.x, y: r.y, width: r.width, height: r.height })
        .then((ok) => alive && setMissing(!ok))
        .catch(() => alive && setMissing(true))
    }
    place()
    const size = new ResizeObserver(place)
    if (slot.current) size.observe(slot.current)
    const dom = new MutationObserver((list) => {
      if (
        list.some(
          (m) =>
            m.type === 'attributes' ||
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
      alive = false
      size.disconnect()
      dom.disconnect()
      cls.disconnect()
      void window.stellwerk.pluginUrlShow(key, groupId, null)
    }
  }, [key, groupId, failed])

  const go = (what: 'back' | 'reload' | 'home' | 'external'): void =>
    window.stellwerk.pluginUrlNavigate(key, groupId, what)
  return (
    <div className="plugin-view">
      <div className="pl-bar">
        <button
          className="icon-btn"
          title={t('view.back')}
          disabled={!state?.canGoBack}
          onClick={() => go('back')}
        >
          ‹
        </button>
        <button
          className={`icon-btn ${state?.loading ? 'pl-loading' : ''}`}
          title={t('view.reload')}
          onClick={() => go('reload')}
        >
          ↻
        </button>
        <button className="icon-btn" title={t('view.home')} onClick={() => go('home')}>
          ⌂
        </button>
        <span className="pl-url" title={state?.url}>
          {state?.title || state?.url}
        </span>
        <button className="icon-btn" title={t('view.openLink')} onClick={() => go('external')}>
          ↗
        </button>
      </div>
      <div className="pl-slot" ref={slot}>
        {missing ? (
          <div className="pl-empty">
            <p>{t('view.noUrl')}</p>
            <button className="pill-btn" onClick={onManage}>
              {t('view.openSettings')}
            </button>
          </div>
        ) : failed ? (
          <div className="pl-empty">
            <p>{t('view.loadFailed', { error: failed })}</p>
            <button className="pill-btn" onClick={() => go('reload')}>
              {t('view.reload')}
            </button>
          </div>
        ) : (
          <div className="pl-empty">{t('view.loading')}</div>
        )}
      </div>
    </div>
  )
}
