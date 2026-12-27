import { useTranslation } from 'react-i18next'
import { hostLabel, type HostRef } from '@shared/host'
import { useHostState } from '../hosts'

/** Zeigt am Projekt, auf welchem Rechner es liegt und ob die Verbindung steht; ein Klick verbindet neu. */
export function HostChip({ host }: { host: HostRef }): React.JSX.Element {
  const { t } = useTranslation('shell')
  const state = useHostState(host)!
  const label = hostLabel(host)
  const down = state.status === 'auth' || state.status === 'no-node' || state.status === 'error'
  const title = [`${label}: ${t(`hosts.status.${state.status}`)}`, state.message, down && t('hosts.retry')]
    .filter(Boolean)
    .join('\n')
  return (
    <span
      className={`host-chip ${state.status}`}
      title={title}
      onClick={(e) => {
        if (!down) return
        e.stopPropagation()
        window.stellwerk.hostRetry(host)
      }}
    >
      <svg viewBox="0 0 16 16" aria-hidden="true">
        {host.kind === 'container' ? (
          <path d="M2.5 5.5 8 2.75l5.5 2.75v5L8 13.25 2.5 10.5zM2.5 5.5 8 8.25l5.5-2.75M8 8.25v5" />
        ) : (
          <path d="M2.5 3.5h11v3.5h-11zM2.5 9h11v3.5h-11zM4.75 5.25h.5M4.75 10.75h.5" />
        )}
      </svg>
      <span className="host-chip-name">{label}</span>
    </span>
  )
}
