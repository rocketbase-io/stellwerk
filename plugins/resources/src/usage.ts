import type { TabInfo } from '../../../src/shared/plugin-api'

export interface Proc {
  pid: number
  ppid: number
  /** Bytes. */
  rss: number
  cpu: number
  name: string
}

export interface TabUsage {
  id: string
  name: string
  folder: string
  memory: number
  cpu: number
  processes: number
  top: { name: string; memory: number } | null
}

/**
 * Spalten für `ps -A -o …`. macOS nennt unter `comm` den ganzen Pfad des Programms; Linux kürzt dort auf 15 Zeichen
 * und zeigt bei Node „MainThread“, deshalb dort die Befehlszeile (`args`), von der nur das Programm zählt.
 */
export const psColumns = (platform: string): string =>
  `pid=,ppid=,rss=,pcpu=,${platform === 'linux' ? 'args' : 'comm'}=`

/** Ausgabe von `ps -A -o` mit `psColumns` (rss in KB, je nach Sprache mit Dezimalkomma). */
export function parsePs(text: string, platform = 'darwin'): Proc[] {
  const program = (cmd: string): string => (platform === 'linux' ? cmd.trim().split(/\s+/)[0] : cmd.trim())
  return text.split('\n').flatMap((line) => {
    const m = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+([\d.,]+)\s+(.+)$/.exec(line)
    return m
      ? [
          {
            pid: Number(m[1]),
            ppid: Number(m[2]),
            rss: Number(m[3]) * 1024,
            cpu: Number(m[4].replace(',', '.')) || 0,
            name: program(m[5]).split('/').pop()!.replace(/^-/, '').replace(/:$/, ''),
          },
        ]
      : []
  })
}

/** Summe je Tab: die Shell und alle ihre Nachfahren. Größte zuerst. */
export function usageByTab(tabs: TabInfo[], procs: Proc[]): TabUsage[] {
  const byPid = new Map(procs.map((p) => [p.pid, p]))
  const children = new Map<number, Proc[]>()
  for (const p of procs) children.set(p.ppid, [...(children.get(p.ppid) ?? []), p])
  return tabs
    .flatMap((tab): TabUsage[] => {
      const root = tab.pid === null ? undefined : byPid.get(tab.pid)
      if (!root) return []
      const all = [root]
      const seen = new Set([root.pid])
      for (let i = 0; i < all.length; i++)
        for (const c of children.get(all[i].pid) ?? [])
          if (!seen.has(c.pid)) {
            seen.add(c.pid)
            all.push(c)
          }
      const top = all.reduce((a, b) => (b.rss > a.rss ? b : a))
      return [
        {
          id: tab.id,
          name: tab.name,
          folder: tab.folder,
          memory: all.reduce((n, p) => n + p.rss, 0),
          cpu: all.reduce((n, p) => n + p.cpu, 0),
          processes: all.length,
          top: { name: top.name, memory: top.rss },
        },
      ]
    })
    .sort((a, b) => b.memory - a.memory)
}

export function formatBytes(n: number, lang: string): string {
  const gb = n / 1024 ** 3
  return gb >= 1
    ? `${gb.toLocaleString(lang, { maximumFractionDigits: 1, minimumFractionDigits: 1 })} GB`
    : `${Math.round(n / 1024 ** 2).toLocaleString(lang)} MB`
}
