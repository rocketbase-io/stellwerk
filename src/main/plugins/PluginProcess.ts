import { t } from '@shared/i18n'
import { errorMessage, type HostInit, type HostMessage } from './protocol'

/** Verbindung zu einem gestarteten Prozess (in Tests ersetzbar). */
export interface HostChild {
  post(m: HostMessage): void
  kill(): void
}
export type ForkHost = (on: {
  message(m: HostMessage): void
  exit(code: number | null): void
  output(text: string): void
}) => HostChild

export interface ProcessDeps {
  fork: ForkHost
  init(): HostInit
  /** Aufruf des Plugins an stellwerk (prüft Rechte). */
  onCall(method: string, args: unknown[]): Promise<unknown>
  onEvent(name: string, args: unknown[]): void
  onLog(text: string): void
  /** Läuft, beendet oder nach zu vielen Abstürzen angehalten. */
  onState(state: 'running' | 'stopped' | 'failed', error: string | null): void
}

const START_TIMEOUT = 15_000
const PING_TIMEOUT = 5000
const MAX_CRASHES = 3
const CRASH_WINDOW = 5 * 60_000

interface Pending {
  resolve(v: unknown): void
  reject(e: Error): void
  timer: NodeJS.Timeout
}

/**
 * Prozess eines Plugins: startet beim ersten Aufruf, beendet hängende Prozesse und hält das Plugin nach drei
 * Abstürzen in fünf Minuten an. Ein Fehler hier trifft nur dieses Plugin.
 */
export class PluginProcess {
  private child: HostChild | null = null
  private starting: Promise<void> | null = null
  private ready: { resolve(): void; reject(e: Error): void } | null = null
  private pending = new Map<number, Pending>()
  private pings = new Map<number, NodeJS.Timeout>()
  private seq = 0
  private crashes: number[] = []
  private failed: string | null = null
  /** Offene Aufrufe des Plugins (z. B. eine Rückfrage an den Nutzer): so lange läuft keine Frist ab. */
  private inbound = 0

  constructor(private deps: ProcessDeps) {}

  get running(): boolean {
    return this.child !== null
  }

  start(): Promise<void> {
    if (this.failed) return Promise.reject(new Error(this.failed))
    this.starting ??= new Promise<void>((resolve, reject) => {
      let timer: NodeJS.Timeout | null = null
      const done = (fn: () => void) => (): void => {
        if (timer) clearTimeout(timer)
        this.ready = null
        fn()
      }
      this.ready = {
        resolve: done(resolve),
        reject: (e) => done(() => reject(e))(),
      }
      const child = this.deps.fork({
        message: (m) => this.child === child && this.receive(m),
        exit: (code) => this.child === child && this.exited(code),
        output: (text) => this.deps.onLog(text),
      })
      this.child = child
      timer = setTimeout(() => this.crash(t('plugins:errors.startTimeout')), START_TIMEOUT)
      child.post({ t: 'init', init: this.deps.init() })
    }).then(() => this.deps.onState('running', null))
    return this.starting
  }

  async call(method: string, args: unknown[], timeoutMs = 30_000): Promise<unknown> {
    await this.start()
    const id = ++this.seq
    return new Promise((resolve, reject) => {
      const arm = (): NodeJS.Timeout =>
        setTimeout(() => {
          const p = this.pending.get(id)
          if (!p) return
          if (this.inbound > 0) {
            p.timer = arm()
            return
          }
          this.pending.delete(id)
          reject(new Error(t('plugins:errors.timeout')))
          this.ping()
        }, timeoutMs)
      this.pending.set(id, { resolve, reject, timer: arm() })
      this.child?.post({ t: 'call', id, method, args })
    })
  }

  /** Nur wenn der Prozess läuft – ein Ereignis startet kein Plugin. */
  event(name: string, args: unknown[]): void {
    if (this.child && !this.ready) this.child.post({ t: 'event', name, args })
  }

  /** Beenden, ohne es als Absturz zu zählen. Danach ist ein neuer Start möglich. */
  stop(): void {
    this.crashes = []
    this.failed = null
    this.end(t('plugins:errors.stopped'))
    this.deps.onState('stopped', null)
  }

  private receive(m: HostMessage): void {
    switch (m.t) {
      case 'ready':
        this.ready?.resolve()
        return
      case 'fatal':
        // Startet das Plugin nicht, hilft ein neuer Versuch nicht.
        this.failed = m.error
        this.end(m.error)
        this.deps.onState('failed', m.error)
        return
      case 'log':
        this.deps.onLog(String(m.text))
        return
      case 'pong':
        clearTimeout(this.pings.get(m.id))
        this.pings.delete(m.id)
        return
      case 'result': {
        const p = this.pending.get(m.id)
        if (!p) return
        this.pending.delete(m.id)
        clearTimeout(p.timer)
        if (m.ok) p.resolve(m.value)
        else p.reject(new Error(String(m.error)))
        return
      }
      case 'event':
        this.deps.onEvent(String(m.name), Array.isArray(m.args) ? m.args : [])
        return
      case 'call':
        void this.answer(m.id, String(m.method), Array.isArray(m.args) ? m.args : [])
    }
  }

  private async answer(id: number, method: string, args: unknown[]): Promise<void> {
    const child = this.child
    this.inbound += 1
    let reply: HostMessage
    try {
      reply = { t: 'result', id, ok: true, value: await this.deps.onCall(method, args) }
    } catch (e) {
      reply = { t: 'result', id, ok: false, error: errorMessage(e) }
    }
    // Nach einem Neustart zählt der Zähler wieder von vorn.
    if (this.child !== child) return
    this.inbound -= 1
    child?.post(reply)
  }

  /** Antwortet der Prozess gar nicht mehr, hängt er (Endlosschleife) → beenden. */
  private ping(): void {
    const id = ++this.seq
    this.pings.set(
      id,
      setTimeout(() => this.crash(t('plugins:errors.hung')), PING_TIMEOUT),
    )
    this.child?.post({ t: 'ping', id })
  }

  private exited(code: number | null): void {
    this.crash(t('plugins:errors.crashed', { code: code ?? '?' }))
  }

  private crash(reason: string): void {
    this.deps.onLog(reason)
    const now = Date.now()
    this.crashes = [...this.crashes.filter((at) => now - at < CRASH_WINDOW), now]
    if (this.crashes.length >= MAX_CRASHES) this.failed = t('plugins:errors.tooManyCrashes', { reason })
    this.end(reason)
    this.deps.onState(this.failed ? 'failed' : 'stopped', this.failed ?? reason)
  }

  private end(reason: string): void {
    const child = this.child
    this.child = null
    this.starting = null
    this.inbound = 0
    this.ready?.reject(new Error(reason))
    for (const p of this.pending.values()) {
      clearTimeout(p.timer)
      p.reject(new Error(reason))
    }
    this.pending.clear()
    for (const timer of this.pings.values()) clearTimeout(timer)
    this.pings.clear()
    child?.kill()
  }
}
