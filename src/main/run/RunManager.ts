import { stripVTControlCharacters } from 'node:util'
import { descendants, type Proc, type ProcTable } from '../inspect/ProcessTree'
import { toPosix } from '@shared/paths'
import { cleanRuns, parseEnv, runId, type RunAction, type RunProfile, type RunState } from '@shared/run'
import { portOf, urlsIn, type Probe } from './detect'

/** Der Teil des PtyManagers, den Startprofile brauchen. */
export interface RunPty {
  spawn(id: string, cwd: string, run: { command: string; env: Record<string, string> }): void
  write(id: string, data: string): void
  resize(id: string, cols: number, rows: number): void
  pid(id: string): number | null
  killAll(): Promise<void>
}

/**
 * Projekt auf einem anderen Rechner (`shared/host.ts`): Prozesse, Ports und Seiten liegen dort. Die Adressen, die
 * stellwerk zeigt, führen über einen weitergeleiteten lokalen Port dorthin.
 */
export interface RunSide {
  folder(root: string, dir: string): Promise<string>
  /** Prozess des Laufs auf dem Host (das lokale pty ist nur ssh). */
  shell(id: string): Promise<number | null>
  procs(): Promise<ProcTable | null>
  ports(pids: number[]): Promise<number[]>
  probe(url: string): Promise<Probe>
  branch(cwd: string): Promise<string | null>
  kill(pid: number, signal: 'SIGTERM' | 'SIGKILL'): Promise<void>
  /** Port des Hosts lokal erreichbar machen; liefert den lokalen Port und gibt ihn mit `close` wieder frei. */
  forward(port: number): Promise<{ port: number; close(): void }>
}

export interface RunDeps {
  pty(events: { onData(id: string, data: string): void; onExit(id: string, code: number): void }): RunPty
  group(groupId: string): { cwd: string; runs: RunProfile[] } | null
  /** Ordner eines Profils (wirft, wenn er nicht im Projekt liegt). */
  folder(root: string, dir: string): string
  procs(): Promise<ProcTable | null>
  ports(pids: number[]): Promise<number[]>
  probe(url: string): Promise<Probe>
  branch(cwd: string): Promise<string | null>
  /** Windows: beendet den Prozess hart und samt allen Kindern, das Signal zählt dort nicht. */
  kill(pid: number, signal: 'SIGTERM' | 'SIGKILL'): void
  /** Liegt das Projekt auf einem Host: dessen Seite; sonst null. */
  remote?(groupId: string): RunSide | null
  /** Standard: das System, auf dem stellwerk läuft. */
  platform?: string
  onData(id: string, data: string): void
  /** Neuer Lauf: bisherige Ausgabe verwerfen. */
  onReset(id: string): void
  onState(all: RunState[]): void
}

/** Solange die Oberfläche gesucht wird bzw. danach. */
const FAST_MS = 1500
const SLOW_MS = 6000
/** So lange nach ⌃C bzw. SIGTERM, bis härter beendet wird. */
const GRACE_MS = 5000
/** Danach zählt auch ein Port fremder Prozesse: Gradle-Daemon und Docker starten die App nicht unter uns. */
const FOREIGN_MS = 10_000
/** So lange haben echte Seiten Vorrang vor Weiterleitungen: auch ein Backend leitet gern zum Login um. */
const REDIRECT_MS = 15_000
/** Danach gilt: hat keine Oberfläche (reine API, Worker). */
const GIVE_UP_MS = 180_000
const TAIL = 64 * 1024
/** cmd.exe nach ⌃C in einer `.cmd`: „Batchvorgang abbrechen (J/N)?“ – in jeder Sprache ein Buchstabe, dann `/N)?`. */
const BATCH_PROMPT = /\(\p{L}\/N\)\?\s*$/u

interface Run {
  state: RunState
  cwd: string
  output: string
  timer: NodeJS.Timeout | null
  /** Wartet auf das Ende (Stoppen, Neustart). */
  waiting: (() => void)[]
  kills: NodeJS.Timeout[]
  /** Prozesse beim Stoppen: was danach noch lebt, wird beendet. */
  family: Proc[]
  stopping: boolean
  /** Projekt auf einem Host: dessen Seite. */
  side: RunSide | null
  /** Weitergeleitete Ports: Port auf dem Host → lokaler Port. */
  forwards: Map<number, { port: number; close(): void }>
  /** Schon als Seite erkannte Adressen auf dem Host. */
  known: Set<string>
}

/**
 * Startet die Profile der Projekte, je Profil höchstens einmal und immer im Projektordner (nie im Worktree eines Tabs).
 * Findet heraus, wo die Oberfläche läuft, und beendet mit dem Programm auch alles, was es gestartet hat.
 */
export class RunManager {
  private runs = new Map<string, Run>()
  private pty: RunPty
  private readonly win: boolean

  constructor(private deps: RunDeps) {
    this.win = (deps.platform ?? process.platform) === 'win32'
    this.pty = deps.pty({ onData: (id, d) => this.data(id, d), onExit: (id, c) => this.exited(id, c) })
  }

  states(): RunState[] {
    return [...this.runs.values()].map((r) => r.state)
  }

  /** Letzte Ausgabe eines Laufs (roh). */
  output(id: string): string {
    return this.runs.get(id)?.output ?? ''
  }

  write(id: string, data: string): void {
    this.pty.write(id, data)
  }

  resize(id: string, cols: number, rows: number): void {
    this.pty.resize(id, cols, rows)
  }

  /** `profileId` null = alle Profile der Gruppe. */
  async action(groupId: string, profileId: string | null, action: RunAction): Promise<void> {
    const profiles = (this.deps.group(groupId)?.runs ?? []).filter((r) => !profileId || r.id === profileId)
    await Promise.all(
      profiles.map(async (p) => {
        if (action !== 'start') await this.stop(runId(groupId, p.id))
        if (action !== 'stop') this.start(groupId, p.id)
      }),
    )
  }

  private start(groupId: string, profileId: string): void {
    const id = runId(groupId, profileId)
    const group = this.deps.group(groupId)
    // Frisch lesen: zwischen Stoppen und Starten kann sich das Profil geändert haben.
    const profile = cleanRuns(group?.runs).find((r) => r.id === profileId)
    if (!group || !profile || this.active(id)) return
    const run: Run = {
      state: {
        groupId,
        profileId,
        status: 'running',
        exitCode: null,
        ports: [],
        url: profile.url || null,
        pages: [],
        branch: null,
        startedAt: Date.now(),
      },
      cwd: group.cwd,
      output: '',
      timer: null,
      waiting: [],
      kills: [],
      family: [],
      stopping: false,
      side: this.deps.remote?.(groupId) ?? null,
      forwards: new Map(),
      known: new Set(),
    }
    this.runs.set(id, run)
    this.deps.onReset(id)
    if (run.side) return void this.startRemote(id, run, group.cwd, profile)
    try {
      this.pty.spawn(id, this.folder(group.cwd, profile.dir), {
        command: profile.command,
        // turbo: fortlaufende Ausgabe statt seiner Vollbild-Ansicht – darin stehen die Adressen, und sie lässt sich an
        // Claude geben. Das Profil kann es überschreiben.
        env: { TURBO_UI: 'false', ...parseEnv(profile.env) },
      })
    } catch (e) {
      this.data(id, `${e instanceof Error ? e.message : String(e)}\r\n`)
      run.state = { ...run.state, status: 'failed' }
    }
    this.emit()
    if (run.state.status === 'running') this.poll(id, run, 300)
  }

  /** Auf einem Host: den Ordner prüft dessen Seite, und eine fest eingetragene Adresse braucht ihren Port hier. */
  private async startRemote(id: string, run: Run, root: string, profile: RunProfile): Promise<void> {
    const side = run.side!
    this.set(run, { url: null })
    this.emit()
    try {
      const cwd = await side.folder(root, toPosix(profile.dir))
      if (this.runs.get(id) !== run) return
      this.pty.spawn(id, cwd, {
        command: profile.command,
        env: { TURBO_UI: 'false', ...parseEnv(profile.env) },
      })
    } catch (e) {
      this.data(id, `${e instanceof Error ? e.message : String(e)}\r\n`)
      this.set(run, { status: 'failed' })
      return
    }
    if (profile.url) {
      const url = await this.expose(run, profile.url).catch(() => null)
      if (this.runs.get(id) === run && run.state.status === 'running') this.set(run, { url })
    }
    this.poll(id, run, 300)
  }

  /** Adresse auf dem Host → Adresse, unter der sie hier zu erreichen ist. */
  private async expose(run: Run, url: string): Promise<string> {
    if (!run.side) return url
    const u = new URL(url)
    const remote = portOf(url)
    let f = run.forwards.get(remote)
    if (!f) {
      f = await run.side.forward(remote)
      // Inzwischen beendet: gleich wieder freigeben.
      if (run.state.status !== 'running') {
        f.close()
        throw new Error('stopped')
      }
      run.forwards.set(remote, f)
    }
    u.hostname = 'localhost'
    u.port = String(f.port)
    return u.href
  }

  private release(run: Run): void {
    for (const f of run.forwards.values()) f.close()
    run.forwards.clear()
    run.known.clear()
  }

  /** Prozess des Laufs: lokal der des ptys, auf einem Host der dort gestartete. */
  private shell(id: string, run: Run | undefined): Promise<number | null> {
    return run?.side ? run.side.shell(id).catch(() => null) : Promise.resolve(this.pty.pid(id))
  }

  private procs(run: Run | undefined): Promise<ProcTable | null> {
    return run?.side ? run.side.procs().catch(() => null) : this.deps.procs()
  }

  private kill(run: Run, pid: number, signal: 'SIGTERM' | 'SIGKILL'): void {
    if (run.side) void run.side.kill(pid, signal).catch(() => {})
    else this.deps.kill(pid, signal)
  }

  /** Profile wandern zwischen Geräten: ein unter Windows mit `\` gespeicherter Ordner gilt auch hier. */
  private folder(root: string, dir: string): string {
    try {
      return this.deps.folder(root, dir)
    } catch (e) {
      if (!dir.includes('\\')) throw e
      return this.deps.folder(root, toPosix(dir))
    }
  }

  private active(id: string): boolean {
    const s = this.runs.get(id)?.state.status
    return s === 'running' || s === 'stopping'
  }

  /** ⌃C wie im Terminal; reagiert das Programm nicht, SIGTERM und zuletzt SIGKILL. Fertig, wenn es beendet ist. */
  private async stop(id: string): Promise<void> {
    const run = this.runs.get(id)
    if (!run || !this.active(id)) return
    const ended = new Promise<void>((resolve) => run.waiting.push(resolve))
    if (!run.stopping) {
      run.stopping = true
      this.set(run, { status: 'stopping' })
      run.family = await this.family(id)
      if (this.active(id)) {
        this.pty.write(id, '\x03')
        run.kills = [
          setTimeout(() => void this.signal(id, run, 'SIGTERM'), GRACE_MS),
          setTimeout(() => void this.signal(id, run, 'SIGKILL'), GRACE_MS * 2),
        ]
      }
    }
    await ended
  }

  private async family(id: string): Promise<Proc[]> {
    const run = this.runs.get(id)
    const pid = await this.shell(id, run)
    const table = pid ? await this.procs(run) : null
    return pid && table ? descendants(table, pid) : []
  }

  private async signal(id: string, run: Run, signal: 'SIGTERM' | 'SIGKILL'): Promise<void> {
    const pid = await this.shell(id, run)
    // Windows: `kill` nimmt die Kinder mit – einzeln beendet liefen die eines schon beendeten Zwischenprozesses weiter.
    const all = this.win && !run.side ? [] : (await this.family(id)).map((p) => p.pid)
    if (pid) all.push(pid)
    if (this.runs.get(id) === run && this.active(id)) for (const p of all) this.kill(run, p, signal)
  }

  private data(id: string, data: string): void {
    const run = this.runs.get(id)
    if (run) {
      run.output = (run.output + data).slice(-TAIL)
      // Das Programm ist dann schon beendet, nur cmd wartet noch auf die Antwort: nicht die Gnadenfrist absitzen.
      if (this.win && run.stopping && BATCH_PROMPT.test(stripVTControlCharacters(run.output.slice(-400))))
        void this.signal(id, run, 'SIGKILL')
    }
    this.deps.onData(id, data)
  }

  private exited(id: string, code: number): void {
    const run = this.runs.get(id)
    if (!run) return
    if (run.timer) clearTimeout(run.timer)
    for (const k of run.kills) clearTimeout(k)
    const failed = !run.stopping && code !== 0
    this.release(run)
    this.set(run, {
      status: failed ? 'failed' : 'stopped',
      exitCode: failed ? code : null,
      ports: [],
      url: null,
      pages: [],
      startedAt: null,
    })
    void this.reap(run).finally(() => {
      for (const done of run.waiting.splice(0)) done()
    })
  }

  /** Übriggebliebene Kindprozesse (Dev-Server, der ⌃C ignoriert) beenden – sonst bleibt der Port belegt. */
  private async reap(run: Run): Promise<void> {
    if (!run.family.length) return
    const alive = async (): Promise<Proc[]> => {
      const table = await this.procs(run)
      // Gleiche Nummer und gleicher Befehl: nicht versehentlich einen neuen Prozess treffen.
      return run.family.filter((p) => table?.get(p.pid)?.args === p.args)
    }
    let left = await alive()
    if (!left.length) return
    for (const p of left) this.kill(run, p.pid, 'SIGTERM')
    for (let i = 0; i < 10 && left.length; i++) {
      await new Promise((r) => setTimeout(r, 200))
      left = await alive()
    }
    for (const p of left) this.kill(run, p.pid, 'SIGKILL')
  }

  private poll(id: string, run: Run, ms: number): void {
    run.timer = setTimeout(() => {
      void this.look(id, run)
        .catch(() => undefined)
        .finally(() => {
          if (this.runs.get(id) !== run || run.state.status !== 'running') return
          const age = Date.now() - (run.state.startedAt ?? 0)
          this.poll(id, run, run.state.url || age > GIVE_UP_MS ? SLOW_MS : FAST_MS)
        })
    }, ms)
  }

  private async look(id: string, run: Run): Promise<void> {
    const pid = await this.shell(id, run)
    if (!pid) return
    const side = run.side
    const [family, branch] = await Promise.all([
      this.family(id),
      side ? side.branch(run.cwd).catch(() => null) : this.deps.branch(run.cwd),
    ])
    const pids = [pid, ...family.map((p) => p.pid)]
    const ports = await (side ? side.ports(pids).catch(() => []) : this.deps.ports(pids))
    const { pages, url } = await this.findPages(run, ports)
    if (this.runs.get(id) === run && run.state.status === 'running')
      this.set(run, { ports, branch, pages, url: run.state.url ?? url })
  }

  /** Seiten in der Reihenfolge, in der die Ausgabe sie nennt; Ports ohne Nennung dahinter. */
  private async findPages(run: Run, ports: number[]): Promise<{ pages: string[]; url: string | null }> {
    const age = Date.now() - (run.state.startedAt ?? 0)
    const foreign = !ports.length && age > FOREIGN_MS
    // Genannt ist oft auch das Backend hinter einem Proxy – nur Adressen nehmen, die uns gehören.
    const own = urlsIn(run.output).filter((u) => foreign || ports.includes(portOf(u)))
    const named = new Set(own.map(portOf))
    const candidates = [...own, ...ports.filter((p) => !named.has(p)).map((p) => `http://localhost:${p}/`)]
    const pages: string[] = []
    let redirect: string | null = null
    for (const u of candidates.slice(0, 12)) {
      // Schon erkannte nicht bei jeder Runde neu abrufen.
      const r = run.known.has(u)
        ? 'page'
        : await (run.side ? run.side.probe(u).catch(() => null) : this.deps.probe(u))
      if (r === 'page' && !pages.some((x) => portOf(x) === portOf(u))) {
        pages.push(u)
        run.known.add(u)
      } else if (r === 'redirect') redirect ??= u
    }
    const first = pages[0] ?? (age > REDIRECT_MS ? redirect : null)
    if (!run.side) return { pages, url: first }
    // Auf einem Host: gezeigt wird, was hier zu erreichen ist.
    const here: string[] = []
    for (const u of pages) {
      const local = await this.expose(run, u).catch(() => null)
      if (local) here.push(local)
    }
    const url = first
      ? (here[pages.indexOf(first)] ?? (await this.expose(run, first).catch(() => null)))
      : null
    return { pages: here, url }
  }

  private set(run: Run, patch: Partial<RunState>): void {
    const next = { ...run.state, ...patch }
    if (JSON.stringify(next) === JSON.stringify(run.state)) return
    run.state = next
    this.emit()
  }

  private emit(): void {
    this.deps.onState(this.states())
  }

  /** Gruppe oder Profil gelöscht bzw. Projektordner gewechselt: beenden und vergessen. */
  sync(): void {
    for (const [id, run] of this.runs) {
      const g = this.deps.group(run.state.groupId)
      if (g && g.cwd === run.cwd && g.runs.some((r) => r.id === run.state.profileId)) continue
      if (run.stopping && this.active(id)) continue
      void this.stop(id).then(() => {
        if (this.runs.get(id) !== run) return
        this.runs.delete(id)
        this.emit()
      })
    }
  }

  /** Vor dem Beenden der App: alles stoppen, höchstens einige Sekunden. */
  async shutdown(timeoutMs = 4000): Promise<void> {
    const ids = [...this.runs.keys()].filter((id) => this.active(id))
    if (ids.length) {
      let timer: NodeJS.Timeout | undefined
      await Promise.race([
        Promise.all(ids.map((id) => this.stop(id))),
        new Promise((r) => (timer = setTimeout(r, timeoutMs))),
      ])
      clearTimeout(timer)
      for (const id of ids) {
        const run = this.runs.get(id)
        if (!run || !this.active(id)) continue
        for (const k of run.kills) clearTimeout(k)
        await this.signal(id, run, 'SIGKILL')
      }
    }
    await this.pty.killAll()
  }
}
