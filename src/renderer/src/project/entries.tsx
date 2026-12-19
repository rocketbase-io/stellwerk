import { useTranslation } from 'react-i18next'
import type { MenuIcon as MenuIconName } from '@shared/menu'
import type { PluginViewInfo, PluginViewKey } from '@shared/plugins'
import type { ProjectTab } from '@shared/types'
import { MenuIcon } from '../menu/icons'
import { PluginIcon } from '../plugins/PluginIcon'
import { TimeIcon } from '../time/TimeIcon'

/** Was zum Projekt gehört und nicht zu einem einzelnen Terminal. */
export type ProjectPlace = ProjectTab | PluginViewKey

export interface ProjectEntry {
  key: ProjectPlace
  title: string
  icon: React.JSX.Element
  menuIcon?: MenuIconName
}

/** Symbole am Projekt in der Standardreihenfolge; `views` = Ansichten der Plugins, `live` = die Uhr läuft. */
export function useProjectEntries(views: readonly PluginViewInfo[], live = false): ProjectEntry[] {
  const { t } = useTranslation('shell')
  return [
    {
      key: 'calendar',
      title: t('tabList.projectTimes'),
      icon: <TimeIcon size={14} live={live} />,
      menuIcon: 'clock',
    },
    {
      key: 'report',
      title: t('tabList.projectReport'),
      icon: <MenuIcon name="chart" />,
      menuIcon: 'chart',
    },
    ...views.map((v) => ({ key: v.key, title: v.title, icon: <PluginIcon name={v.icon} /> })),
    {
      key: 'settings',
      title: t('tabList.projectSettings'),
      icon: <MenuIcon name="sliders" />,
      menuIcon: 'sliders',
    },
  ]
}
