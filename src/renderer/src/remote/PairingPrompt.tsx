import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useRemote } from './state'
import './remote.css'

/**
 * Kopplung: beide Geräte zeigen denselben Code, der Mensch vergleicht und bestätigt auf beiden. Liegt über allem
 * (`.overlay`), damit auch eine eingehende Anfrage sichtbar ist, egal welche Sicht offen ist.
 */
export function PairingPrompt(): React.JSX.Element | null {
  const { t } = useTranslation('remote')
  const pairing = useRemote().pairing
  // Der Dialog kann mitten ins Tippen fallen: bestätigen geht erst nach einem Moment, und nichts hat den Fokus,
  // das eine Taste auslösen könnte.
  const [readyFor, setReadyFor] = useState<string | null>(null)
  const shown = pairing ? `${pairing.deviceId}:${pairing.code}` : null
  useEffect(() => {
    if (!shown) return
    const timer = setTimeout(() => setReadyFor(shown), 1500)
    return () => clearTimeout(timer)
  }, [shown])
  if (!pairing) return null
  const ready = readyFor === shown
  const code = `${pairing.code.slice(0, 3)} ${pairing.code.slice(3)}`
  return (
    <div className="overlay rmt-pair-back">
      <div className="rmt-pair" role="dialog" aria-modal="true" aria-label={t('pair.title')}>
        <h3>{t('pair.title')}</h3>
        <p>{t('pair.with', { device: pairing.deviceName })}</p>
        <p className="rmt-note">{t('pair.id', { id: pairing.deviceId.slice(0, 8) })}</p>
        <p className="rmt-code" aria-label={pairing.code.split('').join(' ')}>
          {code}
        </p>
        <p className="rmt-note">{t(pairing.confirmed ? 'pair.waiting' : 'pair.compare')}</p>
        <div className="rmt-pair-buttons">
          <button className="rmt-btn" onClick={() => window.stellwerk.remotePairAnswer(false)}>
            {t('pair.cancel')}
          </button>
          {!pairing.confirmed && (
            <button
              className="rmt-btn primary"
              disabled={!ready}
              onClick={() => window.stellwerk.remotePairAnswer(true)}
            >
              {t('pair.confirm')}
            </button>
          )}
        </div>
      </div>
    </div>
  )
}
