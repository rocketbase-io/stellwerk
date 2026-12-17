// SQLite im eigenen Prozess aus Sicht des Plugins: dieselbe `Session`, jeder Aufruf als Nachricht. Ein Prozess statt
// eines Threads, weil sich nur ein Prozess mitten in SQLite beenden lässt (Threads warten, bis SQLite fertig ist).
import { fork, type ChildProcess } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import type { ConnectOptions, Session } from './types'

type Method = Exclude<keyof Session, 'cancel' | 'close'>
export interface WorkerCall {
  id: number
  method: Method
  args: unknown[]
}
export type WorkerReply =
  | { id: number; ok: true; result: unknown }
  | { id: number; ok: false; error: { message: string; code?: string } }

const METHODS = new Set<Method>([
  'schemas',
  'objects',
  'structure',
  'completion',
  'graph',
  'query',
  'exec',
  'useSchema',
])

/** Im Worker: einen Aufruf gegen die Sitzung ausführen. */
export async function handleCall(session: Session, m: WorkerCall): Promise<WorkerReply> {
  try {
    if (!METHODS.has(m.method)) throw new Error(`Unknown method ${String(m.method)}`)
    const fn = session[m.method] as (...a: unknown[]) => Promise<unknown>
    return { id: m.id, ok: true, result: await fn(...m.args) }
  } catch (e) {
    return {
      id: m.id,
      ok: false,
      error: { message: (e as Error).message, code: (e as { code?: string }).code },
    }
  }
}

const asError = (e: { message: string; code?: string }): Error =>
  Object.assign(new Error(e.message), { code: e.code })

/**
 * `url` = gebündelter Worker (`sqlite.worker.mjs` neben `main.mjs`), läuft mit dem Node des Plugins (in stellwerk
 * Electron mit `ELECTRON_RUN_AS_NODE`). Startet beim ersten Aufruf und nach einem Abbruch neu; eine offene
 * Transaktion geht beim Abbrechen verloren.
 */
export async function openSqliteWorker(
  opts: Pick<ConnectOptions, 'file' | 'readOnly'>,
  url: URL,
): Promise<Session> {
  let worker: ChildProcess | null = null
  let starting: Promise<ChildProcess> | null = null
  let next = 1
  /** In Sendereihenfolge; der Prozess arbeitet sie nacheinander ab, die erste läuft gerade. */
  const pending = new Map<
    number,
    { call: WorkerCall; resolve: (v: unknown) => void; reject: (e: Error) => void }
  >()

  const failAll = (e: Error): void => {
    for (const p of pending.values()) p.reject(e)
    pending.clear()
  }

  const start = (): Promise<ChildProcess> =>
    (starting ??= new Promise<ChildProcess>((resolve, reject) => {
      const w = fork(fileURLToPath(url), [JSON.stringify({ file: opts.file, readOnly: opts.readOnly })], {
        execPath: process.execPath,
        env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
        stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
        serialization: 'advanced',
      })
      let stderr = ''
      w.stderr?.on('data', (d: Buffer) => (stderr = (stderr + d.toString()).slice(-2000)))
      w.once('message', (m: { ready: boolean; error?: { message: string; code?: string } }) => {
        if (!m.ready) {
          w.kill('SIGKILL')
          starting = null
          return reject(asError(m.error ?? { message: 'SQLite failed to open' }))
        }
        w.on('message', (r: WorkerReply) => {
          const p = pending.get(r.id)
          pending.delete(r.id)
          if (!p) return
          if (r.ok) p.resolve(r.result)
          else p.reject(asError(r.error))
        })
        worker = w
        resolve(w)
      })
      w.on('error', (e) => {
        failAll(e)
        if (worker === w) worker = null
        starting = null
        reject(e)
      })
      w.on('exit', (code, signal) => {
        if (worker === w) {
          // Unerwartet beendet (Absturz): laufende Aufrufe scheitern, der nächste startet neu.
          worker = null
          starting = null
          failAll(new Error(`SQLite process exited (${signal ?? code})${stderr ? `: ${stderr.trim()}` : ''}`))
        }
        // Sonst: absichtlich beendet (Abbrechen/Schließen) – dort ist schon aufgeräumt, ein neuer Start läuft evtl.
        reject(new Error(`SQLite process exited (${signal ?? code})${stderr ? `: ${stderr.trim()}` : ''}`))
      })
    }))

  const call =
    (method: Method) =>
    async (...args: unknown[]): Promise<never> => {
      const w = worker ?? (await start())
      const id = next++
      return new Promise((resolve, reject) => {
        const msg: WorkerCall = { id, method, args }
        pending.set(id, { call: msg, resolve: resolve as (v: unknown) => void, reject })
        w.send(msg)
      })
    }

  await start()
  return {
    schemas: call('schemas'),
    objects: call('objects'),
    structure: call('structure'),
    completion: call('completion'),
    graph: call('graph'),
    query: call('query'),
    exec: call('exec'),
    useSchema: call('useSchema'),
    /** Beendet den Prozess mitten in SQLite. Nur die laufende Anfrage scheitert; wartende gehen an den neuen. */
    async cancel() {
      if (!worker || !pending.size) return
      const w = worker
      worker = null
      starting = null
      const [first, ...waiting] = [...pending.values()]
      pending.clear()
      w.kill('SIGKILL')
      first.reject(Object.assign(new Error('Query cancelled'), { code: 'CANCELLED' }))
      if (!waiting.length) return
      try {
        const fresh = await start()
        for (const p of waiting) {
          pending.set(p.call.id, p)
          fresh.send(p.call)
        }
      } catch (e) {
        for (const p of waiting) p.reject(e as Error)
      }
    },
    async close() {
      const w = worker
      worker = null
      starting = null
      failAll(Object.assign(new Error('Connection closed'), { code: 'CANCELLED' }))
      w?.kill()
    },
  }
}
