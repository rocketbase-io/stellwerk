import { useTranslation } from 'react-i18next'
import type { RunProfile, RunState } from '@shared/run'
import type { TabGroup } from '@shared/types'
import { isActive, useRuns } from './state'

/** Startprofile unter dem Projekt in der Seitenleiste: Zustand, Port und Starten/Stoppen. */
export function RunRows({
  group,
  openId,
  onOpen,
}: {
  group: TabGroup
  /** Profil, dessen Vorschau offen ist. */
  openId: string | null
  onOpen(profileId: string): void
}): React.JSX.Element | null {
  const runs = useRuns()
  if (!group.runs.length) return null
  return (
    <ul className="run-rows">
      {group.runs.map((p) => (
        <Row
          key={p.id}
          groupId={group.id}
          profile={p}
          run={runs.find((r) => r.groupId === group.id && r.profileId === p.id) ?? null}
          open={openId === p.id}
          onOpen={() => onOpen(p.id)}
        />
      ))}
    </ul>
  )
}

const portOf = (run: RunState): string => {
  if (run.url) {
    const { port } = new URL(run.url)
    if (port) return port
  }
  return run.ports[0] ? String(run.ports[0]) : ''
}

function Row({
  groupId,
  profile,
  run,
  open,
  onOpen,
}: {
  groupId: string
  profile: RunProfile
  run: RunState | null
  open: boolean
  onOpen(): void
}): React.JSX.Element {
  const { t } = useTranslation('shell')
  const active = isActive(run)
  const port = run && active ? portOf(run) : ''
  const status = run?.status ?? 'stopped'
  const act = (action: 'start' | 'stop' | 'restart') => (e: React.MouseEvent) => {
    e.stopPropagation()
    window.stellwerk.runAction(groupId, profile.id, action)
  }
  return (
    <li
      className={`run-row ${open ? 'open' : ''} ${active ? 'active' : ''}`}
      title={[
        profile.command,
        t(`run.status.${status}`, { code: run?.exitCode ?? '' }),
        run?.url,
        run?.branch && active && t('run.onBranch', { branch: run.branch }),
      ]
        .filter(Boolean)
        .join('\n')}
      onClick={onOpen}
    >
      <span className={`run-dot ${status} ${active && !port ? 'waiting' : ''}`} />
      <span className="run-name">{profile.name}</span>
      {active && run?.branch && <span className="run-branch">⎇ {run.branch}</span>}
      {port && <span className="run-port">:{port}</span>}
      <span className="run-actions">
        {status === 'running' && (
          <button title={t('run.restart')} aria-label={t('run.restart')} onClick={act('restart')}>
            <RunIcon name="restart" />
          </button>
        )}
        {active ? (
          <button
            title={t('run.stop')}
            aria-label={t('run.stop')}
            disabled={status === 'stopping'}
            onClick={act('stop')}
          >
            <RunIcon name="stop" />
          </button>
        ) : (
          <button title={t('run.start')} aria-label={t('run.start')} onClick={act('start')}>
            <RunIcon name="start" />
          </button>
        )}
      </span>
    </li>
  )
}

const PATHS = {
  start: <path d="M5 3.2v9.6L12.6 8z" fill="currentColor" />,
  stop: <rect x="4" y="4" width="8" height="8" rx="1" fill="currentColor" />,
  restart: <path d="M12.6 6.2A5 5 0 1 0 13 8.6M12.9 3.2v3.2H9.7" />,
}
export function RunIcon({ name }: { name: keyof typeof PATHS }): React.JSX.Element {
  return (
    <svg className="run-icon" viewBox="0 0 16 16" aria-hidden="true">
      {PATHS[name]}
    </svg>
  )
}
