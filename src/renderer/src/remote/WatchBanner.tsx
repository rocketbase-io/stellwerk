import { useTranslation } from 'react-i18next'
import { DeviceIcon } from './icons'
import { useRemote, watchersOf } from './state'
import './remote.css'

/** Über dem eigenen Terminal: ein anderes Gerät liest mit oder steuert – mit Knopf zum Trennen. */
export function WatchBanner({ tabId }: { tabId: string | null }): React.JSX.Element | null {
  const { t } = useTranslation('remote')
  const remote = useRemote()
  const watchers = tabId ? watchersOf(remote, tabId) : []
  if (!tabId || !watchers.length) return null
  const lead = watchers.find((w) => w.mode === 'control') ?? watchers[0]
  return (
    <div className="rmt-banner" role="status">
      <DeviceIcon />
      <span>{t(`banner.${lead.mode}`, { device: lead.deviceName })}</span>
      <button className="rmt-btn" onClick={() => window.stellwerk.remoteKick(tabId)}>
        {t('banner.disconnect')}
      </button>
    </div>
  )
}

/** Marke in der Tab-Zeile der Seitenleiste. */
export function WatchBadge({ tabId }: { tabId: string }): React.JSX.Element | null {
  const { t } = useTranslation('remote')
  const watchers = watchersOf(useRemote(), tabId)
  if (!watchers.length) return null
  const control = watchers.some((w) => w.mode === 'control')
  return (
    <span className="rmt-badge" title={watchers.map((w) => w.deviceName).join(', ')}>
      <DeviceIcon size={11} />
      {t(control ? 'banner.tabControl' : 'banner.tabRead')}
    </span>
  )
}
