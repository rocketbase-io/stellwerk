import { useTranslation } from 'react-i18next'
import { DeviceIcon } from './icons'
import { useRemote } from './state'

/** Eintrag unten in der Seitenleiste: Geräte-Ansicht; zeigt, wie viele gekoppelte Geräte gerade erreichbar sind. */
export function RemoteEntry({
  active,
  onOpen,
}: {
  active: boolean
  onOpen(): void
}): React.JSX.Element | null {
  const { t } = useTranslation('remote')
  const remote = useRemote()
  // Solange die Funktion aus ist, steht sie nur im Menü – die Seitenleiste bleibt, wie sie war.
  if (!remote.enabled) return null
  const online = remote.devices.filter((d) => d.status === 'online').length
  const watched = remote.watchers.length
  return (
    <button
      className={`time-entry rmt-entry ${active ? 'active' : ''}`}
      onClick={onOpen}
      title={t('entry.title')}
    >
      <span className="te-icon">
        <DeviceIcon size={16} />
      </span>
      <span className="te-label">{t('entry.label')}</span>
      {watched > 0 && <span className="te-live rmt-watched" title={t('entry.watched', { count: watched })} />}
      <span className="te-total">{t('entry.online', { count: online })}</span>
    </button>
  )
}
