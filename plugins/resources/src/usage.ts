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

/**
 * Windows hat kein `ps`: Prozessliste über PowerShell (CIM), je Zeile `pid ppid speicher cpuzeit name`. Die
 * Auslastung gibt es dort nicht fertig, nur die verbrauchte Rechenzeit (Kern + Nutzer, in 100 ns) – `winUsage` rechnet
 * sie aus zwei Messungen. Ohne doppelte Anführungszeichen, damit der Text unverändert als ein Argument ankommt.
 */
export const WIN_PS_ARGS = [
  '-NoLogo',
  '-NoProfile',
  '-NonInteractive',
  '-Command',
  [
    "Get-CimInstance -Query 'SELECT ProcessId,ParentProcessId,WorkingSetSize,KernelModeTime,UserModeTime,Name FROM Win32_Process'",
    "| ForEach-Object { '{0} {1} {2} {3} {4}' -f $_.ProcessId, $_.ParentProcessId, $_.WorkingSetSize, ($_.KernelModeTime + $_.UserModeTime), $_.Name }",
  ].join(' '),
]

export interface WinSample {
  at: number
  /** Rechenzeit je Prozess in ms. */
  time: Map<number, number>
}

/** Ausgabe von `WIN_PS_ARGS`: Prozesse (noch ohne Auslastung) und ihre bisherige Rechenzeit. */
export function parseWinPs(text: string, at: number): { procs: Proc[]; sample: WinSample } {
  const procs: Proc[] = []
  const time = new Map<number, number>()
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s+(.+?)\s*$/.exec(line)
    if (!m) continue
    const pid = Number(m[1])
    procs.push({ pid, ppid: Number(m[2]), rss: Number(m[3]), cpu: 0, name: m[5].replace(/\.exe$/i, '') })
    time.set(pid, Number(m[4]) / 10_000)
  }
  return { procs, sample: { at, time } }
}

/**
 * Auslastung in Prozent eines Kerns (wie `ps`) aus der Rechenzeit seit der Messung davor. Ohne frühere Messung, für
 * neue Prozesse und wenn eine Nummer neu vergeben wurde (Rechenzeit kleiner als zuvor) 0.
 */
export function winUsage(procs: Proc[], now: WinSample, before: WinSample | null): Proc[] {
  const span = before ? now.at - before.at : 0
  if (!before || span <= 0) return procs
  return procs.map((p) => {
    const was = before.time.get(p.pid)
    const used = was === undefined ? 0 : (now.time.get(p.pid) ?? 0) - was
    return used > 0 ? { ...p, cpu: Math.round((used / span) * 1000) / 10 } : p
  })
}

/** Windows startet je Messung ein PowerShell (bis zu 1 s Rechenzeit): dort nie öfter als so. */
export const WIN_MIN_SECONDS = 15

/** Abstand der Messungen aus der Einstellung. */
export const interval = (seconds: number, platform: string): number =>
  platform === 'win32' ? Math.max(seconds, WIN_MIN_SECONDS) : seconds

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
