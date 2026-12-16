import { useSyncExternalStore } from 'react'
import type { ItemStatus } from '@shared/plugin-api'
import type { PluginsState, PluginViewInfo } from '@shared/plugins'

// Stand aller Plugins aus dem Main, außerhalb von React (Seitenleiste, Umschalter, Statusleiste, Befehlspalette).

const EMPTY: PluginsState = { plugins: [], views: [], commands: [], status: [], languageServers: [] }
let current = EMPTY
const listeners = new Set<() => void>()

function set(next: PluginsState): void {
  current = next
  for (const fn of listeners) fn()
}
let pushed = false
window.stellwerk.onPlugins((s) => {
  pushed = true
  set(s)
})
// Eine Änderung, die inzwischen ankam, ist neuer als diese Antwort.
void window.stellwerk.pluginsState().then((s) => {
  if (!pushed) set(s)
})

export const usePlugins = (): PluginsState =>
  useSyncExternalStore(
    (cb) => {
      listeners.add(cb)
      return () => listeners.delete(cb)
    },
    () => current,
  )

/** Ansichten für den Umschalter einer Gruppe. */
export const projectViews = (s: PluginsState, groupId: string | null): PluginViewInfo[] =>
  groupId ? s.views.filter((v) => v.scope === 'project' && (!v.groups || v.groups.includes(groupId))) : []

/** Ansichten ohne Projektbezug (Seitenleiste). */
export const appViews = (s: PluginsState): PluginViewInfo[] => s.views.filter((v) => v.scope === 'app')

/** Fehler aus `ipcRenderer.invoke` ohne Electrons Vorspann. */
export const errorText = (e: unknown): string =>
  (e instanceof Error ? e.message : String(e)).replace(
    /^Error invoking remote method '[^']+': (\w*Error: )?/,
    '',
  )

/** Statuspunkt eines Plugins → Klasse aus theme.css bzw. plugins.css. */
export const STATUS_DOT: Record<ItemStatus, string> = {
  ok: 'dot-done',
  running: 'dot-busy',
  waiting: 'dot-question',
  failed: 'dot-failed',
  off: 'dot-off',
}

/** Außerhalb von React auf den Stand hören (z. B. Sprachserver aus Plugins); ruft sofort mit dem aktuellen auf. */
export function onPluginsState(fn: (s: PluginsState) => void): () => void {
  const l = (): void => fn(current)
  listeners.add(l)
  fn(current)
  return () => listeners.delete(l)
}
