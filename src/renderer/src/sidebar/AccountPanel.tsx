import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { locale } from '@shared/i18n'
import type { AccountInfo, LimitInfo } from '@shared/types'
import { levelClass, planLabel, relativeTime, resetLabel, resetShort } from '../format'

function useNow(intervalMs: number): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), intervalMs)
    return () => clearInterval(t)
  }, [intervalMs])
  return now
}

const BLOCKS = 80

/** Balken aus Blockzeichen, der jede Breite füllt: zwei Teile mit prozentualer Breite, Überstand abgeschnitten. */
function Bar({ pct }: { pct: number | null }): React.JSX.Element {
  const p = Math.min(100, Math.max(0, pct ?? 0))
  return (
    <span className={`limit-bar ${pct === null ? 'unknown' : levelClass(pct)}`}>
      <span className="limit-fill" style={{ width: `${p}%` }}>
        {'█'.repeat(BLOCKS)}
      </span>
      <span className="limit-rest">{'░'.repeat(BLOCKS)}</span>
    </span>
  )
}

/** Eine Zeile je Limit: Name, Balken, Prozent, Reset. Details im Tooltip. */
function Limit({
  label,
  limit,
  now,
}: {
  label: string
  limit: LimitInfo | null
  now: number
}): React.JSX.Element {
  const { t } = useTranslation('shell')
  const expired = limit?.resetsAt != null && limit.resetsAt <= now
  // Nach dem Reset ist der alte Wert überholt, den neuen kennen wir erst nach der nächsten Claude-Antwort
  // – also „–“ statt einer erfundenen 0 %.
  const shown = expired ? null : (limit?.utilization ?? null)
  const title = expired ? t('account.expired') : limit?.resetsAt ? resetLabel(limit.resetsAt, now) : undefined
  return (
    <div className="limit-row" title={title}>
      <span className="limit-label">{label}</span>
      <Bar pct={shown} />
      <span className="limit-pct">{shown === null ? '–' : `${Math.round(shown)} %`}</span>
      <span className="limit-reset">
        {expired ? t('account.new') : limit?.resetsAt ? resetShort(limit.resetsAt, now) : ''}
      </span>
    </div>
  )
}

export function AccountPanel({ account }: { account: AccountInfo }): React.JSX.Element {
  const { t } = useTranslation('shell')
  const now = useNow(30_000)
  if (!account.loggedIn) {
    return (
      <section className="account">
        <div className="account-head">
          <span className="account-plan">Claude</span>
          <span className="muted">{t('account.notLoggedIn')}</span>
        </div>
      </section>
    )
  }
  const plan = planLabel(account)
  const old = account.fetchedAt !== null && now - account.fetchedAt > 15 * 60_000
  return (
    <section className="account">
      <div className="account-head">
        <span className="account-plan">Claude{plan ? ` · ${plan}` : ''}</span>
        <span
          className="who"
          title={[account.displayName, account.email, account.organizationName].filter(Boolean).join('\n')}
        >
          {account.displayName ?? account.email}
        </span>
        {account.fetchedAt && (
          <span
            className={`stale ${old ? 'old' : ''}`}
            title={t('account.fetchedAt', { date: new Date(account.fetchedAt).toLocaleString(locale()) })}
          >
            {relativeTime(account.fetchedAt, now)}
          </span>
        )}
      </div>
      <Limit label={t('account.fiveHour')} limit={account.fiveHour} now={now} />
      <Limit label={t('account.week')} limit={account.sevenDay} now={now} />
    </section>
  )
}
