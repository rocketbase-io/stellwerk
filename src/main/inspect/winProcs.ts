// Prozessliste unter Windows. Es gibt kein `ps`, und ein `powershell.exe` je Abfrage (Start 0,3–1 s) wäre für den Poll
// alle 1,5 s zu teuer. Deshalb läuft ein PowerShell dauerhaft mit und antwortet je Zeile auf stdin mit der Tabelle.
import type { ProcTable } from './ProcessTree'

/** Zeile, die eine Antwort beendet; dahinter steht die Nummer der Anfrage. */
export const END_MARK = '##END'

// Je Anfrage (eine Zeile mit ihrer Nummer): `pid ppid start befehlszeile` je Prozess, dann die Endmarke. Nur die
// benötigten Spalten abfragen – alle Eigenschaften von Win32_Process zu lesen kostet ein Vielfaches. Systemprozesse haben
// keine Befehlszeile, dort steht der Name. Eine Zeile ohne doppelte Anführungszeichen: so kommt der Text unverändert
// als ein Argument an.
export const HELPER_SCRIPT = [
  "$ErrorActionPreference = 'SilentlyContinue';",
  '[Console]::OutputEncoding = New-Object Text.UTF8Encoding $false;',
  "$q = 'SELECT ProcessId,ParentProcessId,Name,CommandLine,CreationDate FROM Win32_Process';",
  'while ($null -ne ($id = [Console]::In.ReadLine())) {',
  '$sb = New-Object Text.StringBuilder;',
  'foreach ($p in Get-CimInstance -Query $q) {',
  '$t = 0; if ($p.CreationDate) { $t = $p.CreationDate.ToFileTimeUtc() };',
  '$c = $p.CommandLine; if (-not $c) { $c = $p.Name };',
  "[void]$sb.AppendLine(('{0} {1} {2} {3}' -f $p.ProcessId, $p.ParentProcessId, $t, ($c -replace '\\s+', ' ')))",
  '};',
  `[Console]::Out.Write($sb.ToString() + '${END_MARK} ' + $id + [Environment]::NewLine);`,
  '[Console]::Out.Flush()',
  '}',
].join(' ')

export const HELPER_ARGS = ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', HELPER_SCRIPT]

/**
 * Tabelle aus der Antwort des Helfers. Windows vergibt Prozessnummern neu und räumt die Elternnummer nie auf: ein
 * „Elternprozess“, der später als das Kind gestartet ist, trägt nur zufällig dessen alte Nummer – dann gilt das Kind
 * als elternlos (ppid 0), sonst hinge es im Baum eines fremden Tabs.
 */
export function parseWinProcs(output: string): ProcTable {
  const table: ProcTable = new Map()
  for (const line of output.replace(/^\uFEFF/, '').split(/\r?\n/)) {
    const m = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(.*)$/.exec(line)
    if (!m) continue
    const pid = Number(m[1])
    table.set(pid, { pid, ppid: Number(m[2]), start: Number(m[3]), args: m[4].trim() })
  }
  for (const p of table.values()) {
    const parent = table.get(p.ppid)
    if (parent && p.start && parent.start && parent.start > p.start) p.ppid = 0
  }
  return table
}

/** Setzt die Antworten aus Stücken zusammen: liefert je vollständiger Antwort Nummer und Text. */
export class ReplyReader {
  private buf = ''

  push(chunk: string): { id: number; body: string }[] {
    this.buf += chunk
    const out: { id: number; body: string }[] = []
    const re = new RegExp(`(?<=^|\\n)${END_MARK} (\\d+)\\r?\\n`, 'g')
    let from = 0
    for (let m = re.exec(this.buf); m; m = re.exec(this.buf)) {
      out.push({ id: Number(m[1]), body: this.buf.slice(from, m.index) })
      from = re.lastIndex
    }
    this.buf = this.buf.slice(from)
    return out
  }
}

/** Der laufende Helfer, so weit `WinProcs` ihn braucht (in Tests ersetzt). */
export interface HelperProcess {
  write(line: string): void
  onData(cb: (chunk: string) => void): void
  /** Auch bei einem Startfehler. */
  onExit(cb: () => void): void
  kill(): void
}

export interface WinProcsOptions {
  start(): HelperProcess
  timeoutMs?: number
  /** Nach einem Absturz oder Startfehler frühestens so viel später neu starten. */
  retryMs?: number
  now?: () => number
}

/**
 * Fragt den Helfer ab. Startet ihn bei Bedarf und nach einem Absturz neu; antwortet er nicht rechtzeitig, wird er
 * beendet. Gleichzeitige Anfragen teilen sich eine Antwort.
 */
export class WinProcs {
  private proc: HelperProcess | null = null
  private reader = new ReplyReader()
  private seq = 0
  private pending: { id: number; done: (t: ProcTable | null) => void; timer: NodeJS.Timeout } | null = null
  private current: Promise<ProcTable | null> | null = null
  private failedAt = -Infinity

  constructor(private o: WinProcsOptions) {}

  read(): Promise<ProcTable | null> {
    this.current ??= this.request().finally(() => (this.current = null))
    return this.current
  }

  /** Beim Beenden der App. */
  stop(): void {
    const p = this.proc
    this.drop(p)
    p?.kill()
  }

  private request(): Promise<ProcTable | null> {
    return new Promise((resolve) => {
      const proc = this.ensure()
      if (!proc) return resolve(null)
      const id = ++this.seq
      const timer = setTimeout(() => {
        // Hängt (WMI antwortet nicht): beenden, die nächste Anfrage startet einen neuen.
        this.failed(proc)
        proc.kill()
      }, this.o.timeoutMs ?? 5000)
      this.pending = { id, done: resolve, timer }
      try {
        proc.write(`${id}\n`)
      } catch {
        this.failed(proc)
      }
    })
  }

  private ensure(): HelperProcess | null {
    if (this.proc) return this.proc
    const now = (this.o.now ?? Date.now)()
    if (now - this.failedAt < (this.o.retryMs ?? 5000)) return null
    let proc: HelperProcess
    try {
      proc = this.o.start()
    } catch {
      this.failedAt = now
      return null
    }
    this.proc = proc
    this.reader = new ReplyReader()
    proc.onData((chunk) => {
      if (this.proc !== proc) return
      for (const r of this.reader.push(chunk)) {
        const p = this.pending
        if (!p || p.id !== r.id) continue
        this.pending = null
        clearTimeout(p.timer)
        p.done(parseWinProcs(r.body))
      }
    })
    proc.onExit(() => this.failed(proc))
    return proc
  }

  private failed(proc: HelperProcess): void {
    if (this.proc !== proc) return
    this.failedAt = (this.o.now ?? Date.now)()
    this.drop(proc)
  }

  private drop(proc: HelperProcess | null): void {
    if (this.proc !== proc) return
    this.proc = null
    const p = this.pending
    this.pending = null
    if (p) {
      clearTimeout(p.timer)
      p.done(null)
    }
  }
}
