import { useSyncExternalStore } from 'react'
import { useTranslation } from 'react-i18next'
import { isPluginView, type PluginViewInfo, type PluginViewKey } from '@shared/plugins'
import type { AppState, ProjectTab, TabGroup, TabState } from '@shared/types'
import { usePlugins } from './plugins/state'
import { GroupBar } from './GroupBar'
import { Counts } from './git/Counts'
import { GlobeIcon } from './browser/icons'
import { MenuIcon } from './menu/icons'
import { dotState, IS_MAC, shortPath, type DotState } from './format'
import { useDirtyCount } from './editor/state'

export type View =
  | 'terminal'
  | 'editor'
  | 'project'
  | 'git'
  | 'run'
  | 'times'
  | 'plugins'
  | 'browser'
  | 'remote'
  | 'devices'
  | 'sync'
  | PluginViewKey

// Platz in der Kopfzeile neben dem Titel, in den eine Sicht ohne Reiter ihre Unterreiter legt (Portal).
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

/** Reiter des Umschalters. */
interface TabDef {
  key: View
  title?: string
  disabled?: boolean
  content: React.ReactNode
}

interface Props {
  app: AppState
  home: string
  view: View
  onView(v: View): void
  /** Offen ist eine Sicht, die nicht zum aktiven Tab gehört (Projekt, Zeiterfassung, Plugin, Startprofil). */
  away: boolean
  /** Diese Sicht schließen: der Tab zeigt wieder, was davor offen war. */
  onClose(): void
  /** Gruppe der offenen Sicht (kann eine andere als die des aktiven Tabs sein). */
  overlayGroup: TabGroup | null
  /** Welche Sicht des Projekts offen ist (gewählt wird in der Seitenleiste). */
  projectTab: ProjectTab | null
  /** Eingebauter Browser des Tabs ist zu sehen (geteilt oder allein). */
  browserShown: boolean
  /** Browser des aktiven Tabs öffnen (geteilt) bzw. schließen. */
  onToggleBrowser(): void
  /** Gerät des offenen entfernten Tabs (Sicht `remote`). */
  remoteTitle?: string | null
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
 * (`editor/EditorPath.tsx`). Sichten, die nicht zum Tab gehören (Projekt, Zeiterfassung, Plugins), zeigen statt des
 * Umschalters ihren Titel, daneben etwaige Unterreiter und rechts „Schließen“ – und nichts, was den Tab betrifft.
 * Ordner und Branch des Tabs nur in Stilen ohne Statusleiste (CSS).
 */
export function ContentHeader({
  app,
  home,
  view,
  onView,
  away,
  onClose,
  overlayGroup,
  projectTab,
  browserShown,
  onToggleBrowser,
  remoteTitle,
}: Props): React.JSX.Element {
  const active = app.tabs.find((t) => t.id === app.activeTabId)
  const group = active?.groupId ? (app.groups.find((g) => g.id === active.groupId) ?? null) : null
  const members = group ? app.tabs.filter((t) => t.groupId === group.id) : []
  const dirty = useDirtyCount(group?.id ?? null)
  const dot = view !== 'terminal' ? groupDot(members) : null
  const { t } = useTranslation(['shell', 'time'])
  const { t: tp } = useTranslation('plugins')
  const { t: tr } = useTranslation('remote')
  const { t: ts } = useTranslation('sync')
  const plugins = usePlugins()
  const pluginView: PluginViewInfo | null = isPluginView(view)
    ? (plugins.views.find((v) => v.key === view) ?? null)
    : null
  const mod = IS_MAC ? '⌘' : t('shortcut.ctrlShift')
  const tabs: TabDef[] = [
    {
      key: 'terminal',
      title: t('header.terminalTitle', { key: `${mod}E` }),
      content: (
        <>
          <span className="vs-icon">❯_</span>
          <span>{t('header.terminal')}</span>
          {dot && (
            <span className={`dot dot-${dot}`} title={hasTitle(dot) ? t(`header.dot.${dot}`) : undefined} />
          )}
        </>
      ),
    },
    {
      key: 'editor',
      title: group ? t('header.editorTitle', { key: `${mod}E` }) : undefined,
      disabled: !group,
      content: (
        <>
          <span className="vs-icon">{'{ }'}</span>
          <span>{t('header.editor')}</span>
          {dirty > 0 && (
            <span className="vs-dirty" title={t('header.unsaved', { count: dirty })}>
              ●{dirty > 1 ? dirty : ''}
            </span>
          )}
        </>
      ),
    },
    {
      key: 'git',
      title: group
        ? t('header.gitTitle', { key: IS_MAC ? '⌘⇧G' : `${t('shortcut.ctrlShift')}H` })
        : undefined,
      disabled: !group,
      content: (
        <>
          <span className="vs-icon">⎇</span>
          <span>{t('header.git')}</span>
          {group && active?.git && <Counts ahead={active.git.ahead} behind={active.git.behind} />}
        </>
      ),
    },
  ]
  const index = tabs.findIndex((x) => x.key === view)
  // Titel nur für Sichten, die nicht zum Tab gehören.
  const title = ((): { main: string; sub?: string } | null => {
    if (!away) return null
    if (view === 'plugins') return { main: tp('manage.title') }
    if (view === 'devices') return { main: tr('header.devices') }
    if (view === 'sync') return { main: ts('title') }
    if (view === 'remote') return { main: remoteTitle ?? tr('header.remote'), sub: tr('header.remote') }
    if (view === 'times') return { main: t('header.timeTracking'), sub: t('header.allProjects') }
    if (!overlayGroup) return pluginView && { main: pluginView.title }
    if (view === 'run') return { main: overlayGroup.name, sub: t('run.title') }
    return {
      main: overlayGroup.name,
      sub: projectTab ? t(`time:project.tabs.${projectTab}`) : pluginView?.title,
    }
  })()

  return (
    <header className="content-header">
      {title ? (
        <>
          <div className="header-title">
            <span className="ht-main">{title.main}</span>
            {title.sub && <span className="ht-sub">{title.sub}</span>}
          </div>
          {/* Hier hängen Projekt-Sicht und Zeiterfassung ihre Unterreiter ein (`useHeaderSlot`, Portal). */}
          <div ref={setHeaderSlot} className="header-slot" />
          <span className="header-fill" />
          <button
            className="header-close"
            title={t('header.closeTitle', { key: `${mod}W` })}
            aria-label={t('header.close')}
            onClick={onClose}
          >
            <MenuIcon name="close" />
          </button>
        </>
      ) : (
        <>
          <div
            className={`view-switch ${index < 0 ? 'no-pill' : ''} ${group ? '' : 'disabled'}`}
            style={
              {
                '--vs-count': tabs.length,
                '--vs-index': Math.max(0, index),
              } as React.CSSProperties
            }
            role="tablist"
            title={group ? undefined : t('header.noGroup')}
          >
            <span className="view-pill" />
            {tabs.map((x) => (
              <button
                key={x.key}
                role="tab"
                aria-selected={view === x.key}
                className={view === x.key ? 'on' : ''}
                disabled={x.disabled}
                title={x.title}
                onClick={() => onView(x.key)}
              >
                {x.content}
              </button>
            ))}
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

      {active && !away && (
        <button
          className={`header-browser ${browserShown ? 'on' : ''}`}
          aria-pressed={browserShown}
          title={browserShown ? t('header.browserClose') : t('header.browserOpen')}
          onClick={onToggleBrowser}
        >
          <GlobeIcon />
        </button>
      )}

      {!away && <GroupBar app={app} home={home} />}
    </header>
  )
}
