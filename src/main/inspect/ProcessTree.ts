import { readdir, readFile } from 'node:fs/promises'
import { run } from './exec'
import { detectTool } from './detectTool'
import { HELPER_ARGS, WinProcs } from './winProcs'
import { killTree, spawnPiped } from '../proc/program'
import type { ToolKind } from '@shared/types'

export interface Proc {
  pid: number
  ppid: number
  args: string
  /** Startzeit, nur unter Windows bekannt (dort in 100 ns seit 1601). */
  start?: number
}

export type ProcTable = Map<number, Proc>

/** Parst die Ausgabe von `ps -A -o pid=,ppid=,args=` (Windows: dieselben Spalten, Zeilen enden auf CRLF). */
export function parsePs(output: string): ProcTable {
  const table: ProcTable = new Map()
  for (const line of output.split(/\r?\n/)) {
    const m = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line)
    if (!m) continue
    const pid = Number(m[1])
    table.set(pid, { pid, ppid: Number(m[2]), args: m[3] })
  }
  return table
}

// Windows hat kein ps: ein dauerhaft laufendes PowerShell liefert die Liste (`winProcs.ts`).
let winProcs: WinProcs | null = null

function windowsProcs(): WinProcs {
  if (winProcs) return winProcs
  const helper = new WinProcs({
    start: () => {
      const child = spawnPiped('powershell.exe', HELPER_ARGS)
      child.stdout.setEncoding('utf8')
      child.stderr.resume()
      child.stdin.on('error', () => undefined)
      return {
        write: (line) => void child.stdin.write(line),
        onData: (cb) => void child.stdout.on('data', cb),
        onExit: (cb) => {
          child.on('error', cb)
          child.on('close', cb)
        },
        kill: () => {
          // Endet von selbst, sobald stdin zu ist; `killTree` für den Fall, dass er gerade in WMI hängt.
          child.stdin.destroy()
          killTree(child)
        },
      }
    },
  })
  // Endet stellwerk, schließt sich stdin des Helfers ohnehin; so bleibt er auch bei einem harten Ende nicht übrig.
  process.once('exit', () => helper.stop())
  winProcs = helper
  return helper
}

export async function readProcTable(): Promise<ProcTable | null> {
  if (process.platform === 'win32') return windowsProcs().read()
  const out = await run('ps', ['-A', '-o', 'pid=,ppid=,args='])
  if (out !== null) return parsePs(out)
  // Schlanke Container haben kein `ps` (procps fehlt): dort steht dasselbe in /proc.
  return process.platform === 'linux' ? readProcFs() : null
}

/** Ein Eintrag aus `/proc/<pid>/stat` und `cmdline`; der Name in Klammern darf Leerzeichen und Klammern enthalten. */
export function parseProcStat(pid: number, stat: string, cmdline: string): Proc | null {
  const open = stat.indexOf('(')
  const close = stat.lastIndexOf(')')
  if (open < 0 || close < open) return null
  const ppid = Number(stat.slice(close + 2).split(' ')[1])
  if (!Number.isInteger(ppid)) return null
  // Kernel-Threads haben keine Befehlszeile: dann der Name, wie `ps` ihn in eckigen Klammern zeigt.
  const args = cmdline.replace(/\0+$/, '').split('\0').join(' ') || `[${stat.slice(open + 1, close)}]`
  return { pid, ppid, args }
}

async function readProcFs(): Promise<ProcTable | null> {
  let entries: string[]
  try {
    entries = await readdir('/proc')
  } catch {
    return null
  }
  const table: ProcTable = new Map()
  await Promise.all(
    entries
      .filter((e) => /^\d+$/.test(e))
      .map(async (e) => {
        try {
          const [stat, cmdline] = await Promise.all([
            readFile(`/proc/${e}/stat`, 'utf8'),
            readFile(`/proc/${e}/cmdline`, 'utf8'),
          ])
          const p = parseProcStat(Number(e), stat, cmdline)
          if (p) table.set(p.pid, p)
        } catch {
          // Prozess schon weg
        }
      }),
  )
  return table.size ? table : null
}

/** Alle Nachfahren von `root` in Breitensuche (nähere zuerst). */
export function descendants(table: ProcTable, root: number): Proc[] {
  const children = new Map<number, Proc[]>()
  for (const p of table.values()) {
    const list = children.get(p.ppid)
    if (list) list.push(p)
    else children.set(p.ppid, [p])
  }
  const result: Proc[] = []
  const queue = [...(children.get(root) ?? [])]
  while (queue.length > 0) {
    const p = queue.shift()!
    result.push(p)
    queue.push(...(children.get(p.pid) ?? []))
  }
  return result
}

/** Das erste (oberste) erkannte KI-CLI unter `root`. */
export function findTool(table: ProcTable, root: number): { tool: ToolKind; pid: number | null } {
  for (const p of descendants(table, root)) {
    const tool = detectTool(p.args)
    if (tool !== 'none') return { tool, pid: p.pid }
  }
  return { tool: 'none', pid: null }
}

const WIN_PROGRAM = /\.(exe|com|cmd|bat)$/i

/**
 * Name des Programms aus der Befehlszeile eines Windows-Prozesses: ohne Ordner und Endung, klein
 * (`"C:\Program Files\nodejs\node.exe" x.js` → `node`). Pfade mit Leerzeichen stehen nicht immer in Anführungszeichen.
 */
export function winProgramName(args: string): string {
  const s = args.trim()
  const quoted = /^"([^"]*)"/.exec(s)
  const program =
    quoted?.[1] ?? /^(.+?\.(?:exe|com|cmd|bat))(?=\s|$)/i.exec(s)?.[1] ?? s.split(/\s+/)[0] ?? ''
  const name = program.split(/[\\/]/).pop() ?? ''
  return name.replace(WIN_PROGRAM, '').toLowerCase()
}

/** Gehört zur Konsole, nicht zu dem, was der Nutzer gestartet hat. */
const WIN_HELPERS = new Set(['conhost', 'openconsole'])

/**
 * Windows: Name des Programms, das im Terminal gerade vorn läuft. node-pty nennt dort nur den Terminaltyp
 * (`xterm-256color`). Vorn ist der tiefste Nachfahre der Shell, auf jeder Ebene der jüngste; ohne Kinder die Shell selbst.
 */
export function winForegroundName(table: ProcTable, shellPid: number): string {
  let current = table.get(shellPid)
  if (!current) return ''
  const seen = new Set([current.pid])
  for (;;) {
    const parent: Proc = current
    const children = [...table.values()].filter(
      (p) => p.ppid === parent.pid && !seen.has(p.pid) && !WIN_HELPERS.has(winProgramName(p.args)),
    )
    if (!children.length) break
    current = children.reduce((a, b) =>
      (b.start ?? 0) > (a.start ?? 0) || (b.start === a.start && b.pid > a.pid) ? b : a,
    )
    seen.add(current.pid)
  }
  return winProgramName(current.args)
}
