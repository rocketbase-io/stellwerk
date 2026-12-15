import type { AppState } from '@shared/types'
import { dotState, formatTokens, shortPath, type DotState } from './format'

const STATUS: Partial<Record<DotState, string>> = {
  question: 'Claude wartet auf dich',
  busy: 'Claude arbeitet',
  done: 'Claude ist fertig',
  idle: 'Claude bereit',
  pending: 'Session wird fortgesetzt',
}

/**
 * Statusleiste unter dem Inhalt wie in einer IDE. Nur im Stil „Anwendung · IDE“ sichtbar (CSS),
 * sonst ausgeblendet – deshalb nur Angaben, die es woanders auch gibt.
 */
export function StatusBar({ app, home }: { app: AppState; home: string }): React.JSX.Element {
  const tab = app.tabs.find((t) => t.id === app.activeTabId) ?? null
  const group = tab?.groupId ? (app.groups.find((g) => g.id === tab.groupId) ?? null) : null
  const dot = tab ? dotState(tab) : null
  const busy = app.tabs.filter((t) => t.claude?.status === 'busy').length
  const context = tab?.claude?.tokens?.context
  return (
    <footer className="status-strip" aria-hidden={!tab}>
      <span className="ss-item ss-project">{group ? group.name : 'Ohne Projekt'}</span>
      {tab?.git?.branch && <span className="ss-item ss-branch">⎇ {tab.git.branch}</span>}
      {tab?.git?.worktree && <span className="ss-item">Worktree {tab.git.worktree}</span>}
      {tab && (
        <span className="ss-item ss-path" title={tab.cwd}>
          {shortPath(tab.cwd, home)}
        </span>
      )}
      <span className="ss-fill" />
      {busy > 0 && (
        <span className="ss-item">{busy === 1 ? '1 Session arbeitet' : `${busy} Sessions arbeiten`}</span>
      )}
      {context ? <span className="ss-item">Kontext {formatTokens(context)}</span> : null}
      {dot && STATUS[dot] && (
        <span className="ss-item">
          <span className={`dot dot-${dot}`} />
          {STATUS[dot]}
        </span>
      )}
      {tab && <span className="ss-item">{tab.process}</span>}
    </footer>
  )
}
