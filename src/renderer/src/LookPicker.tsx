import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { BrandMark } from './BrandMark'
import { isDark } from './appearance'

type Mode = 'dark' | 'light'

/** Karten; Titel und Untertitel unter `lookPicker.<mode>`. */
const CARDS: Mode[] = ['dark', 'light']

/** Mini-Seitenleiste wie im Erscheinungsbild: drei Tabs mit Signal. Farben je Modus fest (`.look-card.dark/.light`). */
function Preview(): React.JSX.Element {
  return (
    <div className="look-preview" aria-hidden="true">
      {(['wait', 'busy', 'blocked'] as const).map((s, i) => (
        <div key={s} className="lp-tab">
          <span className="lp-name" style={{ width: `${[58, 44, 52][i]}%` }} />
          <span className={`lp-signal ${s}`} />
        </div>
      ))}
      <div className="lp-code">
        <span style={{ width: '70%' }} />
        <span style={{ width: '48%' }} />
      </div>
    </div>
  )
}

/** Erster Start: hell oder dunkel wählen (Aussehen sonst fest: IDE wie IntelliJ). Ein Klick schaltet sofort um, „Los geht's“ schließt dauerhaft. */
export function LookPicker({ onDone }: { onDone(): void }): React.JSX.Element {
  const { t } = useTranslation('shell')
  const [mode, setMode] = useState<Mode>(() => (isDark() ? 'dark' : 'light'))

  const pick = (m: Mode): void => {
    setMode(m)
    window.stellwerk.chooseLook(m, false)
  }
  const done = (): void => {
    window.stellwerk.chooseLook(mode, true)
    onDone()
  }

  return (
    <div className="overlay look-picker">
      <div className="confirm look-dialog" onKeyDown={(e) => e.key === 'Enter' && done()}>
        <div className="look-head">
          <BrandMark className="look-mark" />
          <div>
            <div className="look-title">{t('lookPicker.welcome')}</div>
            <div className="confirm-sub">{t('lookPicker.hint')}</div>
          </div>
        </div>
        <div className="look-cards" role="radiogroup">
          {CARDS.map((m) => (
            <button
              key={m}
              role="radio"
              aria-checked={mode === m}
              className={`look-card ${m}${mode === m ? ' on' : ''}`}
              onClick={() => pick(m)}
            >
              <Preview />
              <span className="look-card-title">{t(`lookPicker.${m}.title`)}</span>
              <span className="look-card-sub">{t(`lookPicker.${m}.sub`)}</span>
            </button>
          ))}
        </div>
        <div className="confirm-actions">
          <span className="side-spacer" />
          <button className="pill-btn primary" autoFocus onClick={done}>
            {t('lookPicker.start')}
          </button>
        </div>
      </div>
    </div>
  )
}
