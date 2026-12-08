import { useEffect, useState } from 'react'
import type { AccountInfo, LimitInfo } from '@shared/types'
import { blockBar, levelClass, planLabel, relativeTime, resetLabel } from '../format'

function useNow(intervalMs: number): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), intervalMs)
    return () => clearInterval(t)
  }, [intervalMs])
  return now
}

function Limit({
  label,
  limit,
  now,
}: {
  label: string
  limit: LimitInfo | null
  now: number
}): React.JSX.Element {
  const expired = limit?.resetsAt !== null && limit?.resetsAt !== undefined && limit.resetsAt <= now
  const pct = limit?.utilization ?? null
  // Nach dem Reset ist der Cache überholt. Den echten Wert kennen wir nicht (Claude ruft ihn nur
  // gelegentlich neu ab) – also „–“ statt einer erfundenen 0 %.
  const shown = expired ? null : pct
  return (
    <div className="limit">
      <div className="limit-row">
        <span className="limit-label">{label}</span>
        <span className={`limit-bar ${shown === null ? 'unknown' : levelClass(shown)}`}>
          {blockBar(shown ?? 0)}
        </span>
        <span className="limit-pct">{shown === null ? '–' : `${Math.round(shown)} %`}</span>
      </div>
      {limit?.resetsAt && (
        <div
          className="limit-reset"
          title={expired ? 'In Claude `/usage` aufrufen, dann wird der Wert neu abgerufen.' : undefined}
        >
          {expired ? 'zurückgesetzt – aktueller Wert unbekannt' : resetLabel(limit.resetsAt, now)}
        </div>
      )}
    </div>
  )
}

export function AccountPanel({ account }: { account: AccountInfo }): React.JSX.Element {
  const now = useNow(30_000)
  if (!account.loggedIn) {
    return (
      <section className="account">
        <div className="section-title static">Claude</div>
        <div className="muted">Nicht angemeldet – im Terminal `claude` starten und `/login`.</div>
      </section>
    )
  }
  const plan = planLabel(account)
  return (
    <section className="account">
      <div className="section-title static">
        <span>Claude{plan ? ` · ${plan}` : ''}</span>
      </div>
      <div className="who" title={[account.email, account.organizationName].filter(Boolean).join('\n')}>
        {account.displayName ?? account.email}
      </div>
      <Limit label="5h" limit={account.fiveHour} now={now} />
      <Limit label="Woche" limit={account.sevenDay} now={now} />
      {account.fetchedAt && (
        <div
          className={`stale ${now - account.fetchedAt > 15 * 60_000 ? 'old' : ''}`}
          title="Wert aus Claudes Cache – Claude ruft ihn nur gelegentlich neu ab (z. B. beim Start oder nahe am Limit)."
        >
          Stand {relativeTime(account.fetchedAt, now)}
        </div>
      )}
    </section>
  )
}
