import { useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { useTranslation } from 'react-i18next'
import { isPluginView, type PluginViewInfo, type PluginViewKey } from '@shared/plugins'
import type { AppState, TabGroup, TabState } from '@shared/types'
import { PluginIcon } from './plugins/PluginIcon'
import { projectViews, usePlugins } from './plugins/state'
import { GroupBar } from './GroupBar'
import { GlobeIcon } from './browser/icons'
import { dotState, IS_MAC, shortPath, type DotState } from './format'
import { useDirtyCount } from './editor/state'
import { fitTabs } from './tabFit'
import { showMenu } from './menu/store'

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
  | PluginViewKey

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

/** Bleibt neben dem Umschalter frei: Griff zum Ziehen des Fensters. */
const DRAG_SPACE = 48
/** Höchstens so viel Platz hält der Umschalter für Ordner und Branch frei (Stile ohne Statusleiste, kürzt selbst). */
const CONTEXT_SPACE = 140

/** Feste Reiter (Terminal, Editor, Git); dahinter folgen die Ansichten der Plugins. */
const CORE_TABS = 3

/** Reiter des Umschalters. */
interface TabDef {
  key: View
  title?: string
  disabled?: boolean
  content: React.ReactNode
}

/** Breite, die der Umschalter in der Kopfzeile einnehmen darf (ohne seinen eigenen Rand). */
function roomFor(sw: HTMLElement): number {
  const header = sw.parentElement!
  const px = (v: string): number => parseFloat(v) || 0
  const hs = getComputedStyle(header)
  const ss = getComputedStyle(sw)
  let room = header.clientWidth - px(hs.paddingLeft) - px(hs.paddingRight) - DRAG_SPACE
  room -= px(ss.paddingLeft) + px(ss.paddingRight) + px(ss.borderLeftWidth) + px(ss.borderRightWidth)
  for (const el of header.children) {
    if (!(el instanceof HTMLElement) || el === sw || getComputedStyle(el).display === 'none') continue
    room -= px(hs.columnGap)
    if (el.classList.contains('header-context')) room -= Math.min(el.scrollWidth, CONTEXT_SPACE)
    else if (!el.classList.contains('header-fill')) room -= el.offsetWidth
  }
  return room
}

interface Props {
  app: AppState
  home: string
  view: View
  onView(v: View): void
  /** Sicht ohne eigenen Reiter schließen: zurück zu der, die davor offen war. */
  onBack(): void
  /** Gruppe der offenen Projekt-Sicht oder Vorschau (kann eine andere als die des aktiven Tabs sein). */
  projectGroup: TabGroup | null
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
  remoteTitle,
}: Props): React.JSX.Element {
  const active = app.tabs.find((t) => t.id === app.activeTabId)
  const group = active?.groupId ? (app.groups.find((g) => g.id === active.groupId) ?? null) : null
  const members = group ? app.tabs.filter((t) => t.groupId === group.id) : []
  const dirty = useDirtyCount(group?.id ?? null)
  const dot = view !== 'terminal' ? groupDot(members) : null
  const { t } = useTranslation('shell')
  const { t: tp } = useTranslation('plugins')
  const { t: tr } = useTranslation('remote')
  const plugins = usePlugins()
  const extra = projectViews(plugins, group?.id ?? null)
  const currentExtra = extra.findIndex((v) => v.key === view)
  // Welche Plugin-Ansichten einen Reiter bekommen, entscheidet der Platz: gemessen an einer unsichtbaren Zeile mit
  // allen Reitern. Was nicht passt, steht unter „Mehr“.
  const switchRef = useRef<HTMLDivElement>(null)
  const measureRef = useRef<HTMLDivElement>(null)
  const [fit, setFit] = useState<number[]>([])
  // Nach jedem Zeichnen: Titel, Zähler und die Sessions rechts ändern den Platz ebenso wie das Fenster und
  // nachgeladene Schriften (die meldet nur der ResizeObserver).
  useLayoutEffect(() => {
    const sw = switchRef.current
    const row = measureRef.current
    if (!sw?.parentElement || !row) return
    const measure = (): void => {
      const w = [...row.children].map((el) => Math.ceil(el.getBoundingClientRect().width))
      const more = w.pop() ?? 0
      const extras = w.splice(CORE_TABS)
      const next = fitTabs({ core: w, extra: extras, more }, roomFor(sw), currentExtra)
      setFit((cur) => (cur.join() === next.join() ? cur : next))
    }
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(sw.parentElement)
    ro.observe(row)
    return () => ro.disconnect()
  })
  const shown = fit.flatMap((i) => extra[i] ?? [])
  const rest = extra.filter((v) => !shown.includes(v))
  const pluginView: PluginViewInfo | null = isPluginView(view)
    ? (plugins.views.find((v) => v.key === view) ?? null)
    : null
  const mod = IS_MAC ? '⌘' : t('shortcut.ctrlShift')
  const core: TabDef[] = [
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
      title: group ? t('header.gitTitle', { key: IS_MAC ? '⌘⇧G' : `${t('shortcut.ctrlAlt')}G` }) : undefined,
      disabled: !group,
      content: (
        <>
          <span className="vs-icon">⎇</span>
          <span>{t('header.git')}</span>
        </>
      ),
    },
  ]
  const pluginTab = (v: PluginViewInfo): TabDef => ({
    key: v.key,
    title: v.pluginName,
    content: (
      <>
        <PluginIcon name={v.icon} size={12} />
        <span>{v.title}</span>
      </>
    ),
  })
  const tabs = [...core, ...shown.map(pluginTab)]
  /** Offene Ansicht, für die selbst kein Reiter Platz hat: dann heißt „Mehr“ so und ist markiert. */
  const hidden = rest.find((v) => v.key === view)
  const index = hidden ? tabs.length : tabs.findIndex((x) => x.key === view)
  const openMore = async (): Promise<void> => {
    const key = await showMenu(rest.map((v) => ({ id: v.key, label: v.title })))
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
            : view === 'run' && projectGroup
              ? { main: projectGroup.name, sub: t('run.title') }
              : view === 'browser'
                ? { main: t('header.browser') }
                : view === 'devices'
                  ? { main: tr('header.devices') }
                  : view === 'remote'
                    ? { main: remoteTitle ?? tr('header.remote'), sub: tr('header.remote') }
                    : null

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
            ref={switchRef}
            className={`view-switch ${index < 0 ? 'no-pill' : ''} ${group ? '' : 'disabled'}`}
            style={
              {
                '--vs-count': tabs.length + (rest.length ? 1 : 0),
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
            {rest.length > 0 && (
              <button className={hidden ? 'on' : ''} title={tp('view.more')} onClick={() => void openMore()}>
                <span>{hidden?.title ?? tp('view.more')} ▾</span>
              </button>
            )}
            <div ref={measureRef} className="vs-measure" aria-hidden="true">
              {[...core, ...extra.map(pluginTab)].map((x) => (
                <button key={x.key} tabIndex={-1}>
                  {x.content}
                </button>
              ))}
              <button tabIndex={-1}>
                <span>{tp('view.more')} ▾</span>
              </button>
            </div>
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
