import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { RemoteDevice } from '@shared/remote'
import { askDialog } from '../dialogs/store'
import { DeviceIcon } from './icons'
import { useRemote } from './state'
import './remote.css'

/** Geräte im lokalen Netz: einschalten, koppeln, Kopplung aufheben. */
export function Devices(): React.JSX.Element {
  const { t } = useTranslation('remote')
  const remote = useRemote()
  const [name, setName] = useState<string | null>(null)
  const [address, setAddress] = useState('')
  const paired = remote.devices.filter((d) => d.paired)
  // Nur solange diese Ansicht offen ist, nimmt das Gerät Kopplungen an.
  useEffect(() => {
    window.stellwerk.remotePairable(true)
    return () => window.stellwerk.remotePairable(false)
  }, [])
  const found = remote.devices.filter((d) => !d.paired)

  const saveName = (): void => {
    if (name !== null && name.trim() !== remote.deviceName) window.stellwerk.remoteSet({ name: name.trim() })
    setName(null)
  }
  const unpair = async (d: RemoteDevice): Promise<void> => {
    const r = await askDialog({
      kind: 'warning',
      message: t('devices.unpairAsk', { device: d.name }),
      detail: t('devices.unpairDetail'),
      buttons: [
        { id: 'cancel', label: t('devices.cancel') },
        { id: 'ok', label: t('devices.unpair'), role: 'danger' },
      ],
      cancel: 'cancel',
    })
    if (r === 'ok') window.stellwerk.remoteUnpair(d.id)
  }

  return (
    <div className="rmt-devices">
      <div className="rmt-inner">
        <header className="rmt-head">
          <div>
            <h2>
              {t('devices.title')} <span className="rmt-beta">{t('devices.beta')}</span>
            </h2>
            <p>{t('devices.intro')}</p>
            <p className="rmt-beta-note">{t('devices.betaNote')}</p>
          </div>
          <label className="rmt-switch">
            <input
              type="checkbox"
              checked={remote.enabled}
              onChange={(e) => window.stellwerk.remoteSet({ enabled: e.target.checked })}
            />
            <span>{t(remote.enabled ? 'devices.on' : 'devices.off')}</span>
          </label>
        </header>

        {remote.error && (
          <p className="rmt-error" role="alert">
            <span>{remote.error}</span>
            <button className="rmt-btn" onClick={() => window.stellwerk.remoteClearError()}>
              {t('devices.dismiss')}
            </button>
          </p>
        )}

        <section className="rmt-card">
          <h3>{t('devices.thisDevice')}</h3>
          <div className="rmt-field">
            <label htmlFor="rmt-name">{t('devices.name')}</label>
            <input
              id="rmt-name"
              value={name ?? remote.deviceName}
              maxLength={60}
              onChange={(e) => setName(e.target.value)}
              onBlur={saveName}
              onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
            />
          </div>
          {remote.enabled && remote.port !== null && (
            <p className="rmt-note">
              {t('devices.reachable', {
                addresses:
                  remote.addresses.map((a) => `${a}:${remote.port}`).join(', ') || `…:${remote.port}`,
              })}
            </p>
          )}
          <p className="rmt-note">{t('devices.security')}</p>
        </section>

        {remote.enabled && (
          <>
            <section className="rmt-card">
              <h3>{t('devices.paired')}</h3>
              {paired.length === 0 && <p className="rmt-note">{t('devices.nonePaired')}</p>}
              <ul className="rmt-list">
                {paired.map((d) => (
                  <li key={d.id}>
                    <DeviceIcon size={16} />
                    <span className="rmt-dev-name">{d.name}</span>
                    <span className={`rmt-status ${d.status}`}>{t(`devices.status.${d.status}`)}</span>
                    <span className="rmt-bar-fill" />
                    <button className="rmt-btn" onClick={() => void unpair(d)}>
                      {t('devices.unpair')}
                    </button>
                  </li>
                ))}
              </ul>
            </section>

            <section className="rmt-card">
              <h3>{t('devices.found')}</h3>
              <p className="rmt-note">{t('devices.pairHint')}</p>
              {found.length === 0 && <p className="rmt-note">{t('devices.noneFound')}</p>}
              <ul className="rmt-list">
                {found.map((d) => (
                  <li key={d.id}>
                    <DeviceIcon size={16} />
                    <span className="rmt-dev-name">{d.name}</span>
                    <span className="rmt-bar-fill" />
                    <button
                      className="rmt-btn primary"
                      disabled={!!remote.pairing}
                      onClick={() => window.stellwerk.remotePair(d.id)}
                    >
                      {t('devices.pair')}
                    </button>
                  </li>
                ))}
              </ul>
              <form
                className="rmt-field"
                onSubmit={(e) => {
                  e.preventDefault()
                  if (address.trim()) window.stellwerk.remoteConnect(address.trim())
                }}
              >
                <label htmlFor="rmt-address">{t('devices.manual')}</label>
                <input
                  id="rmt-address"
                  value={address}
                  placeholder="192.168.1.20:51234"
                  onChange={(e) => setAddress(e.target.value)}
                />
                <button className="rmt-btn" type="submit" disabled={!address.trim()}>
                  {t('devices.connect')}
                </button>
              </form>
            </section>
          </>
        )}
      </div>
    </div>
  )
}
