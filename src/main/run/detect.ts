import { execFile } from 'node:child_process'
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

/** Ports, auf denen diese Prozesse lauschen. */
export function listeningPorts(pids: number[]): Promise<number[]> {
  if (!pids.length) return Promise.resolve([])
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
