import { useEffect } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import type { GitChoice } from './actions'

interface Props {
  /** Leiste unter der Kopfzeile der Git-Sicht (dort stehen auch Pull und Push); die Seitenleiste ist dafür zu schmal. */
  slot: HTMLElement | null
  title: string
  /** Was man über den Eintrag wissen sollte: letzter Commit, Upstream … */
  info?: (string | null)[]
  choices: GitChoice[]
  onClose(): void
}

/** Aktionsfeld zum gewählten Eintrag: jede Aktion als Satz, der sagt, was passiert. */
export function Choices(p: Props): React.JSX.Element | null {
  const { t } = useTranslation('git')
  const { onClose } = p
  useEffect(() => {
    const key = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [onClose])
  if (!p.slot) return null
  const info = (p.info ?? []).filter((l): l is string => !!l)
  return createPortal(
    <div className="git-choices">
      <div className="git-choices-head">
        <span className="git-choices-title">{p.title}</span>
        {info.map((l) => (
          <span key={l} className="git-choices-info">
            {l}
          </span>
        ))}
      </div>
      <div className="git-choices-row">
        {p.choices.map((c) => (
          <button
            key={c.id}
            className={`pill-btn git-choice ${c.primary ? 'primary' : ''} ${c.danger ? 'danger' : ''}`}
            title={c.hint}
            onClick={() => {
              onClose()
              c.run()
            }}
          >
            {c.label}
          </button>
        ))}
        <button className="git-text-btn" onClick={onClose}>
          {t('view.close')}
        </button>
      </div>
    </div>,
    p.slot,
  )
}
