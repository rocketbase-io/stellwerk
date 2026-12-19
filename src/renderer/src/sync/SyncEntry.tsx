import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { DeviceIcon } from '../remote/icons'
import '../remote/remote.css'
import { takeHere, useSync } from './state'
import './sync.css'

/** Zwei Pfeile im Kreis. */
export function SyncIcon({ size = 16 }: { size?: number }): React.JSX.Element {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.3"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M13.5 8a5.5 5.5 0 0 1-9.8 3.4M2.5 8a5.5 5.5 0 0 1 9.8-3.4" />
      <path d="M12.6 2v2.8H9.8M3.4 14v-2.8h2.8" />
    </svg>
  )
}

/** Eintrag unten in der Seitenleiste, solange der Sync an ist: wo gerade gearbeitet wird. */
export function SyncEntry({ active, onOpen }: { active: boolean; onOpen(): void }): React.JSX.Element | null {
  const { t } = useTranslation('sync')
  const sync = useSync()
  if (sync.status === 'off') return null
  const trouble = sync.status === 'error' || sync.status === 'offline' || sync.missing.length > 0
  return (
    <button
      className={`time-entry ${active ? 'active' : ''}`}
      onClick={onOpen}
      title={sync.error ?? t('entryTitle')}
    >
      <span className="te-icon">
        <SyncIcon />
      </span>
      <span className="te-label">{t('entry')}</span>
      {trouble && <span className="te-live sync-trouble" />}
      <span className="te-total">
        {sync.busy
          ? t(`busy.${sync.busy}`)
          : sync.status === 'offline' || sync.status === 'error'
            ? t(`status.${sync.status}`)
            : sync.active && !sync.active.here
              ? sync.active.name
              : ''}
      </span>
    </button>
  )
}

/** Über dem Terminal, solange auf einem anderen Gerät gearbeitet wird. Weggeklickt bleibt er bis zum nächsten Wechsel. */
export function SyncBanner(): React.JSX.Element | null {
  const { t } = useTranslation('sync')
  const { active, status, busy } = useSync()
  const [dismissed, setDismissed] = useState<string | null>(null)
  if (active?.here && dismissed) setDismissed(null)
  if (status === 'off' || !active || active.here || dismissed === active.name) return null
  return (
    <div className="rmt-banner sync-banner" role="status">
      <DeviceIcon />
      <span>{t('banner.elsewhere', { device: active.name })}</span>
      <button className="rmt-btn primary" disabled={busy === 'take'} onClick={() => void takeHere()}>
        {t(busy === 'take' ? 'busy.take' : 'take.button')}
      </button>
      <button className="rmt-btn" onClick={() => setDismissed(active.name)}>
        {t('banner.dismiss')}
      </button>
    </div>
  )
}
