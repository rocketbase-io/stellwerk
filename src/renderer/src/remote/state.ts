// Geräte im lokalen Netz und ihre Tabs, gemeldet von Main (`main/remote/`).
import { useSyncExternalStore } from 'react'
import {
  EMPTY_REMOTE,
  type RemoteMode,
  type RemoteState,
  type RemoteTab,
  type RemoteWatcher,
} from '@shared/remote'
import { disposeTerm, getEntry, setFixedSize, setReadOnly } from '../terminal/registry'

let state: RemoteState = EMPTY_REMOTE
const listeners = new Set<() => void>()
const subscribe = (cb: () => void): (() => void) => {
  listeners.add(cb)
  return () => listeners.delete(cb)
}

/** Zuletzt auf das Terminal angewendeter Stand je entferntem Tab. */
const applied = new Map<string, string>()

/** Terminals der offenen entfernten Tabs: beim Lesen die Größe des Ursprungs und keine Eingabe, beim Steuern die eigene. */
function syncTerminals(next: RemoteState): void {
  const open = new Set(next.sessions.map((s) => s.remoteId))
  for (const id of [...applied.keys()])
    if (!open.has(id)) {
      applied.delete(id)
      disposeTerm(id)
    }
  for (const s of next.sessions) {
    const reading = s.mode === 'read' || s.ended
    const key = `${reading}|${reading && s.size ? `${s.size.cols}x${s.size.rows}` : ''}`
    if (applied.get(s.remoteId) === key) continue
    applied.set(s.remoteId, key)
    getEntry(s.remoteId)
    setReadOnly(s.remoteId, reading)
    setFixedSize(s.remoteId, reading ? s.size : null)
  }
}

function set(next: RemoteState): void {
  state = next
  syncTerminals(next)
  for (const l of listeners) l()
}
window.stellwerk.onRemote(set)
void window.stellwerk.remoteState().then((s) => {
  // Nach einem Neuladen des Fensters (Sprachwechsel) zeigt hier nichts mehr ein entferntes Terminal: was Main noch
  // offen hält, schließen – sonst bliebe der Tab am anderen Gerät gesteuert.
  for (const x of s.sessions) window.stellwerk.remoteClose(x.remoteId)
  set(s.sessions.length ? { ...s, sessions: [] } : s)
})
// Ein anderes Gerät steuert einen eigenen Tab: dessen Größe zeigen, danach wieder selbst einpassen.
window.stellwerk.onRemoteSize((tabId, size) => setFixedSize(tabId, size))

export const useRemote = (): RemoteState => useSyncExternalStore(subscribe, () => state)

/** Tabs anderer Geräte, die zu diesem Projekt gehören (gleiches Repo). */
export const tabsOfGroup = (s: RemoteState, groupId: string): RemoteTab[] =>
  s.tabs.filter((t) => t.groupId === groupId)

/** Tabs anderer Geräte ohne passendes Projekt hier. */
export const looseTabs = (s: RemoteState): RemoteTab[] => s.tabs.filter((t) => !t.groupId)

export const watchersOf = (s: RemoteState, tabId: string): RemoteWatcher[] =>
  s.watchers.filter((w) => w.tabId === tabId)

/** Größe des Terminals, mit der ein entfernter Tab gesteuert würde (sein Terminal hier, sonst ein Standard). */
function sizeFor(remoteId: string): { cols: number; rows: number } {
  const { term } = getEntry(remoteId)
  return { cols: term.cols, rows: term.rows }
}

export function openRemote(remoteId: string, mode: RemoteMode): void {
  const size = sizeFor(remoteId)
  // Beim Wechsel zum Steuern gilt die eigene Fläche: erst danach meldet das Einpassen die genaue Größe.
  window.stellwerk.remoteOpen(remoteId, mode, size.cols, size.rows)
}

export const closeRemote = (remoteId: string): void => window.stellwerk.remoteClose(remoteId)

// ---------- Der eine entfernte Tab, der gerade zu sehen ist ----------

let shown: string | null = null
/** Macht die Sicht auf (gesetzt von App: schließt andere Sichten und merkt sich den aktiven Tab). */
let presenter: (() => void) | null = null
export const setPresenter = (fn: (() => void) | null): void => {
  presenter = fn
}

export const useShownRemote = (): string | null => useSyncExternalStore(subscribe, () => shown)

/** Entfernten Tab zeigen (oder die Art des Zugriffs wechseln). Zugeschaut wird nur, solange er zu sehen ist. */
export function showRemote(remoteId: string, mode: RemoteMode): void {
  if (shown && shown !== remoteId) closeRemote(shown)
  shown = remoteId
  presenter?.()
  openRemote(remoteId, mode)
  for (const l of listeners) l()
}

export function hideRemote(): void {
  if (!shown) return
  closeRemote(shown)
  shown = null
  for (const l of listeners) l()
}
