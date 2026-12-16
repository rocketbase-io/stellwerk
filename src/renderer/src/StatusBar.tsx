import { useTranslation } from 'react-i18next'
import type { AppState } from '@shared/types'
import { dotState, formatTokens, shortPath, type DotState } from './format'

/** Status mit Text in der Leiste (Schlüssel unter `statusBar.status`). */
const STATUS = ['question', 'busy', 'done', 'idle', 'pending'] as const
type TitledDot = (typeof STATUS)[number]
const hasText = (d: DotState | null): d is TitledDot =>
  d !== null && (STATUS as readonly string[]).includes(d)

/**
 * Statusleiste unter dem Inhalt wie in einer IDE. Nur im Stil „Anwendung · IDE“ sichtbar (CSS),
 * sonst ausgeblendet – deshalb nur Angaben, die es woanders auch gibt.
 */
export function StatusBar({ app, home }: { app: AppState; home: string }): React.JSX.Element {
  const { t } = useTranslation('shell')
  const tab = app.tabs.find((t) => t.id === app.activeTabId) ?? null
  const group = tab?.groupId ? (app.groups.find((g) => g.id === tab.groupId) ?? null) : null
  const dot = tab ? dotState(tab) : null
  const busy = app.tabs.filter((t) => t.claude?.status === 'busy').length
  const context = tab?.claude?.tokens?.context
  return (
    <footer className="status-strip" aria-hidden={!tab}>
      <span className="ss-item ss-project">{group ? group.name : t('statusBar.noProject')}</span>
      {tab?.git?.branch && <span className="ss-item ss-branch">⎇ {tab.git.branch}</span>}
      {tab?.git?.worktree && <span className="ss-item">{t('worktree', { name: tab.git.worktree })}</span>}
      {tab && (
        <span className="ss-item ss-path" title={tab.cwd}>
          {shortPath(tab.cwd, home)}
        </span>
      )}
      <span className="ss-fill" />
      {busy > 0 && <span className="ss-item">{t('statusBar.working', { count: busy })}</span>}
      {context ? (
        <span className="ss-item">{t('statusBar.context', { tokens: formatTokens(context) })}</span>
      ) : null}
      {hasText(dot) && (
        <span className="ss-item">
          <span className={`dot dot-${dot}`} />
          {t(`statusBar.status.${dot}`)}
        </span>
      )}
      {tab && <span className="ss-item">{tab.process}</span>}
    </footer>
  )
}
