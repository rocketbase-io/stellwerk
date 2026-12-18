import { useEffect, useRef } from 'react'
import { useTranslation } from 'react-i18next'
import type { RemoteMode } from '@shared/remote'
import { attachOnly, fitTerm, focusTerm } from '../terminal/registry'
import { DeviceIcon } from './icons'
import { hideRemote, openRemote, useRemote } from './state'
import { takeOver } from './takeOver'
import './remote.css'

/** Terminal eines Tabs auf einem anderen Gerät: lesen oder fernsteuern. Die Session läuft dort weiter. */
export function RemoteView({ remoteId }: { remoteId: string }): React.JSX.Element {
  const { t } = useTranslation('remote')
  const remote = useRemote()
  const session = remote.sessions.find((s) => s.remoteId === remoteId) ?? null
  const tab = remote.tabs.find((x) => x.remoteId === remoteId) ?? null
  const ref = useRef<HTMLDivElement>(null)
  const mode: RemoteMode = session?.mode ?? 'read'
  const ended = !session || session.ended

  useEffect(() => {
    const el = ref.current
    if (!el) return
    attachOnly(remoteId, el)
    let frame = 0
    const fit = (): void => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => fitTerm(remoteId))
    }
    const ro = new ResizeObserver(fit)
    ro.observe(el)
    fit()
    return () => {
      cancelAnimationFrame(frame)
      ro.disconnect()
    }
  }, [remoteId])
  // Nach dem Wechsel Lesen ⇄ Steuern neu einpassen und beim Steuern gleich tippen können.
  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      fitTerm(remoteId)
      if (mode === 'control' && !ended) focusTerm(remoteId)
    })
    return () => cancelAnimationFrame(frame)
  }, [remoteId, mode, ended])

  const set = (m: RemoteMode): void => {
    if (m !== mode && !ended) openRemote(remoteId, m)
  }
  return (
    <div className="rmt-view">
      <header className={`rmt-bar ${mode === 'control' && !ended ? 'control' : ''}`}>
        <DeviceIcon size={15} />
        <span className="rmt-bar-name">{tab?.name ?? t('view.gone')}</span>
        <span className="rmt-bar-device">
          {tab ? t('view.on', { device: tab.deviceName }) : ''}
          {tab?.branch ? `  ⎇ ${tab.branch}` : ''}
        </span>
        <span className="rmt-bar-fill" />
        {ended ? (
          <span className="rmt-ended">{t(tab ? 'view.disconnected' : 'view.closed')}</span>
        ) : (
          <div className="rmt-modes" role="group">
            <button
              className={mode === 'read' ? 'on' : ''}
              title={t('view.readTitle')}
              onClick={() => set('read')}
            >
              {t('view.read')}
            </button>
            <button
              className={mode === 'control' ? 'on' : ''}
              title={t('view.controlTitle')}
              onClick={() => set('control')}
            >
              {t('view.control')}
            </button>
          </div>
        )}
        <button
          className="rmt-btn"
          disabled={!tab?.sessionId}
          title={tab?.sessionId ? t('view.takeOverTitle') : t('view.noSession')}
          onClick={() => tab && void takeOver(tab)}
        >
          {t('view.takeOver')}
        </button>
        <button className="rmt-btn" onClick={hideRemote}>
          {t('view.close')}
        </button>
      </header>
      {mode === 'read' && !ended && <p className="rmt-hint">{t('view.readHint')}</p>}
      {mode === 'control' && !ended && <p className="rmt-hint control">{t('view.controlHint')}</p>}
      <div ref={ref} className="rmt-term" onMouseDown={() => focusTerm(remoteId)} />
    </div>
  )
}
