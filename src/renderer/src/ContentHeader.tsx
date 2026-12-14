import type { AppState, TabGroup, TabState } from '@shared/types'
import { GroupBar } from './GroupBar'
import { dotState, IS_MAC, shortPath, tabName, type DotState } from './format'
import { revealInTree, useDirtyCount, useGroupEditor } from './editor/state'
import { TimeIcon } from './time/TimeIcon'

export type View = 'terminal' | 'editor' | 'project' | 'git' | 'times'

interface Props {
  app: AppState
  home: string
  view: View
  onView(v: View): void
  /** Gruppe der offenen Projekt-Sicht (kann eine andere als die des aktiven Tabs sein). */
  projectGroup: TabGroup | null
}

const DOT_RANK: Partial<Record<DotState, number>> = { question: 4, busy: 3, done: 2, idle: 1 }
const DOT_TITLE: Partial<Record<DotState, string>> = {
  question: 'Claude wartet auf dich',
  busy: 'Claude arbeitet',
  done: 'Claude ist fertig',
  idle: 'Claude ist bereit',
}

/** Wichtigster Claude-Status der Gruppe (für den Terminal-Knopf, solange der Editor offen ist). */
function groupDot(tabs: TabState[]): DotState | null {
  let best: DotState | null = null
  for (const t of tabs) {
    if (!t.claude) continue
    const d = dotState(t)
    if (!best || (DOT_RANK[d] ?? 0) > (DOT_RANK[best] ?? 0)) best = d
  }
  return best
}

/**
 * Kopfzeile über dem Inhalt: Umschalter Terminal ⇄ Editor, Pfad (Breadcrumb) und rechts die verbundenen
 * Claude-Sessions der Gruppe.
 */
export function ContentHeader({ app, home, view, onView, projectGroup }: Props): React.JSX.Element {
  const active = app.tabs.find((t) => t.id === app.activeTabId)
  const group = active?.groupId ? (app.groups.find((g) => g.id === active.groupId) ?? null) : null
  const members = group ? app.tabs.filter((t) => t.groupId === group.id) : []
  const dirty = useDirtyCount(group?.id ?? null)
  const dot = view !== 'terminal' ? groupDot(members) : null
  const mod = IS_MAC ? '⌘' : 'Strg+Umschalt+'

  return (
    <header className="content-header">
      <div
        className={`view-switch ${view} ${group ? '' : 'disabled'}`}
        role="tablist"
        title={
          group
            ? undefined
            : 'Den Editor gibt es für Gruppen – Tab einer Gruppe zuordnen (Rechtsklick auf den Tab)'
        }
      >
        <span className="view-pill" />
        <button
          role="tab"
          aria-selected={view === 'terminal'}
          className={view === 'terminal' ? 'on' : ''}
          title={`Terminal (${mod}E)`}
          onClick={() => onView('terminal')}
        >
          <span className="vs-icon">❯_</span>
          <span>Terminal</span>
          {dot && <span className={`dot dot-${dot}`} title={DOT_TITLE[dot]} />}
        </button>
        <button
          role="tab"
          aria-selected={view === 'editor'}
          className={view === 'editor' ? 'on' : ''}
          disabled={!group}
          title={group ? `Editor (${mod}E)` : undefined}
          onClick={() => onView('editor')}
        >
          <span className="vs-icon">{'{ }'}</span>
          <span>Editor</span>
          {dirty > 0 && (
            <span className="vs-dirty" title={`${dirty} ungespeichert`}>
              ●{dirty > 1 ? dirty : ''}
            </span>
          )}
        </button>
        <button
          role="tab"
          aria-selected={view === 'git'}
          className={view === 'git' ? 'on' : ''}
          disabled={!group}
          title={
            group ? `Git: Änderungen, Branches, Worktrees (${IS_MAC ? '⌘⇧G' : 'Strg+Alt+G'})` : undefined
          }
          onClick={() => onView('git')}
        >
          <span className="vs-icon">⎇</span>
          <span>Git</span>
        </button>
        <button
          role="tab"
          aria-selected={view === 'project'}
          className={view === 'project' ? 'on' : ''}
          disabled={!group && view !== 'project'}
          title={`Projekt: Zeiten, Report, Einstellungen (${IS_MAC ? '⌘⇧E' : 'Strg+Alt+E'})`}
          onClick={() => onView('project')}
        >
          <TimeIcon size={12} live={members.some((t) => t.claude?.status === 'busy')} />
          <span>Projekt</span>
        </button>
      </div>

      <div className="crumbs">
        {view === 'times' ? (
          <>
            <span className="crumb strong">Zeiterfassung</span>
            <span className="crumb-sep">·</span>
            <span className="crumb">alle Projekte</span>
          </>
        ) : view === 'project' && projectGroup ? (
          <>
            <span className="crumb strong">{projectGroup.name}</span>
            <span className="crumb-sep">›</span>
            <span className="crumb">Projekt</span>
          </>
        ) : view === 'git' && group ? (
          <>
            <span className="crumb strong">{group.name}</span>
            <span className="crumb-sep">›</span>
            <span className="crumb">Git</span>
          </>
        ) : view === 'editor' && group ? (
          <EditorCrumbs groupId={group.id} name={group.name} />
        ) : active ? (
          <>
            <span className="crumb strong">{tabName(active, home)}</span>
            <span className="crumb-sep">·</span>
            <span className="crumb" title={active.cwd}>
              {shortPath(active.cwd, home)}
            </span>
            {active.git?.branch && <span className="crumb branch">⎇ {active.git.branch}</span>}
          </>
        ) : null}
      </div>

      <GroupBar app={app} home={home} />
    </header>
  )
}

function EditorCrumbs({ groupId, name }: { groupId: string; name: string }): React.JSX.Element {
  const g = useGroupEditor(groupId)
  const parts = g?.active ? g.active.split('/') : []
  return (
    <>
      <button className="crumb strong link" onClick={() => revealInTree(groupId, '', true)}>
        {name}
      </button>
      {parts.map((p, i) => {
        const path = parts.slice(0, i + 1).join('/')
        const last = i === parts.length - 1
        return (
          <span key={path} className="crumb-part">
            <span className="crumb-sep">›</span>
            <button
              className={`crumb link ${last ? 'strong' : ''}`}
              title={last ? 'Im Dateibaum zeigen' : 'Ordner im Dateibaum aufklappen'}
              onClick={() => revealInTree(groupId, path, !last)}
            >
              {p}
            </button>
          </span>
        )
      })}
    </>
  )
}
