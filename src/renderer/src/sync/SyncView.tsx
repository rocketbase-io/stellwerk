import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { locale } from '@shared/i18n'
import type { SyncResult } from '@shared/sync'
import { askDialog } from '../dialogs/store'
import { takeHere, useSync } from './state'
import '../remote/remote.css'
import './sync.css'

/** Sync zwischen eigenen Geräten: einrichten, beitreten, hier weitermachen, beenden. */
export function SyncView(): React.JSX.Element {
  const { t } = useTranslation('sync')
  const sync = useSync()
  const [error, setError] = useState<string | null>(null)
  const shown = error ?? sync.error
  const run = async (action: Promise<SyncResult | null>): Promise<void> => {
    setError(null)
    const r = await action
    if (r && !r.ok) setError(r.error)
  }
  return (
    <div className="rmt-devices">
      <div className="rmt-inner">
        <header className="rmt-head">
          <div>
            <h2>
              {t('title')} <span className="rmt-beta">{t('beta')}</span>
            </h2>
            <p>{t('intro')}</p>
          </div>
        </header>
        {shown && (
          <p className="rmt-error" role="alert">
            <span>{shown}</span>
            {error ? (
              <button className="rmt-btn" onClick={() => setError(null)}>
                {t('close')}
              </button>
            ) : (
              <button className="rmt-btn" onClick={() => window.stellwerk.syncNow()}>
                {t('retry')}
              </button>
            )}
          </p>
        )}
        {sync.status === 'off' ? <Setup run={run} /> : <Running run={run} />}
        <section className="rmt-card">
          <h3>{t('what.title')}</h3>
          <p className="rmt-note">{t('what.included')}</p>
          <p className="rmt-note">{t('what.excluded')}</p>
          <p className="rmt-note">{t('what.encrypted')}</p>
        </section>
      </div>
    </div>
  )
}

type Run = (action: Promise<SyncResult | null>) => Promise<void>

function Setup({ run }: { run: Run }): React.JSX.Element {
  const { t } = useTranslation('sync')
  const sync = useSync()
  const [code, setCode] = useState('')
  const [server, setServer] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const go = async (action: Promise<SyncResult>): Promise<void> => {
    setBusy(true)
    await run(action)
    setBusy(false)
  }
  return (
    <>
      <section className="rmt-card">
        <h3>{t('create.title')}</h3>
        <p className="rmt-note">{t('create.text')}</p>
        <div className="rmt-field">
          <label htmlFor="sync-server">{t('create.server')}</label>
          <input
            id="sync-server"
            value={server ?? sync.server}
            spellCheck={false}
            onChange={(e) => setServer(e.target.value)}
          />
        </div>
        <div className="sync-buttons">
          <button
            className="rmt-btn primary"
            disabled={busy}
            onClick={() => void go(window.stellwerk.syncCreate(server ?? sync.server))}
          >
            {t('create.button')}
          </button>
        </div>
      </section>
      <section className="rmt-card">
        <h3>{t('join.title')}</h3>
        <p className="rmt-note">{t('join.text')}</p>
        <form
          className="rmt-field"
          onSubmit={(e) => {
            e.preventDefault()
            if (code.trim() && !busy) void go(window.stellwerk.syncJoin(code))
          }}
        >
          <input
            className="sync-code-input"
            aria-label={t('join.code')}
            placeholder="XXXX-XXXX-…"
            value={code}
            spellCheck={false}
            autoComplete="off"
            onChange={(e) => setCode(e.target.value)}
          />
          <button className="rmt-btn primary" type="submit" disabled={busy || !code.trim()}>
            {t('join.button')}
          </button>
        </form>
      </section>
    </>
  )
}

function Running({ run }: { run: Run }): React.JSX.Element {
  const { t } = useTranslation('sync')
  const sync = useSync()
  const [code, setCode] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)
  const status = sync.status === 'off' ? 'status.starting' : (`status.${sync.status}` as const)

  const leave = async (): Promise<void> => {
    const r = await askDialog({
      kind: 'question',
      message: t('leave.ask'),
      detail: t('leave.detail'),
      buttons: [
        { id: 'cancel', label: t('cancel') },
        { id: 'erase', label: t('leave.erase'), role: 'danger' },
        { id: 'here', label: t('leave.here') },
      ],
      cancel: 'cancel',
    })
    if (r === 'here' || r === 'erase') await run(window.stellwerk.syncLeave(r === 'erase'))
  }
  return (
    <>
      <section className="rmt-card">
        <h3>
          {sync.active
            ? sync.active.here
              ? t('active.here')
              : t('active.elsewhere', { device: sync.active.name })
            : t(status)}
        </h3>
        <p className="rmt-note">
          {t(sync.active && !sync.active.here ? 'active.takeHint' : 'active.hereHint')}
        </p>
        <p className="rmt-note">
          {sync.busy
            ? t(`busy.${sync.busy}`)
            : sync.at
              ? t('active.last', { time: new Date(sync.at).toLocaleTimeString(locale()) })
              : t(status)}
          {sync.skipped > 0 ? ` · ${t('active.skipped', { count: sync.skipped })}` : ''}
        </p>
        <div className="sync-buttons">
          {sync.active && !sync.active.here && (
            <button
              className="rmt-btn primary"
              disabled={sync.busy === 'take'}
              onClick={() => void takeHere()}
            >
              {t('take.button')}
            </button>
          )}
          <button className="rmt-btn" onClick={() => window.stellwerk.syncNow()}>
            {t('now')}
          </button>
          <button className="rmt-btn" onClick={() => void leave()}>
            {t('leave.button')}
          </button>
        </div>
      </section>

      {sync.missing.length > 0 && (
        <section className="rmt-card">
          <h3>{t('missing.title')}</h3>
          <p className="rmt-note">{t('missing.text')}</p>
          <ul className="rmt-list">
            {sync.missing.map((p) => (
              <li key={p.id}>
                <span className="rmt-dev-name">{p.name}</span>
                <span className="sync-path" title={p.path}>
                  {p.repo ?? p.path}
                </span>
                <span className="rmt-bar-fill" />
                <button className="rmt-btn" onClick={() => void run(window.stellwerk.syncLocate(p.id))}>
                  {t('missing.choose')}
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section className="rmt-card">
        <h3>{t('code.title')}</h3>
        <p className="rmt-note">{t('code.text')}</p>
        {code && <p className="sync-code">{code}</p>}
        <div className="sync-buttons">
          {code ? (
            <>
              <button
                className="rmt-btn"
                onClick={() => void navigator.clipboard.writeText(code).then(() => setCopied(true))}
              >
                {t(copied ? 'code.copied' : 'code.copy')}
              </button>
              <button
                className="rmt-btn"
                onClick={() => {
                  setCode(null)
                  setCopied(false)
                }}
              >
                {t('code.hide')}
              </button>
            </>
          ) : (
            <button className="rmt-btn" onClick={() => void window.stellwerk.syncCode().then(setCode)}>
              {t('code.show')}
            </button>
          )}
        </div>
        <p className="rmt-note">{t('code.server', { server: sync.server })}</p>
      </section>
    </>
  )
}
