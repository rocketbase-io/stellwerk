// Eigener Prozess für SQLite: `node:sqlite` arbeitet synchron und kennt kein Unterbrechen. Hier blockiert eine lange
// Abfrage nur diesen Prozess, und Abbrechen beendet ihn (`sqliteWorker.ts`). Start mit den Optionen als JSON in argv.
import { openSqlite } from './sqlite'
import { handleCall, type WorkerCall } from './sqliteWorker'

const send = (m: unknown): void => void process.send!(m)
try {
  const session = openSqlite(JSON.parse(process.argv[2] ?? '{}'))
  process.on('message', (m: WorkerCall) => {
    void handleCall(session, m).then(send)
  })
  // Plugin-Prozess weg → hier auch Schluss.
  process.on('disconnect', () => process.exit(0))
  send({ ready: true })
} catch (e) {
  send({ ready: false, error: { message: (e as Error).message, code: (e as { code?: string }).code } })
}
