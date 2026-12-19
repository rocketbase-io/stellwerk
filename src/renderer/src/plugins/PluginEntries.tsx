import type { PluginViewKey } from '@shared/plugins'
import { PluginIcon } from './PluginIcon'
import { useTranslation } from 'react-i18next'
import { showMenu } from '../menu/store'
import { appViews, setEntryHidden, useHiddenEntries, usePlugins } from './state'

/** Ansichten ohne Projektbezug als Einträge in der Seitenleiste (unter der Zeiterfassung); per Rechtsklick ausblendbar. */
export function PluginEntries({
  active,
  onOpen,
}: {
  active: string
  onOpen(key: PluginViewKey): void
}): React.JSX.Element {
  const { t } = useTranslation('plugins')
  const state = usePlugins()
  const hidden = useHiddenEntries()
  const openMenu = async (key: PluginViewKey): Promise<void> => {
    if ((await showMenu([{ id: 'hide', label: t('view.hideEntry') }])) === 'hide') setEntryHidden(key, true)
  }
  return (
    <>
      {appViews(state)
        .filter((v) => !hidden.includes(v.key))
        .map((v) => {
          const status = state.status.find((s) => s.view === v.key)
          return (
            <button
              key={v.key}
              className={`plugin-entry ${active === v.key ? 'active' : ''}`}
              title={v.pluginName}
              onClick={() => onOpen(v.key)}
              onContextMenu={(e) => {
                e.preventDefault()
                void openMenu(v.key)
              }}
            >
              <PluginIcon name={v.icon} size={16} />
              <span className="pe-label">{v.title}</span>
              {status && (
                <span className="pe-status" title={status.tooltip}>
                  {status.text}
                </span>
              )}
            </button>
          )
        })}
    </>
  )
}
