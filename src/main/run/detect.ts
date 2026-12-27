import { execFile } from 'node:child_process'
import { readdir, readFile, readlink } from 'node:fs/promises'
import { stripVTControlCharacters } from 'node:util'

// Woran man erkennt, wo die Oberfläche eines gestarteten Programms läuft.

/** Adressen und Ports aus der Ausgabe (Vite, Next, Spring …), in der Reihenfolge ihres Auftretens. */
export function urlsIn(output: string): string[] {
  const text = stripVTControlCharacters(output)
  const out: string[] = []
  const add = (u: string): void => {
    if (!out.includes(u)) out.push(u)
  }
  const re =
    /\bhttps?:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1?\]|[\w-]+\.localhost)(?::\d{2,5})?(?:\/[^\s"'<>)\]]*)?|\bstarted on ports?(?:\(s\))?:? (\d{2,5})/gi
  for (const m of text.matchAll(re)) {
    if (m[1]) add(`http://localhost:${m[1]}/`)
    else
      try {
        add(new URL(m[0].replace(/0\.0\.0\.0|\[::1?\]/, 'localhost').replace(/[.,;:]+$/, '')).href)
      } catch {
        // keine gültige Adresse
      }
  }
  return out
}

export function portOf(url: string): number {
  const u = new URL(url)
  return Number(u.port) || (u.protocol === 'https:' ? 443 : 80)
}

/** Ports aus `lsof -Fn` (`n*:5173`, `n127.0.0.1:8080`, `n[::1]:3000`), aufsteigend. */
export function parsePorts(out: string): number[] {
  const ports = new Set<number>()
  for (const line of out.split('\n')) {
    const m = /^n.*:(\d+)$/.exec(line)
    if (m) ports.add(Number(m[1]))
  }
  return [...ports].sort((a, b) => a - b)
}

/**
 * Lauschende Sockets aus `/proc/net/tcp` bzw. `tcp6`: Inode → Port. Spalten: sl, local_address (`hexIP:hexPort`),
 * rem_address, st (`0A` = LISTEN), …, inode an zehnter Stelle.
 */
export function parseProcNetTcp(text: string): Map<number, number> {
  const result = new Map<number, number>()
  for (const line of text.split('\n').slice(1)) {
    const f = line.trim().split(/\s+/)
    if (f.length < 10 || f[3] !== '0A') continue
    const port = parseInt(f[1].split(':')[1] ?? '', 16)
    const inode = Number(f[9])
    if (port > 0 && inode > 0) result.set(inode, port)
  }
  return result
}

/** Socket-Inodes eines Prozesses aus seinen Dateideskriptoren (`socket:[12345]`). */
async function socketInodes(pid: number): Promise<number[]> {
  const dir = `/proc/${pid}/fd`
  let fds: string[]
  try {
    fds = await readdir(dir)
  } catch {
    return []
  }
  const links = await Promise.all(fds.map((fd) => readlink(`${dir}/${fd}`).catch(() => '')))
  return links.flatMap((l) => {
    const m = /^socket:\[(\d+)\]$/.exec(l)
    return m ? [Number(m[1])] : []
  })
}

/** Linux ohne lsof: Sockets der Prozesse mit den lauschenden aus /proc/net abgleichen. */
async function procListeningPorts(pids: number[]): Promise<number[]> {
  const tables = await Promise.all(
    ['/proc/net/tcp', '/proc/net/tcp6'].map((f) => readFile(f, 'utf8').catch(() => '')),
  )
  const listening = new Map([...parseProcNetTcp(tables[0]), ...parseProcNetTcp(tables[1])])
  const ports = new Set<number>()
  for (const inodes of await Promise.all(pids.map(socketInodes)))
    for (const inode of inodes) {
      const port = listening.get(inode)
      if (port) ports.add(port)
    }
  return [...ports].sort((a, b) => a - b)
}

/**
 * Ports aus `netstat -ano` (Windows), aufsteigend: `TCP  0.0.0.0:5173  0.0.0.0:0  LISTENING  4711`. Das Wort für den
 * Zustand ist übersetzt; ein lauschender Socket ist daran zu erkennen, dass die Gegenseite Port 0 hat.
 */
export function parseNetstat(out: string, pids: number[]): number[] {
  const ports = new Set<number>()
  for (const line of out.split('\n')) {
    const m = /^\s*TCP\s+\S+:(\d+)\s+\S+:0\s+\S+\s+(\d+)\s*$/.exec(line)
    if (m && pids.includes(Number(m[2]))) ports.add(Number(m[1]))
  }
  return [...ports].sort((a, b) => a - b)
}

/** Ports, auf denen diese Prozesse lauschen. */
export function listeningPorts(pids: number[]): Promise<number[]> {
  if (!pids.length) return Promise.resolve([])
  if (process.platform === 'linux') return procListeningPorts(pids)
  if (process.platform === 'win32')
    return new Promise((resolve) => {
      execFile('netstat', ['-ano'], { timeout: 4000, windowsHide: true }, (_e, stdout) =>
        resolve(parseNetstat(stdout ?? '', pids)),
      )
    })
  return new Promise((resolve) => {
    // lsof endet mit Code 1, wenn ein Prozess schon weg ist – die Ausgabe gilt trotzdem.
    execFile(
      'lsof',
      ['-nP', '-a', '-p', pids.join(','), '-iTCP', '-sTCP:LISTEN', '-Fn'],
      { timeout: 4000 },
      (_e, stdout) => resolve(parsePorts(stdout ?? '')),
    )
  })
}

export type Probe = 'page' | 'redirect' | 'other' | null

/** Was unter der Adresse antwortet: eine Seite, eine Weiterleitung (Login), etwas anderes (API) oder nichts. */
export async function probe(url: string): Promise<Probe> {
  try {
    const r = await fetch(url, {
      headers: { accept: 'text/html' },
      redirect: 'manual',
      signal: AbortSignal.timeout(2000),
    })
    void r.body?.cancel().catch(() => undefined)
    if (r.status >= 300 && r.status < 400) return 'redirect'
    return r.ok && /text\/html/.test(r.headers.get('content-type') ?? '') ? 'page' : 'other'
  } catch {
    return null
  }
}
