import { useTranslation } from 'react-i18next'
import type { PluginViewKey } from '@shared/plugins'
import type { AppState, TabGroup } from '@shared/types'
import { Counts } from './git/Counts'
import { STATUS_DOT, usePlugins } from './plugins/state'
import { dotState, formatTokens, shortPath, type DotState } from './format'

/** Status mit Text in der Leiste (Schlüssel unter `statusBar.status`). */
const STATUS = ['question', 'busy', 'done', 'idle', 'pending'] as const
type TitledDot = (typeof STATUS)[number]
const hasText = (d: DotState | null): d is TitledDot =>
  d !== null && (STATUS as readonly string[]).includes(d)

/**
 * Statusleiste unter dem Inhalt wie in einer IDE. Nur in den Stilen Classic und IDE sichtbar (CSS),
 * sonst ausgeblendet – deshalb nur Angaben, die es woanders auch gibt. Zeigt ein Plugin hier etwas an, ist sie
 * in jedem Stil da.
 */
export function StatusBar({
  app,
  home,
  away,
  onOpenView,
}: {
  app: AppState
  home: string
  /** Offen ist eine Sicht ohne Bezug zum aktiven Tab: dann gelten ihr Projekt (null = keins) statt der Angaben des Tabs. */
  away: { group: TabGroup | null } | null
  onOpenView(key: PluginViewKey): void
}): React.JSX.Element {
  const { t } = useTranslation('shell')
  const { status } = usePlugins()
  const tab = away ? null : (app.tabs.find((t) => t.id === app.activeTabId) ?? null)
  const group = away
    ? away.group
    : tab?.groupId
      ? (app.groups.find((g) => g.id === tab.groupId) ?? null)
      : null
  const cwd = tab?.cwd ?? away?.group?.cwd
  const dot = tab ? dotState(tab) : null
  const busy = app.tabs.filter((t) => t.claude?.status === 'busy').length
  const context = tab?.claude?.tokens?.context
  return (
    <footer
      className={`status-strip ${status.length ? 'has-plugins' : ''}`}
      aria-hidden={!tab && !group && !status.length}
    >
      {(group || !away) && (
        <span className="ss-item ss-project">{group ? group.name : t('statusBar.noProject')}</span>
      )}
      {tab?.git?.branch && (
        <span className="ss-item ss-branch">
          ⎇ {tab.git.branch}
          <Counts ahead={tab.git.ahead} behind={tab.git.behind} />
        </span>
      )}
      {tab?.git?.worktree && <span className="ss-item">{t('worktree', { name: tab.git.worktree })}</span>}
      {cwd && (
        <span className="ss-item ss-path" title={cwd}>
          {shortPath(cwd, home)}
        </span>
      )}
      <span className="ss-fill" />
      {busy > 0 && <span className="ss-item">{t('statusBar.working', { count: busy })}</span>}
      {context ? (
        <span className="ss-item">{t('statusBar.context', { tokens: formatTokens(context) })}</span>
      ) : null}
      {status.map((s) => {
        const content = (
          <>
            {s.level && <span className={`dot ${STATUS_DOT[s.level]}`} />}
            {s.text}
          </>
        )
        return s.view ? (
          <button
            key={s.id}
            className="ss-item ss-plugin"
            title={s.tooltip}
            onClick={() => onOpenView(s.view!)}
          >
            {content}
          </button>
        ) : (
          <span key={s.id} className="ss-item" title={s.tooltip}>
            {content}
          </span>
        )
      })}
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
