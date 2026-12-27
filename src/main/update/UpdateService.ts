import { FEEDS, type UpdateChannel, type UpdateState } from '@shared/update'

/** Der Teil von electron-updater, den wir brauchen. */
export interface UpdateDriver {
  setFeed(url: string, prerelease: boolean): void
  /** Sucht und lädt im Hintergrund; true = eine neuere Version liegt bereit (geprüft). Wirft, wenn etwas scheitert. */
  check(): Promise<boolean>
  /** App schließen, austauschen und neu starten. */
  install(): void
  on(e: {
    available(version: string): void
    progress(percent: number): void
    downloaded(version: string): void
  }): void
}

export interface UpdateDeps {
  /** null = diese App kann sich nicht aktualisieren (Dev, selbst gebaut, Paket ohne eigenen Updater wie .deb). */
  driver: UpdateDriver | null
  current: string
  channel(): UpdateChannel
  /** Von selbst suchen und laden? */
  automatic(): boolean
  onState(s: UpdateState): void
}

export type CheckResult = 'off' | 'none' | 'found' | 'failed'

const FIRST_MS = 20_000
const EVERY_MS = 4 * 60 * 60_000

/**
 * Sucht nach neuen Versionen und lädt sie im Hintergrund. Eingespielt wird beim nächsten Beenden oder auf Wunsch
 * sofort – nie von selbst: an der laufenden App hängen Terminals und Claude-Sessions.
 */
export class UpdateService {
  private state: UpdateState
  private timer: NodeJS.Timeout | null = null
  private running: Promise<CheckResult> | null = null

  constructor(private deps: UpdateDeps) {
    this.state = {
      status: deps.driver ? 'idle' : 'off',
      current: deps.current,
      channel: deps.channel(),
      version: null,
      percent: 0,
    }
    deps.driver?.on({
      available: (version) => this.set({ status: 'downloading', version, percent: 0 }),
      progress: (percent) => {
        if (this.state.status === 'downloading') this.set({ percent: Math.floor(percent) })
      },
      downloaded: (version) => this.set({ status: 'ready', version, percent: 100 }),
    })
  }

  get(): UpdateState {
    return this.state
  }

  start(): void {
    if (!this.deps.driver) return
    this.schedule(FIRST_MS)
  }

  stop(): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
  }

  private schedule(ms: number): void {
    this.stop()
    this.timer = setTimeout(() => {
      this.schedule(EVERY_MS)
      // Kein Netz, Release wird gerade ersetzt …: beim nächsten Mal wieder.
      if (this.deps.automatic()) void this.check()
    }, ms)
  }

  /** Jetzt suchen (Menü oder Zeitplan). Läuft schon eine Suche, gilt ihr Ergebnis. */
  check(): Promise<CheckResult> {
    this.running ??= this.search().finally(() => (this.running = null))
    return this.running
  }

  private async search(): Promise<CheckResult> {
    const { driver } = this.deps
    if (!driver) return 'off'
    const channel = this.deps.channel()
    const before = this.state.status
    if (before === 'idle') this.set({ status: 'checking', channel })
    else this.set({ channel })
    try {
      driver.setFeed(FEEDS[channel], channel === 'preview')
      return (await driver.check()) ? 'found' : 'none'
    } catch (e) {
      console.error('[stellwerk] Update', e)
      // Download abgebrochen oder Signatur abgelehnt: die nächste Suche beginnt neu.
      if (this.state.status === 'downloading') this.set({ status: 'idle', version: null, percent: 0 })
      return 'failed'
    } finally {
      if (this.state.status === 'checking') this.set({ status: 'idle' })
    }
  }

  /** Kanal gewechselt oder Automatik eingeschaltet: gleich nachsehen. */
  changed(): void {
    this.set({ channel: this.deps.channel() })
    if (this.deps.driver && this.deps.automatic()) void this.check()
  }

  /** Der Aufrufer hat vorher alles beendet. false = es ist nichts bereit. */
  install(): boolean {
    if (this.state.status !== 'ready' || !this.deps.driver) return false
    this.stop()
    this.deps.driver.install()
    return true
  }

  private set(patch: Partial<UpdateState>): void {
    const next = { ...this.state, ...patch }
    if (JSON.stringify(next) === JSON.stringify(this.state)) return
    this.state = next
    this.deps.onState(next)
  }
}
