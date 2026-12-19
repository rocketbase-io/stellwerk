import { readFile, stat } from 'node:fs/promises'
import { basename } from 'node:path'
import type { ResponseData } from '../shared/assert'
import { parseJson } from '../shared/json'
import { PrepareError, type Field, type Prepared } from '../shared/request'

/** Eine einzelne Anfrage ohne Weiterleitung; `location` = der Server verweist woandershin. */
export interface Hop {
  method: string
  url: string
  headers: [string, string][]
  body: Buffer | null
}
export interface HopResult {
  status: number
  statusText: string
  headers: [string, string][]
  location: string | null
  data: Buffer
  size: number
  truncated: boolean
}
export type Transport = (hop: Hop, signal: AbortSignal) => Promise<HopResult>

const MAX_BYTES = 10 * 1024 * 1024
const MAX_UPLOAD = 100 * 1024 * 1024
const MAX_REDIRECTS = 10

const viaFetch: Transport = async (hop, signal) => {
  const res = await fetch(hop.url, {
    method: hop.method,
    headers: hop.headers,
    body: hop.body && new Uint8Array(hop.body),
    redirect: 'manual',
    signal,
  })
  const parts: Uint8Array[] = []
  let size = 0
  const reader = res.body?.getReader()
  for (;;) {
    const part = await reader?.read()
    if (!part || part.done) break
    size += part.value.length
    if (size > MAX_BYTES) {
      await reader!.cancel()
      break
    }
    parts.push(part.value)
  }
  const to = res.headers.get('location')
  return {
    status: res.status,
    statusText: res.statusText,
    headers: [...res.headers],
    location: isRedirect(res.status) && to ? new URL(to, hop.url).href : null,
    data: Buffer.concat(parts),
    size,
    truncated: size > MAX_BYTES,
  }
}

const isRedirect = (status: number): boolean => [301, 302, 303, 307, 308].includes(status)

type Net = typeof import('electron').net

/** Chromiums Netzwerkteil: kennt Proxy, Zertifikate und DNS des Systems. Ohne Cookies und Zwischenspeicher. */
const viaChromium =
  (net: Net): Transport =>
  (hop, signal) =>
    new Promise((resolve, reject) => {
      const req = net.request({
        method: hop.method,
        url: hop.url,
        redirect: 'manual',
        credentials: 'omit',
        cache: 'no-store',
      })
      const abort = (): void => {
        reject(signal.reason as Error)
        req.abort()
      }
      if (signal.aborted) return abort()
      signal.addEventListener('abort', abort, { once: true })
      const list = (raw: Record<string, string | string[]>): [string, string][] =>
        Object.entries(raw).flatMap(([k, v]) =>
          (Array.isArray(v) ? v : [v]).map((x): [string, string] => [k.toLowerCase(), x]),
        )
      const done = (r: HopResult): void => {
        signal.removeEventListener('abort', abort)
        resolve(r)
      }
      req.on('error', (e) => {
        signal.removeEventListener('abort', abort)
        reject(e)
      })
      req.on('redirect', (status, _method, location, headers) => {
        done({
          status,
          statusText: '',
          headers: list(headers),
          location,
          data: Buffer.alloc(0),
          size: 0,
          truncated: false,
        })
        req.abort()
      })
      req.on('response', (res) => {
        const parts: Buffer[] = []
        let size = 0
        const finish = (truncated: boolean): void =>
          done({
            status: res.statusCode,
            statusText: res.statusMessage,
            headers: list(res.headers),
            location: null,
            data: Buffer.concat(parts),
            size,
            truncated,
          })
        res.on('data', (part: Buffer) => {
          if (size > MAX_BYTES) return
          size += part.length
          if (size > MAX_BYTES) {
            finish(true)
            req.abort()
          } else parts.push(part)
        })
        res.on('end', () => finish(false))
        res.on('error', reject)
      })
      try {
        for (const [k, v] of hop.headers) req.setHeader(k, v)
        if (hop.body) req.write(hop.body)
        req.end()
      } catch (e) {
        reject(e as Error)
        req.abort()
      }
    })

export async function chooseTransport(): Promise<Transport> {
  try {
    const { net } = await import('electron')
    // Außerhalb von Electron liefert das Paket nur einen Pfad.
    if (net as Net | undefined) return viaChromium(net)
  } catch {
    // nicht in Electron (Tests)
  }
  return viaFetch
}

export interface Received {
  status: number
  statusText: string
  url: string
  /** Stationen vor `url`, falls der Server weitergeleitet hat. */
  redirects: string[]
  ms: number
  size: number
  headers: [string, string][]
  text: string | null
  truncated: boolean
}

/** Formular mit Dateien → fertiger Body samt Art des Inhalts. */
async function multipart(
  fields: Field[],
  fileOf: (path: string) => Promise<string>,
): Promise<{ body: Buffer; type: string }> {
  const form = new FormData()
  let total = 0
  for (const f of fields) {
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
  const encoded = new Response(form)
  return { body: Buffer.from(await encoded.arrayBuffer()), type: encoded.headers.get('content-type')! }
}

/** Was auch ein fremder Host sehen darf, wenn der Server dorthin weiterleitet: nichts, was ein Zugang sein könnte. */
const HARMLESS = new Set(['accept', 'accept-language', 'content-type', 'user-agent'])

/** `fileOf` macht aus dem Pfad einer Datei in der Sammlung den auf der Platte; wirft, wenn er hinausführt. */
export async function send(
  transport: Transport,
  p: Prepared,
  signal: AbortSignal,
  fileOf: (path: string) => Promise<string>,
): Promise<Received> {
  const hop: Hop = { method: p.method, url: p.url, headers: [...p.headers], body: null }
  if (typeof p.body === 'string') hop.body = Buffer.from(p.body)
  else if (p.body) {
    const { body, type } = await multipart(p.body, fileOf)
    hop.body = body
    hop.headers.push(['Content-Type', type])
  }
  const redirects: string[] = []
  const start = performance.now()
  let r = await transport(hop, signal)
  while (r.location && redirects.length < MAX_REDIRECTS && /^https?:/.test(r.location)) {
    redirects.push(hop.url)
    const from = new URL(hop.url)
    hop.url = r.location
    // Wie Browser: nach 303 (und 301/302 auf POST) folgt ein GET ohne Body.
    if ((r.status === 303 && hop.method !== 'HEAD') || (r.status < 303 && hop.method === 'POST')) {
      hop.method = 'GET'
      hop.body = null
      hop.headers = hop.headers.filter(([k]) => k.toLowerCase() !== 'content-type')
    }
    if (new URL(hop.url).origin !== from.origin) {
      hop.headers = hop.headers.filter(([k]) => HARMLESS.has(k.toLowerCase()))
    }
    r = await transport(hop, signal)
  }
  const type = r.headers.find(([k]) => k.toLowerCase() === 'content-type')?.[1] ?? ''
  return {
    status: r.status,
    statusText: r.statusText,
    url: hop.url,
    redirects,
    ms: performance.now() - start,
    size: r.size,
    headers: r.headers,
    text: decode(r.data, type),
    truncated: r.truncated,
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
    if (r.text) body = parseJson(r.text)
  } catch {
    // kein JSON
  }
  const headers = Object.fromEntries(r.headers.map(([k, v]) => [k.toLowerCase(), v]))
  return { status: r.status, headers, body, responseTime: Math.round(r.ms) }
}
