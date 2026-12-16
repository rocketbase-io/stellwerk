import type { PluginViewKey } from '@shared/plugins'
import { PluginIcon } from './PluginIcon'
import { appViews, usePlugins } from './state'

/** Ansichten ohne Projektbezug als Einträge in der Seitenleiste (unter der Zeiterfassung). */
export function PluginEntries({
  active,
  onOpen,
}: {
  active: string
  onOpen(key: PluginViewKey): void
}): React.JSX.Element {
  const state = usePlugins()
  return (
    <>
      {appViews(state).map((v) => {
        const status = state.status.find((s) => s.view === v.key)
        return (
          <button
            key={v.key}
            className={`plugin-entry ${active === v.key ? 'active' : ''}`}
            title={v.pluginName}
            onClick={() => onOpen(v.key)}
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
