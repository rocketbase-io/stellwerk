import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { MAX_RUNS, type RunProfile } from '@shared/run'

/** Startprofile in den Projekt-Einstellungen: Vorschläge aus dem Projekt übernehmen und anpassen. */
export function RunSettings({
  groupId,
  value,
  onChange,
}: {
  groupId: string
  value: RunProfile[]
  onChange(v: RunProfile[]): void
}): React.JSX.Element {
  const { t } = useTranslation('shell')
  const [found, setFound] = useState<Omit<RunProfile, 'id'>[]>([])
  /** Profile mit ausgeklappten Angaben (Ordner, Umgebung, Adresse). */
  const [open, setOpen] = useState<string[]>([])
  // Nur was Vorschläge ausschließt – nicht bei jedem Tastendruck im Namen neu suchen.
  const sig = JSON.stringify(value.map((r) => [r.command, r.dir]))
  useEffect(() => {
    let gone = false
    const timer = window.setTimeout(() => {
      void window.stellwerk
        .runSuggestions(groupId, value)
        .then((s) => !gone && setFound(s))
        .catch(() => undefined)
    }, 250)
    return () => {
      gone = true
      window.clearTimeout(timer)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [groupId, sig])

  const add = (p: Omit<RunProfile, 'id'>): void =>
    onChange([...value, { ...p, id: crypto.randomUUID().slice(0, 8) }])
  const patch = (id: string, change: Partial<RunProfile>): void =>
    onChange(value.map((r) => (r.id === id ? { ...r, ...change } : r)))

  return (
    <div className="field">
      <span>{t('run.profiles')}</span>
      {value.map((r) => {
        const more = open.includes(r.id)
        return (
          <div key={r.id} className="run-edit">
            <div className="run-edit-row">
              <input
                className="run-edit-name"
                value={r.name}
                placeholder={t('run.name')}
                aria-label={t('run.name')}
                onChange={(e) => patch(r.id, { name: e.target.value })}
              />
              <input
                className="run-edit-command"
                value={r.command}
                placeholder="pnpm run dev"
                aria-label={t('run.command')}
                spellCheck={false}
                onChange={(e) => patch(r.id, { command: e.target.value })}
              />
              <button
                type="button"
                className={`pill-btn ${more ? 'on' : ''}`}
                aria-expanded={more}
                onClick={() => setOpen((o) => (more ? o.filter((x) => x !== r.id) : [...o, r.id]))}
              >
                {t('run.more')}
              </button>
              <button
                type="button"
                className="icon-btn"
                title={t('run.remove')}
                aria-label={t('run.remove')}
                onClick={() => onChange(value.filter((x) => x.id !== r.id))}
              >
                ×
              </button>
            </div>
            {more && (
              <div className="run-edit-more">
                <label>
                  <span>{t('run.dir')}</span>
                  <input
                    value={r.dir}
                    placeholder={t('run.dirPlaceholder')}
                    spellCheck={false}
                    onChange={(e) => patch(r.id, { dir: e.target.value })}
                  />
                </label>
                <label>
                  <span>{t('run.url')}</span>
                  <input
                    value={r.url}
                    placeholder={t('run.urlPlaceholder')}
                    spellCheck={false}
                    onChange={(e) => patch(r.id, { url: e.target.value })}
                  />
                </label>
                <label>
                  <span>{t('run.env')}</span>
                  <textarea
                    rows={3}
                    value={r.env}
                    placeholder={'SPRING_PROFILES_ACTIVE=local\nPORT=3001'}
                    spellCheck={false}
                    onChange={(e) => patch(r.id, { env: e.target.value })}
                  />
                </label>
              </div>
            )}
          </div>
        )
      })}
      {value.length < MAX_RUNS && (
        <div className="run-suggest">
          {found.map((s) => (
            <button
              key={`${s.dir}|${s.command}`}
              type="button"
              className="pill-btn"
              title={[s.command, s.dir].filter(Boolean).join('\n')}
              onClick={() => add(s)}
            >
              + {s.name} <code>{s.command}</code>
            </button>
          ))}
          <button
            type="button"
            className="pill-btn"
            onClick={() => add({ name: '', command: '', dir: '', env: '', url: '' })}
          >
            + {t('run.custom')}
          </button>
        </div>
      )}
      <small>{t('run.profilesHint')}</small>
    </div>
  )
}
