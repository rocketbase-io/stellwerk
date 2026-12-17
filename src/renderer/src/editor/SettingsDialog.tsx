import { useTranslation } from 'react-i18next'
import { updateSettings, useSettings, type AutoSave } from './settings'
import { getFontSize } from '../terminal/registry'

/** Editor-Einstellungen (⌘,) – kleines Blatt über dem Editor. */
export function SettingsDialog({ onClose }: { onClose(): void }): React.JSX.Element {
  const { t } = useTranslation('editor')
  const s = useSettings()
  return (
    <div
      className="overlay"
      onMouseDown={onClose}
      onKeyDown={(e) => {
        if (e.key === 'Escape') onClose()
      }}
    >
      <div className="confirm editor-settings" onMouseDown={(e) => e.stopPropagation()}>
        <div className="confirm-title">{t('settings.title')}</div>
        <div className="es-grid">
          <label>{t('settings.fontSize')}</label>
          <div className="es-row">
            <select
              autoFocus
              value={s.fontSize ?? ''}
              onChange={(e) => updateSettings({ fontSize: e.target.value ? Number(e.target.value) : null })}
            >
              <option value="">{t('settings.likeTerminal', { size: getFontSize() })}</option>
              {[11, 12, 13, 14, 15, 16, 17, 18, 20, 22].map((n) => (
                <option key={n} value={n}>
                  {n} px
                </option>
              ))}
            </select>
          </div>

          <label>{t('palette.indentTitle')}</label>
          <div className="es-row">
            <select
              value={s.insertSpaces ? 'spaces' : 'tabs'}
              onChange={(e) => updateSettings({ insertSpaces: e.target.value === 'spaces' })}
            >
              <option value="spaces">{t('settings.spaces')}</option>
              <option value="tabs">{t('settings.tabs')}</option>
            </select>
            <select value={s.tabSize} onChange={(e) => updateSettings({ tabSize: Number(e.target.value) })}>
              {[2, 4, 8].map((n) => (
                <option key={n} value={n}>
                  {t('settings.width', { n })}
                </option>
              ))}
            </select>
          </div>
          <span className="es-help">{t('settings.indentHelp')}</span>

          <label>{t('settings.autoSave')}</label>
          <div className="es-row">
            <select
              value={s.autoSave}
              onChange={(e) => updateSettings({ autoSave: e.target.value as AutoSave })}
            >
              <option value="off">{t('settings.off')}</option>
              <option value="delay">{t('settings.afterDelay')}</option>
              <option value="focus">{t('settings.onBlur')}</option>
            </select>
          </div>

          <Check
            label={t('settings.formatOnSave')}
            on={s.formatOnSave}
            set={(v) => updateSettings({ formatOnSave: v })}
          />
          <Check
            label={t('settings.wordWrap')}
            on={s.wordWrap}
            set={(v) => updateSettings({ wordWrap: v })}
          />
          <Check label={t('settings.minimap')} on={s.minimap} set={(v) => updateSettings({ minimap: v })} />
          <Check
            label={t('settings.whitespace')}
            on={s.whitespace}
            set={(v) => updateSettings({ whitespace: v })}
          />
          <Check
            label={t('settings.gitGutter')}
            on={s.gitGutter}
            set={(v) => updateSettings({ gitGutter: v })}
          />
          <Check
            label={t('settings.compactFolders')}
            on={s.compactFolders}
            set={(v) => updateSettings({ compactFolders: v })}
          />
          <Check
            label={t('settings.previewTabs')}
            on={s.previewTabs}
            set={(v) => updateSettings({ previewTabs: v })}
          />
          <Check
            label={t('settings.inlayHints')}
            on={s.inlayHints}
            set={(v) => updateSettings({ inlayHints: v })}
          />
          <Check
            label={t('settings.codeLens')}
            on={s.codeLens}
            set={(v) => updateSettings({ codeLens: v })}
          />
          <Check
            label={t('settings.projectCheck')}
            on={s.projectCheck}
            set={(v) => updateSettings({ projectCheck: v })}
          />
        </div>
        <div className="confirm-actions">
          <span className="side-spacer" />
          <button className="pill-btn primary" onClick={onClose}>
            {t('settings.done')}
          </button>
        </div>
      </div>
    </div>
  )
}

function Check(p: { label: string; on: boolean; set(v: boolean): void }): React.JSX.Element {
  return (
    <label className="es-check">
      <input type="checkbox" checked={p.on} onChange={(e) => p.set(e.target.checked)} />
      {p.label}
    </label>
  )
}
