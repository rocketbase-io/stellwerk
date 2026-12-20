import { useTranslation } from 'react-i18next'
import { BrandMark } from '../BrandMark'

const WEBSITE = 'https://stellwerkide.app'

/** „Über stellwerk“. Eigener Dialog, weil das Fenster von macOS keine anklickbare Adresse zeigt. */
export function AboutDialog({ version, onDone }: { version: string; onDone(): void }): React.JSX.Element {
  const { t } = useTranslation('app')
  return (
    <>
      <BrandMark className="about-mark" />
      <div className="about-name">stellwerk</div>
      <div className="about-version">{t('about.version', { version })}</div>
      <div className="about-company">© 2026 rocketbase.io software productions GmbH</div>
      <div>Philipp Hiller & Marten Prieß</div>
      <button className="about-link" title={WEBSITE} onClick={() => window.stellwerk.openExternal(WEBSITE)}>
        {WEBSITE.replace('https://', '')}
      </button>
      <button className="dialog-btn primary" data-autofocus onClick={onDone}>
        {t('dialog.ok')}
      </button>
    </>
  )
}
