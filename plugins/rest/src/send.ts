import { readFile, stat } from 'node:fs/promises'
import { basename } from 'node:path'
import { PrepareError, type Prepared } from '../shared/request'
import type { ResponseData } from '../shared/assert'

export type Fetch = (url: string, init: RequestInit) => Promise<Response>

/** Chromiums Netzwerkteil: kennt Proxy, Zertifikate und DNS des Systems. Ohne Electron (Tests) Nodes `fetch`. */
export async function chromiumFetch(): Promise<Fetch> {
  try {
    const { net } = await import('electron')
    if (net?.fetch) return (url, init) => net.fetch(url, init)
  } catch {
    // nicht in Electron
  }
  return (url, init) => fetch(url, init)
}

const MAX_BYTES = 10 * 1024 * 1024
const MAX_UPLOAD = 100 * 1024 * 1024

export interface Received {
  status: number
  statusText: string
  url: string
  ms: number
  size: number
  headers: [string, string][]
  text: string | null
  truncated: boolean
}

/** `fileOf` macht aus dem Pfad einer Datei in der Sammlung den auf der Platte; wirft, wenn er hinausführt. */
export async function send(
  fetch: Fetch,
  p: Prepared,
  signal: AbortSignal,
  fileOf: (path: string) => Promise<string>,
): Promise<Received> {
  let body: string | FormData | null = null
  if (typeof p.body === 'string') body = p.body
  else if (p.body) {
    const form = new FormData()
    let total = 0
    for (const f of p.body) {
      if (!f.file) {
        if (f.type) form.append(f.name, new Blob([f.value], { type: f.type }))
        else form.append(f.name, f.value)
        continue
      }
      const path = await fileOf(f.value)
      const st = await stat(path).catch(() => null)
      if (!st?.isFile()) throw new PrepareError('file', f.value)
      if ((total += st.size) > MAX_UPLOAD) throw new PrepareError('fileSize', f.value)
      form.append(f.name, new Blob([await readFile(path)], { type: f.type ?? '' }), basename(path))
    }
    body = form
  }
  const start = performance.now()
  // Ohne Cookies: jede Anfrage enthält genau, was in ihr steht.
  const res = await fetch(p.url, { method: p.method, headers: p.headers, body, signal, credentials: 'omit' })
  const parts: Uint8Array[] = []
  let size = 0
  let truncated = false
  if (res.body) {
    const reader = res.body.getReader()
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.length
      if (size > MAX_BYTES) {
        truncated = true
        await reader.cancel()
        break
      }
      parts.push(value)
    }
  }
  const ms = performance.now() - start
  const data = Buffer.concat(parts)
  return {
    status: res.status,
    statusText: res.statusText,
    url: res.url || p.url,
    ms,
    size,
    headers: [...res.headers],
    text: decode(data, res.headers.get('content-type') ?? ''),
    truncated,
  }
}

/** Text in der angegebenen Kodierung; null bei Binärdaten. */
function decode(data: Buffer, type: string): string | null {
  if (data.subarray(0, 8000).includes(0) || /^(image\/(?!svg)|audio|video|font)/.test(type)) return null
  const charset = /charset="?([\w-]+)/i.exec(type)?.[1]
  try {
    return new TextDecoder(charset).decode(data)
  } catch {
    return data.toString('utf8')
  }
}

export function toData(r: Received): ResponseData {
  let body: unknown = r.text
  try {
    if (r.text) body = JSON.parse(r.text) as unknown
  } catch {
    // kein JSON
  }
  const headers = Object.fromEntries(r.headers.map(([k, v]) => [k.toLowerCase(), v]))
  return { status: r.status, headers, body, responseTime: Math.round(r.ms) }
}
