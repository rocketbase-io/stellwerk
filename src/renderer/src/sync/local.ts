// Einstellungen im localStorage, die der Sync mitnimmt (`SYNC_LOCAL_KEYS`): an Main melden und von dort übernehmen.
import { SYNC_LOCAL_KEYS, type SyncLocal } from '@shared/sync'
import { reloadSettings } from '../editor/settings'
import { reloadChangesView } from '../git/changesView'
import { reloadHiddenEntries } from '../plugins/state'
import { reloadFontSize } from '../terminal/registry'

const CHECK_MS = 3000

function read(): SyncLocal {
  const out: SyncLocal = {}
  for (const k of SYNC_LOCAL_KEYS) {
    const v = localStorage.getItem(k)
    if (v !== null) out[k] = v
  }
  return out
}

let sent = ''
function report(): void {
  const values = read()
  const json = JSON.stringify(values)
  if (json === sent) return
  sent = json
  window.stellwerk.syncLocal(values)
}

/** Die Module schreiben ihre Werte selbst; ein kurzer Vergleich alle paar Sekunden spart eine Meldung an jeder Stelle. */
export function startLocalSync(): void {
  window.stellwerk.onSyncLocal((values) => {
    for (const [k, v] of Object.entries(values)) localStorage.setItem(k, v)
    reloadSettings()
    reloadChangesView()
    reloadHiddenEntries()
    reloadFontSize()
    report()
  })
  report()
  setInterval(report, CHECK_MS)
}
