import { useSyncExternalStore } from 'react'
import { useTranslation } from 'react-i18next'
import { isPluginView, type PluginViewInfo, type PluginViewKey } from '@shared/plugins'
import type { AppState, TabGroup, TabState } from '@shared/types'
import { PluginIcon } from './plugins/PluginIcon'
import { projectViews, usePlugins } from './plugins/state'
import { GroupBar } from './GroupBar'
import { GlobeIcon } from './browser/icons'
import { dotState, IS_MAC, shortPath, type DotState } from './format'
import { useDirtyCount } from './editor/state'

export type View = 'terminal' | 'editor' | 'project' | 'git' | 'times' | 'plugins' | 'browser' | PluginViewKey

// Platz in der Kopfzeile neben „Zurück“ und Titel, in den eine Sicht ohne Reiter ihre Unterreiter legt (Portal).
let slotEl: HTMLElement | null = null
const slotListeners = new Set<() => void>()
const setHeaderSlot = (el: HTMLElement | null): void => {
  slotEl = el
  for (const cb of slotListeners) cb()
}
/** Element des Platzes; null, solange die Kopfzeile den Umschalter zeigt. */
export const useHeaderSlot = (): HTMLElement | null =>
  useSyncExternalStore(
    (cb) => {
      slotListeners.add(cb)
      return () => slotListeners.delete(cb)
    },
    () => slotEl,
  )

/** Feste Knöpfe des Umschalters in ihrer Reihenfolge; dahinter folgen die Ansichten der Plugins. */
const CORE: View[] = ['terminal', 'editor', 'git']
/** So viele Plugin-Ansichten haben einen eigenen Knopf, der Rest steht unter „Mehr“. */
const MAX_PLUGIN_TABS = 2

interface Props {
  app: AppState
  home: string
  view: View
  onView(v: View): void
  /** Sicht ohne eigenen Reiter schließen: zurück zu der, die davor offen war. */
  onBack(): void
  /** Gruppe der offenen Projekt-Sicht (kann eine andere als die des aktiven Tabs sein). */
  projectGroup: TabGroup | null
  /** Eingebauter Browser des Tabs ist zu sehen (geteilt oder allein). */
  browserShown: boolean
  /** Browser des aktiven Tabs öffnen (geteilt) bzw. schließen. */
  onToggleBrowser(): void
}

const DOT_RANK: Partial<Record<DotState, number>> = { question: 4, busy: 3, done: 2, idle: 1 }
/** Status mit eigenem Titel am Terminal-Knopf (Schlüssel unter `header.dot`). */
const DOT_TITLE = ['question', 'busy', 'done', 'idle'] as const
type TitledDot = (typeof DOT_TITLE)[number]
const hasTitle = (d: DotState): d is TitledDot => (DOT_TITLE as readonly string[]).includes(d)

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
 * Kopfzeile über dem Inhalt: Umschalter der Sichten und rechts die verbundenen Claude-Sessions der Gruppe.
 * Kein Pfad: Was offen ist, sagen der Reiter, die Seitenleiste und im Editor die Pfadzeile unter den Datei-Reitern
 * (`editor/EditorPath.tsx`). Sichten ohne eigenen Reiter (Projekt, Zeiterfassung, Plugins) zeigen statt des
 * Umschalters „Zurück“, ihren Titel und daneben ihre Unterreiter; Ordner und Branch des Tabs nur in Stilen ohne Statusleiste (CSS).
 */
export function ContentHeader({
  app,
  home,
  view,
  onView,
  onBack,
  projectGroup,
  browserShown,
  onToggleBrowser,
}: Props): React.JSX.Element {
  const active = app.tabs.find((t) => t.id === app.activeTabId)
  const group = active?.groupId ? (app.groups.find((g) => g.id === active.groupId) ?? null) : null
  const members = group ? app.tabs.filter((t) => t.groupId === group.id) : []
  const dirty = useDirtyCount(group?.id ?? null)
  const dot = view !== 'terminal' ? groupDot(members) : null
  const { t } = useTranslation('shell')
  const { t: tp } = useTranslation('plugins')
  const plugins = usePlugins()
  const extra = projectViews(plugins, group?.id ?? null)
  const shown = extra.slice(0, extra.length > MAX_PLUGIN_TABS ? MAX_PLUGIN_TABS : undefined)
  const current = extra.find((v) => v.key === view)
  // Eine Ansicht aus „Mehr“ bekommt den letzten Platz, solange sie offen ist.
  if (current && !shown.includes(current)) shown[shown.length - 1] = current
  const rest = extra.filter((v) => !shown.includes(v))
  const order: View[] = [...CORE, ...shown.map((v) => v.key)]
  const index = order.indexOf(view)
  const pluginView: PluginViewInfo | null = isPluginView(view)
    ? (plugins.views.find((v) => v.key === view) ?? null)
    : null
  const openMore = async (): Promise<void> => {
    const key = await window.stellwerk.popupMenu(rest.map((v) => ({ id: v.key, label: v.title })))
    if (isPluginView(key)) onView(key)
  }
  // Titel nur für Sichten, die kein Reiter des Umschalters benennt.
  const title: { main: string; sub?: string } | null =
    view === 'plugins'
      ? { main: tp('manage.title') }
      : pluginView?.scope === 'app'
        ? { main: pluginView.title }
        : view === 'times'
          ? { main: t('header.timeTracking'), sub: t('header.allProjects') }
          : view === 'project' && projectGroup
            ? { main: projectGroup.name }
            : view === 'browser'
              ? { main: t('header.browser') }
              : null
  const mod = IS_MAC ? '⌘' : t('shortcut.ctrlShift')

  return (
    <header className="content-header">
      {title ? (
        <>
          <button className="header-back" title={t('header.backTitle')} onClick={onBack}>
            <span className="chev-back">‹</span>
            <span>{t('header.back')}</span>
          </button>
          <div className="header-title">
            <span className="ht-main">{title.main}</span>
            {title.sub && <span className="ht-sub">{title.sub}</span>}
          </div>
          {/* Hier hängen Projekt-Sicht und Zeiterfassung ihre Unterreiter ein (`useHeaderSlot`, Portal). */}
          <div ref={setHeaderSlot} className="header-slot" />
          <span className="header-fill" />
        </>
      ) : (
        <>
          <div
            className={`view-switch ${index < 0 ? 'no-pill' : ''} ${group ? '' : 'disabled'}`}
            style={
              {
                '--vs-count': order.length + (rest.length ? 1 : 0),
                '--vs-index': Math.max(0, index),
              } as React.CSSProperties
            }
            role="tablist"
            title={group ? undefined : t('header.noGroup')}
          >
            <span className="view-pill" />
            <button
              role="tab"
              aria-selected={view === 'terminal'}
              className={view === 'terminal' ? 'on' : ''}
              title={t('header.terminalTitle', { key: `${mod}E` })}
              onClick={() => onView('terminal')}
            >
              <span className="vs-icon">❯_</span>
              <span>{t('header.terminal')}</span>
              {dot && (
                <span
                  className={`dot dot-${dot}`}
                  title={hasTitle(dot) ? t(`header.dot.${dot}`) : undefined}
                />
              )}
            </button>
            <button
              role="tab"
              aria-selected={view === 'editor'}
              className={view === 'editor' ? 'on' : ''}
              disabled={!group}
              title={group ? t('header.editorTitle', { key: `${mod}E` }) : undefined}
              onClick={() => onView('editor')}
            >
              <span className="vs-icon">{'{ }'}</span>
              <span>{t('header.editor')}</span>
              {dirty > 0 && (
                <span className="vs-dirty" title={t('header.unsaved', { count: dirty })}>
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
                group
                  ? t('header.gitTitle', { key: IS_MAC ? '⌘⇧G' : `${t('shortcut.ctrlAlt')}G` })
                  : undefined
              }
              onClick={() => onView('git')}
            >
              <span className="vs-icon">⎇</span>
              <span>{t('header.git')}</span>
            </button>
            {shown.map((v) => (
              <button
                key={v.key}
                role="tab"
                aria-selected={view === v.key}
                className={view === v.key ? 'on' : ''}
                title={v.pluginName}
                onClick={() => onView(v.key)}
              >
                <PluginIcon name={v.icon} size={12} />
                <span>{v.title}</span>
              </button>
            ))}
            {rest.length > 0 && (
              <button title={tp('view.more')} onClick={() => void openMore()}>
                <span>{tp('view.more')} ▾</span>
              </button>
            )}
          </div>
          <span className="header-fill" />
        </>
      )}

      {view === 'terminal' && active && (
        <div className="header-context" title={active.cwd}>
          <span className="hc-path">{shortPath(active.cwd, home)}</span>
          {active.git?.branch && <span className="hc-branch">⎇ {active.git.branch}</span>}
        </div>
      )}

      {active && (
        <button
          className={`header-browser ${browserShown ? 'on' : ''}`}
          aria-pressed={browserShown}
          title={browserShown ? t('header.browserClose') : t('header.browserOpen')}
          onClick={onToggleBrowser}
        >
          <GlobeIcon />
        </button>
      )}

      <GroupBar app={app} home={home} />
    </header>
  )
}
