import * as pty from 'node-pty'
import { commandArgs, shellEnv, tabArgs, userShell } from './env'
import { CwdScanner } from './cwdOsc'
import { killTree } from '../proc/program'
import { INITIAL_PTY_SIZE } from '@shared/types'

interface Entry {
  proc: pty.IPty
  buffer: string
  flushTimer: NodeJS.Timeout | null
  /** Windows: Ordner, den die Shell zuletzt gemeldet hat. */
  cwd: string | null
}

export interface PtyEvents {
  onData(id: string, data: string): void
  /** `ranMs`: wie lange der Prozess lief. */
  onExit(id: string, exitCode: number, ranMs: number): void
}

/** Statt der Login-Shell: Programm, das das Terminal stellt (ssh, docker, wsl für Projekte auf einem Host). */
export interface PtyLaunch {
  file: string
  args: string[]
  env?: Record<string, string>
}

/** Windows kennt keine Signale: node-pty wirft dort bei jedem, ohne etwas zu beenden. */
const signal = (name: string): string | undefined => (process.platform === 'win32' ? undefined : name)

/** Ein node-pty (Login-Shell) pro Tab. Ausgabe wird kurz gesammelt, um IPC zu sparen. */
export class PtyManager {
  private ptys = new Map<string, Entry>()

  /** @param dataDir App-Daten dieser Instanz (dort sucht der Gruppen-Hook den Kontext). */
  constructor(
    private events: PtyEvents,
    private dataDir: string,
  ) {}

  /** `run`: kein interaktives Terminal, sondern ein Befehl mit eigener Umgebung; endet mit ihm. */
  spawn(
    id: string,
    cwd: string,
    initialCommand?: string,
    run?: { command: string; env: Record<string, string> },
    launch?: PtyLaunch,
  ): void {
    // Neustart unter derselben Kennung: Größe des bisherigen Terminals behalten, dessen Ende zählt nicht mehr.
    const old = this.ptys.get(id)
    const started = Date.now()
    const file = launch?.file ?? userShell()
    const args = launch?.args ?? (run ? commandArgs(run.command) : tabArgs())
    const proc = pty.spawn(file, args, {
      name: 'xterm-256color',
      cols: old?.proc.cols ?? INITIAL_PTY_SIZE.cols,
      rows: old?.proc.rows ?? INITIAL_PTY_SIZE.rows,
      cwd,
      // Tab-ID für den Gruppen-Hook (findet darüber seinen Kontext, auch nach Gruppenwechsel).
      env: {
        ...shellEnv(),
        ...run?.env,
        ...launch?.env,
        STELLWERK_TAB_ID: id,
        STELLWERK_DATA_DIR: this.dataDir,
      },
    })
    if (old) this.kill(id)
    const entry: Entry = { proc, buffer: '', flushTimer: null, cwd: null }
    this.ptys.set(id, entry)
    // Nur Windows und nur Tabs dieses Rechners: sonst kennt das System den Ordner, ein Startprofil bleibt, wo es
    // ist, und auf einem Host meldet ihn der Agent.
    const scanner = process.platform === 'win32' && !run && !launch ? new CwdScanner() : null

    // Startbefehl erst schreiben, wenn die Shell fertig ist: Ausgabe 300 ms ruhig (spätestens nach 4 s).
    let pendingCommand = initialCommand
    let quiet: NodeJS.Timeout | null = null
    let fallback: NodeJS.Timeout | null = null
    const sendCommand = (): void => {
      if (quiet) clearTimeout(quiet)
      if (fallback) clearTimeout(fallback)
      if (!pendingCommand) return
      const cmd = pendingCommand
      pendingCommand = undefined
      proc.write(`${cmd}\r`)
    }
    if (pendingCommand) fallback = setTimeout(sendCommand, 4000)

    proc.onData((data) => {
      if (this.ptys.get(id) !== entry) return
      if (pendingCommand) {
        if (quiet) clearTimeout(quiet)
        quiet = setTimeout(sendCommand, 300)
      }
      entry.cwd = scanner?.push(data) ?? entry.cwd
      entry.buffer += data
      if (!entry.flushTimer) {
        entry.flushTimer = setTimeout(() => {
          entry.flushTimer = null
          const out = entry.buffer
          entry.buffer = ''
          if (this.ptys.get(id) === entry) this.events.onData(id, out)
        }, 4)
      }
    })
    proc.onExit(({ exitCode }) => {
      if (quiet) clearTimeout(quiet)
      if (fallback) clearTimeout(fallback)
      if (entry.flushTimer) clearTimeout(entry.flushTimer)
      if (this.ptys.get(id) !== entry) return
      if (entry.buffer) this.events.onData(id, entry.buffer)
      this.ptys.delete(id)
      this.events.onExit(id, exitCode, Date.now() - started)
    })
  }

  write(id: string, data: string): void {
    this.ptys.get(id)?.proc.write(data)
  }

  resize(id: string, cols: number, rows: number): void {
    if (cols < 2 || rows < 2) return
    try {
      this.ptys.get(id)?.proc.resize(Math.floor(cols), Math.floor(rows))
    } catch {
      // pty bereits beendet
    }
  }

  pid(id: string): number | null {
    return this.ptys.get(id)?.proc.pid ?? null
  }

  /** Windows: von der Shell gemeldeter Ordner (ungeprüft), sonst null. */
  reportedCwd(id: string): string | null {
    return this.ptys.get(id)?.cwd ?? null
  }

  processName(id: string): string {
    try {
      return this.ptys.get(id)?.proc.process ?? ''
    } catch {
      return ''
    }
  }

  kill(id: string): void {
    const e = this.ptys.get(id)
    if (!e) return
    try {
      e.proc.kill(signal('SIGHUP'))
    } catch {
      // schon weg
    }
  }

  /**
   * Beendet alle Shells und wartet, bis node-pty jeden Exit gemeldet hat. Wichtig vor dem Beenden der App:
   * Meldet node-pty einen Exit erst, während Node schon abgebaut wird, wirft das Addon eine C++-Exception
   * und die App stürzt mit SIGABRT ab. Hängende Shells bekommen nach `graceMs` ein SIGKILL.
   * Windows: `kill()` schließt die Konsole und beendet alles, was an ihr hängt; was dann noch lebt, beendet `taskkill`
   * samt Kindern.
   */
  killAll(graceMs = 1000, timeoutMs = 3000): Promise<void> {
    if (this.ptys.size === 0) return Promise.resolve()
    const entries = [...this.ptys.values()]
    const exited = entries.map((e) => new Promise<void>((resolve) => e.proc.onExit(() => resolve())))
    for (const id of this.ptys.keys()) this.kill(id)
    const kill = setTimeout(() => {
      for (const e of this.ptys.values()) {
        try {
          if (process.platform === 'win32') killTree(e.proc.pid)
          else e.proc.kill('SIGKILL')
        } catch {
          // schon weg
        }
      }
    }, graceMs)
    let timeout: NodeJS.Timeout | undefined
    return Promise.race([
      Promise.all(exited).then(() => undefined),
      new Promise<void>((resolve) => (timeout = setTimeout(resolve, timeoutMs))),
    ]).finally(() => {
      clearTimeout(kill)
      clearTimeout(timeout)
    })
  }
}
