import { useSyncExternalStore } from 'react'
import { t } from '@shared/i18n'
import { EMPTY_SYNC, type SyncState } from '@shared/sync'
import { askDialog } from '../dialogs/store'
import { startLocalSync } from './local'

let state: SyncState = EMPTY_SYNC
const listeners = new Set<() => void>()
function set(next: SyncState): void {
  state = next
  for (const l of listeners) l()
}
window.stellwerk.onSync(set)
void window.stellwerk.syncState().then(set)
startLocalSync()

export const useSync = (): SyncState =>
  useSyncExternalStore(
    (cb) => {
      listeners.add(cb)
      return () => listeners.delete(cb)
    },
    () => state,
  )

const tell = (kind: 'info' | 'warning', message: string, detail?: string): Promise<string> =>
  askDialog({ kind, message, detail, buttons: [{ id: 'ok', label: t('sync:ok') }], cancel: 'ok' })

/** „Hier weitermachen“; sagt nur etwas, wenn nicht alles geklappt hat. */
export async function takeHere(): Promise<void> {
  const r = await window.stellwerk.syncTake()
  if (!r.ok) await tell('warning', t('sync:take.failed'), r.error)
  else if (r.kept > 0) await tell('info', t('sync:take.kept', { count: r.kept }), t('sync:take.keptDetail'))
}
