import { useState } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import type { MenuIcon as MenuIconName, MenuItem } from '@shared/menu'
import type { PluginViewKey } from '@shared/plugins'
import type { ProjectTab, TabGroup } from '@shared/types'
import { MenuIcon } from '../menu/icons'
import { showMenu } from '../menu/store'
import { PluginIcon } from '../plugins/PluginIcon'
import { projectViews, usePlugins } from '../plugins/state'
import { TimeIcon } from '../time/TimeIcon'

/** Was zum Projekt gehört und nicht zu einem einzelnen Terminal. */
export type ProjectPlace = ProjectTab | PluginViewKey

/** Feste Zeile unter dem Projekt in der Seitenleiste: Zeiten, Report, Ansichten der Plugins, Einstellungen. */
export function ProjectBar({
  group,
  live,
  open,
  onOpen,
}: {
  group: TabGroup
  /** Im Projekt arbeitet gerade eine Session (die Uhr läuft). */
  live: boolean
  open: ProjectPlace | null
  onOpen(place: ProjectPlace): void
}): React.JSX.Element {
  const { t } = useTranslation('shell')
  const plugins = usePlugins()
  // Eigener Tooltip statt `title`: Die Symbole tragen keinen Text, der Name muss ohne lange Wartezeit kommen. Er hängt
  // am body, damit die Seitenleiste ihn nicht abschneidet.
  const [tip, setTip] = useState<{ text: string; x: number; y: number } | null>(null)
  const showTip = (el: HTMLElement, text: string): void => {
    const r = el.getBoundingClientRect()
    setTip({ text, x: r.left, y: r.bottom + 4 })
  }
  const item = (place: ProjectPlace, title: string, icon: React.JSX.Element): React.JSX.Element => (
    <button
      key={place}
      className={`project-bar-item ${open === place ? 'on' : ''}`}
      aria-pressed={open === place}
      aria-label={title}
      onMouseEnter={(e) => showTip(e.currentTarget, title)}
      onMouseLeave={() => setTip(null)}
      onFocus={(e) => e.currentTarget.matches(':focus-visible') && showTip(e.currentTarget, title)}
      onBlur={() => setTip(null)}
      onClick={() => {
        setTip(null)
        onOpen(place)
      }}
    >
      {icon}
    </button>
  )
  return (
    <div className="project-bar" role="group" aria-label={group.name}>
      {item('calendar', t('tabList.projectTimes'), <TimeIcon size={14} live={live} />)}
      {item('report', t('tabList.projectReport'), <MenuIcon name="chart" />)}
      {projectViews(plugins, group.id).map((v) => item(v.key, v.title, <PluginIcon name={v.icon} />))}
      <span className="project-bar-fill" />
      {item('settings', t('tabList.projectSettings'), <MenuIcon name="sliders" />)}
      {tip &&
        createPortal(
          <div className="bar-tip" role="tooltip" style={{ left: tip.x, top: tip.y }}>
            {tip.text}
          </div>,
          document.body,
        )}
    </div>
  )
}

/** Ersatz für die Zeile, wenn sie unter Darstellung abgeschaltet ist (CSS): dieselben Einträge als Menü im Projektkopf. */
export function ProjectMenuButton({
  group,
  open,
  onOpen,
}: {
  group: TabGroup
  open: ProjectPlace | null
  onOpen(place: ProjectPlace): void
}): React.JSX.Element {
  const { t } = useTranslation('shell')
  const plugins = usePlugins()
  const openMenu = async (): Promise<void> => {
    const entry = (id: ProjectPlace, label: string, icon?: MenuIconName): MenuItem => ({
      id,
      label,
      icon,
      checked: open === id,
    })
    const id = await showMenu([
      entry('calendar', t('tabList.projectTimes'), 'clock'),
      entry('report', t('tabList.projectReport'), 'chart'),
      { separator: true },
      ...projectViews(plugins, group.id).map((v) => entry(v.key, v.title)),
      { separator: true },
      entry('settings', t('tabList.projectSettings'), 'sliders'),
    ])
    if (id) onOpen(id as ProjectPlace)
  }
  return (
    <button
      className="group-add group-more"
      title={t('tabList.projectMore')}
      aria-label={t('tabList.projectMore')}
      onClick={(e) => {
        e.stopPropagation()
        void openMenu()
      }}
      onDoubleClick={(e) => e.stopPropagation()}
    >
      ⋯
    </button>
  )
}
