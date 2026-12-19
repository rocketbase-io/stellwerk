import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { PluginInfo, PluginState } from '@shared/plugins'
import { appViews, setEntryHidden, useHiddenEntries, usePlugins } from './state'

const DOT: Record<PluginState, string> = {
  off: 'dot-off',
  ready: 'dot-idle',
  running: 'dot-done',
  failed: 'dot-failed',
  consent: 'dot-question',
  invalid: 'dot-failed',
}

/** Plugins verwalten: ein- und ausschalten, Rechte, Einstellungen, Protokoll. */
export function PluginManager(): React.JSX.Element {
  const { t } = useTranslation('plugins')
  const { plugins } = usePlugins()
  const [repo, setRepo] = useState('')
  const [installing, setInstalling] = useState(false)
  const install = async (): Promise<void> => {
    setInstalling(true)
    try {
      await window.stellwerk.pluginInstall(repo)
    } finally {
      setInstalling(false)
    }
  }
  return (
    <div className="plugin-view plugin-manager">
      <div className="pm-inner">
        <header className="pm-head">
          <div>
            <h2>{t('manage.title')}</h2>
            <p>{t('manage.lead')}</p>
          </div>
          <form
            className="pm-add"
            onSubmit={(e) => {
              e.preventDefault()
              void install()
            }}
          >
            <input
              value={repo}
              placeholder={t('manage.repoPlaceholder')}
              aria-label={t('manage.repoPlaceholder')}
              spellCheck={false}
              onChange={(e) => setRepo(e.target.value)}
            />
            <button type="submit" className="pill-btn primary" disabled={!repo.trim() || installing}>
              {installing ? t('manage.installing') : t('manage.install')}
            </button>
            <button
              type="button"
              className="pill-btn"
              onClick={() => void window.stellwerk.pluginAddFolder()}
            >
              {t('manage.loadFolder')}
            </button>
          </form>
        </header>
        {plugins.length === 0 && <p className="pl-empty">{t('manage.empty')}</p>}
        {plugins.map((p) => (
          <PluginCard key={p.id} p={p} />
        ))}
      </div>
    </div>
  )
}

function PluginCard({ p }: { p: PluginInfo }): React.JSX.Element {
  const { t } = useTranslation('plugins')
  const [log, setLog] = useState<string[] | null>(null)
  const api = window.stellwerk
  const entries = appViews(usePlugins()).filter((v) => v.key.startsWith(`plugin:${p.id}/`))
  const hidden = useHiddenEntries()
  const logOpen = log !== null
  // Offenes Protokoll mitlaufen lassen.
  useEffect(() => {
    if (!logOpen) return
    const timer = setInterval(() => void window.stellwerk.pluginLog(p.id).then(setLog), 2000)
    return () => clearInterval(timer)
  }, [logOpen, p.id])

  const permission = (x: string): string => {
    if (x === 'project:read') return t('permission.projectRead')
    if (x === 'tabs:read') return t('permission.tabsRead')
    if (x === 'terminal:create') return t('permission.terminalCreate')
    if (x === 'secrets') return t('permission.secrets')
    return t('permission.exec', { command: x.replace(/^exec:/, '') })
  }
  const on = p.state !== 'off' && p.state !== 'consent' && p.state !== 'invalid'
  return (
    <article className="pm-card">
      <div className="pm-title">
        <span className={`dot ${DOT[p.state]}`} />
        <strong>{p.name}</strong>
        <span className="pm-meta">
          {[p.version, p.author, t(`manage.source.${p.source}`), t(`manage.state.${p.state}`)]
            .filter(Boolean)
            .join(' · ')}
        </span>
        <span className="side-spacer" />
        {p.state !== 'invalid' && (
          <button
            className={`pill-btn ${on ? '' : 'primary'}`}
            onClick={() => void api.pluginSetEnabled(p.id, !on)}
          >
            {p.state === 'consent' ? t('manage.review') : on ? t('manage.off') : t('manage.on')}
          </button>
        )}
      </div>
      {p.description && <p className="pm-desc">{p.description}</p>}
      {p.error && <p className="pl-message error">{p.error}</p>}
      {p.origin && <p className="pm-origin">{p.origin}</p>}
      <p className="pm-perms">
        {p.permissions.length ? p.permissions.map(permission).join(' · ') : t('manage.noPermissions')}
      </p>
      {p.themes.length > 0 && (
        <p className="pm-perms" title={t('manage.themesHint')}>
          {t('manage.themes', { names: p.themes.join(', ') })}
        </p>
      )}
      {entries.length > 0 && (
        <div className="pm-settings">
          {entries.map((v) => (
            <label key={v.key} className="pm-setting">
              <span>{t('manage.showEntry', { title: v.title })}</span>
              <input
                type="checkbox"
                checked={!hidden.includes(v.key)}
                onChange={(e) => setEntryHidden(v.key, !e.target.checked)}
              />
            </label>
          ))}
        </div>
      )}
      {p.settings.length > 0 && p.state !== 'off' && (
        <div className="pm-settings">
          {p.settings.map((s) => (
            <Setting key={s.key} id={p.id} s={s} />
          ))}
        </div>
      )}
      {p.warnings.length > 0 && (
        <details className="pm-warnings">
          <summary>{t('manage.warnings')}</summary>
          <ul>
            {p.warnings.map((w) => (
              <li key={w}>{w}</li>
            ))}
          </ul>
        </details>
      )}
      <div className="pm-actions">
        <button
          className="link-btn"
          aria-expanded={logOpen}
          onClick={() => (logOpen ? setLog(null) : void api.pluginLog(p.id).then(setLog))}
        >
          {t('manage.log')}
        </button>
        {p.homepage && (
          <button className="link-btn" onClick={() => api.openExternal(p.homepage!)}>
            {t('manage.homepage')}
          </button>
        )}
        {(on || p.source === 'folder') && (
          <button className="link-btn" onClick={() => void api.pluginReload(p.id)}>
            {t('manage.reload')}
          </button>
        )}
        {p.source === 'github' && (
          <button className="link-btn" onClick={() => void api.pluginUpdate(p.id)}>
            {t('manage.update')}
          </button>
        )}
        {p.source !== 'builtin' && (
          <button className="link-btn" onClick={() => void api.pluginRemove(p.id)}>
            {t('manage.remove')}
          </button>
        )}
      </div>
      {logOpen && <pre className="pm-log">{log.length ? log.join('\n') : t('manage.logEmpty')}</pre>}
    </article>
  )
}

function Setting({ id, s }: { id: string; s: PluginInfo['settings'][number] }): React.JSX.Element {
  const { t } = useTranslation('plugins')
  const [draft, setDraft] = useState<string | null>(null)
  const set = (v: string | number | boolean | null): void => {
    void window.stellwerk.pluginSetSetting(id, s.key, v)
    setDraft(null)
  }
  const commit = (): void => {
    if (draft === null) return
    if (s.type === 'number') {
      const n = Number(draft.replace(',', '.'))
      if (draft.trim() && Number.isFinite(n)) set(n)
      else setDraft(null)
    } else set(draft)
  }
  return (
    <label className="pm-setting">
      <span>
        {s.title}
        {s.description && <small>{s.description}</small>}
      </span>
      {s.type === 'boolean' ? (
        <input type="checkbox" checked={s.value === true} onChange={(e) => set(e.target.checked)} />
      ) : s.type === 'select' ? (
        <select value={String(s.value)} onChange={(e) => set(e.target.value)}>
          {s.options.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
      ) : s.type === 'secret' ? (
        <span className="pm-secret">
          <input
            type="password"
            autoComplete="off"
            placeholder={s.value ? t('manage.secretSet') : t('manage.secretEmpty')}
            value={draft ?? ''}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && draft && commit()}
          />
          <button className="pill-btn" disabled={!draft} onClick={commit}>
            {t('manage.save')}
          </button>
          {s.value === true && (
            <button className="pill-btn" onClick={() => set(null)}>
              {t('manage.clear')}
            </button>
          )}
        </span>
      ) : (
        <input
          type="text"
          inputMode={s.type === 'number' ? 'decimal' : undefined}
          value={draft ?? String(s.value)}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => e.key === 'Enter' && commit()}
        />
      )}
    </label>
  )
}
