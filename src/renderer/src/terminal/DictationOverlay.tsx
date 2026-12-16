import { useEffect } from 'react'
import { useTranslation } from 'react-i18next'
import { cancelDictation, finishDictation, useDictation } from './dictation'

const ERROR_KEYS = [
  'missing',
  'mic-denied',
  'speech-denied',
  'killed',
  'unsupported',
  'unavailable',
  'no-input',
] as const
type ErrorKey = (typeof ERROR_KEYS)[number]
const isKnown = (c: string): c is ErrorKey => (ERROR_KEYS as readonly string[]).includes(c)

/**
 * Während diktiert wird der Live-Text (bzw. ein Fehler) über der Terminal-Leiste; der Knopf steht in
 * `TerminalFooter.tsx`. Enter fügt ein (ohne abzusenden), Esc bricht ab.
 */
export function DictationOverlay(): React.JSX.Element | null {
  const { t } = useTranslation('shell')
  const d = useDictation()
  const running = d.phase !== 'idle'

  useEffect(() => {
    if (!running) return
    // Vor xterm abfangen (Capture), sonst gingen Enter/Esc an die Shell bzw. an Claude.
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Enter' && !e.shiftKey && !e.altKey) finishDictation()
      else if (e.key === 'Escape') cancelDictation()
      else return
      e.preventDefault()
      e.stopPropagation()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [running])

  if (d.error)
    return (
      <div className="dictation dictation-error" role="alert" onClick={cancelDictation}>
        <span className="dictation-mic">{micIcon}</span>
        <span className="dictation-text">
          {isKnown(d.error.code)
            ? t(`dictation.error.${d.error.code}`)
            : t('dictation.error.other', { text: d.error.text })}
        </span>
      </div>
    )

  if (running)
    return (
      <div className={`dictation dictation-live ${d.phase}`} role="status" aria-live="polite">
        <span className="dictation-rec" />
        <span className={`dictation-text ${d.text ? '' : 'muted'}`}>
          {d.text ||
            (d.phase === 'starting'
              ? t('dictation.starting')
              : d.phase === 'stopping'
                ? t('dictation.finishing')
                : t('dictation.listening'))}
        </span>
        <span className="dictation-hint">{t('dictation.hint')}</span>
        <button className="pill-btn primary" disabled={d.phase === 'stopping'} onClick={finishDictation}>
          {t('dictation.insert')}
        </button>
        <button className="icon-btn" title={t('dictation.cancel')} onClick={cancelDictation}>
          ✕
        </button>
      </div>
    )

  return null
}

export const micIcon = (
  <svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true">
    <rect x="9" y="3" width="6" height="11" rx="3" />
    <path d="M5 11a7 7 0 0 0 14 0M12 18v3M9 21h6" />
  </svg>
)
