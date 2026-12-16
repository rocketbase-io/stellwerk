import { updateSettings, useSettings, type AutoSave } from './settings'
import { getFontSize } from '../terminal/registry'

/** Editor-Einstellungen (⌘,) – kleines Blatt über dem Editor. */
export function SettingsDialog({ onClose }: { onClose(): void }): React.JSX.Element {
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
        <div className="confirm-title">Editor-Einstellungen</div>
        <div className="es-grid">
          <label>Schriftgröße</label>
          <div className="es-row">
            <select
              autoFocus
              value={s.fontSize ?? ''}
              onChange={(e) => updateSettings({ fontSize: e.target.value ? Number(e.target.value) : null })}
            >
              <option value="">Wie Terminal ({getFontSize()} px)</option>
              {[11, 12, 13, 14, 15, 16, 17, 18, 20, 22].map((n) => (
                <option key={n} value={n}>
                  {n} px
                </option>
              ))}
            </select>
          </div>

          <label>Einrückung</label>
          <div className="es-row">
            <select
              value={s.insertSpaces ? 'spaces' : 'tabs'}
              onChange={(e) => updateSettings({ insertSpaces: e.target.value === 'spaces' })}
            >
              <option value="spaces">Leerzeichen</option>
              <option value="tabs">Tabs</option>
            </select>
            <select value={s.tabSize} onChange={(e) => updateSettings({ tabSize: Number(e.target.value) })}>
              {[2, 4, 8].map((n) => (
                <option key={n} value={n}>
                  Breite {n}
                </option>
              ))}
            </select>
          </div>
          <span className="es-help">Gilt für neue Dateien – sonst erkannt bzw. aus .editorconfig.</span>

          <label>Automatisch speichern</label>
          <div className="es-row">
            <select
              value={s.autoSave}
              onChange={(e) => updateSettings({ autoSave: e.target.value as AutoSave })}
            >
              <option value="off">Aus</option>
              <option value="delay">Nach 1 Sekunde</option>
              <option value="focus">Beim Verlassen des Editors</option>
            </select>
          </div>

          <Check
            label="Beim Speichern formatieren (Prettier des Projekts)"
            on={s.formatOnSave}
            set={(v) => updateSettings({ formatOnSave: v })}
          />
          <Check label="Zeilen umbrechen" on={s.wordWrap} set={(v) => updateSettings({ wordWrap: v })} />
          <Check label="Minimap" on={s.minimap} set={(v) => updateSettings({ minimap: v })} />
          <Check
            label="Leerzeichen anzeigen"
            on={s.whitespace}
            set={(v) => updateSettings({ whitespace: v })}
          />
          <Check
            label="Git-Änderungen am Rand"
            on={s.gitGutter}
            set={(v) => updateSettings({ gitGutter: v })}
          />
        </div>
        <div className="confirm-actions">
          <span className="side-spacer" />
          <button className="pill-btn primary" onClick={onClose}>
            Fertig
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
