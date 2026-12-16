import { useEffect, useRef } from 'react'
import { language } from '@shared/i18n'
import type { PluginViewInfo } from '@shared/plugins'
import { SIGNAL_COLORS, THEME_COLORS } from '@shared/theme'
import { isDark, onSchemeChange, onStyleChange } from '../appearance'

const VARS = [
  ...THEME_COLORS,
  ...Object.keys(SIGNAL_COLORS.dark).flatMap((c) => (c === 'wait' ? [c, 'wait-rgb'] : [c, `${c}-rgb`])),
  'off',
  'blue-rgb',
  'accent-rgb',
  'accent-dim',
  'accent-soft',
  'fg-rgb',
  ...[1, 2, 3, 4, 5, 6, 7].map((i) => `viz-${i}`),
  'viz-other',
  'font',
  'font-mono',
]

function themeVars(): Record<string, string> {
  const css = getComputedStyle(document.documentElement)
  return Object.fromEntries(VARS.map((v) => [`--${v}`, css.getPropertyValue(`--${v}`).trim()]))
}

/**
 * Eigene Oberfläche eines Plugins. Das iframe hat die Herkunft `stellwerk-plugin://<id>` und spricht nur über
 * Nachrichten mit seinem Plugin (Brücke: `main/plugins/bridge.ts`).
 */
export function WebviewFrame({
  view,
  groupId,
  visible,
}: {
  view: PluginViewInfo
  groupId: string | null
  visible: boolean
}): React.JSX.Element {
  const ref = useRef<HTMLIFrameElement>(null)
  const { key, src, pluginId } = view

  useEffect(() => {
    const origin = `stellwerk-plugin://${pluginId}`
    let ready = false
    const queue: unknown[] = []
    const send = (data: unknown): void => ref.current?.contentWindow?.postMessage(data, origin)
    const context = (): void =>
      send({
        type: 'stellwerk:context',
        context: { mode: isDark() ? 'dark' : 'light', lang: language(), groupId, vars: themeVars() },
      })
    // Erst messen, wenn appearance.ts die Variablen umgestellt hat.
    const later = (): void => void requestAnimationFrame(() => requestAnimationFrame(context))
    const onMessage = (e: MessageEvent): void => {
      // Nur dieses iframe, und nur solange es auf der Seite seines Plugins steht.
      if (e.source !== ref.current?.contentWindow || e.origin !== origin) return
      const m = e.data as { type?: unknown; data?: unknown } | null
      if (m?.type === 'stellwerk:ready') {
        ready = true
        context()
        for (const d of queue.splice(0)) send(d)
      } else if (m?.type === 'stellwerk:message') window.stellwerk.pluginWebviewPost(key, m.data, groupId)
    }
    window.addEventListener('message', onMessage)
    const offs = [
      onSchemeChange(later),
      onStyleChange(later),
      window.stellwerk.onPluginWebviewMessage((k, data, g) => {
        if (k !== key || (g !== undefined && g !== groupId)) return
        const m = { type: 'stellwerk:message', data }
        if (ready) send(m)
        else if (queue.length < 100) queue.push(m)
      }),
    ]
    return () => {
      window.removeEventListener('message', onMessage)
      offs.forEach((off) => off())
    }
  }, [key, pluginId, groupId])

  return (
    <iframe
      ref={ref}
      className={`plugin-frame ${visible ? '' : 'away'}`}
      title={view.title}
      src={src ?? undefined}
      sandbox="allow-scripts allow-same-origin allow-forms"
    />
  )
}
