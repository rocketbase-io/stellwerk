import { run } from './exec'
import { detectTool } from './detectTool'
import type { ToolKind } from '@shared/types'

export interface Proc {
  pid: number
  ppid: number
  args: string
}

export type ProcTable = Map<number, Proc>

/** Parst die Ausgabe von `ps -A -o pid=,ppid=,args=`. */
export function parsePs(output: string): ProcTable {
  const table: ProcTable = new Map()
  for (const line of output.split('\n')) {
    const m = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line)
    if (!m) continue
    const pid = Number(m[1])
    table.set(pid, { pid, ppid: Number(m[2]), args: m[3] })
  }
  return table
}

export async function readProcTable(): Promise<ProcTable | null> {
  const out = await run('ps', ['-A', '-o', 'pid=,ppid=,args='])
  return out === null ? null : parsePs(out)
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
