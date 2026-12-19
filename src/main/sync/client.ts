import type { SyncKeys } from './crypto'

// Anfragen an den Briefkasten. Nodes `fetch`: ohne Cookies und ohne den Zwischenspeicher des Browsers.

export class SyncError extends Error {
  constructor(readonly code: 'offline' | 'busy' | 'full' | 'tooLarge' | 'server' | 'gone') {
    super(code)
  }
}

export interface BoxRead {
  version: string
  data: Buffer
}

export interface SyncClient {
  /** null = gibt es nicht, `unchanged` = noch auf `version`. */
  read(version: string | null): Promise<BoxRead | 'unchanged' | null>
  /** Neue Version oder `conflict` (ein anderes Gerät war schneller). */
  write(data: Buffer, version: string | null): Promise<string | 'conflict'>
  destroy(): Promise<void>
  blobs(): Promise<string[]>
  readBlob(id: string): Promise<Buffer>
  writeBlob(id: string, data: Buffer): Promise<void>
  deleteBlob(id: string): Promise<void>
}

export function createClient(server: string, keys: SyncKeys, signal?: AbortSignal): SyncClient {
  const root = `${server}/v1/box/${keys.box}`
  const call = async (
    path: string,
    method = 'GET',
    headers: Record<string, string> = {},
    body?: Buffer,
    timeoutMs = 20_000,
  ): Promise<Response> => {
    const limits = [AbortSignal.timeout(timeoutMs), ...(signal ? [signal] : [])]
    let res: Response
    try {
      res = await fetch(root + path, {
        method,
        headers: { Authorization: `Bearer ${keys.token}`, ...headers },
        body: body && new Uint8Array(body),
        // Nie das Zugriffswort an eine andere Adresse weitergeben.
        redirect: 'error',
        signal: AbortSignal.any(limits),
      })
    } catch {
      throw new SyncError('offline')
    }
    if (res.status === 429) throw new SyncError('busy')
    if (res.status === 507) throw new SyncError('full')
    if (res.status === 413) throw new SyncError('tooLarge')
    if (res.status >= 500) throw new SyncError('offline')
    return res
  }
  const bytes = async (res: Response): Promise<Buffer> => {
    try {
      return Buffer.from(await res.arrayBuffer())
    } catch {
      throw new SyncError('offline')
    }
  }
  /** Antworten des Dienstes tragen immer eine Version – eine Anmeldeseite im Hotel-WLAN nicht. */
  const etag = (res: Response): string => {
    const v = /^(?:W\/)?("\d+")$/.exec(res.headers.get('etag') ?? '')?.[1]
    if (!v) throw new SyncError('server')
    return v
  }
  return {
    async read(version) {
      const res = await call('', 'GET', version ? { 'If-None-Match': version } : {})
      if (res.status === 304) return 'unchanged'
      if (res.status === 404 && res.headers.get('x-stellwerk-sync')) return null
      if (res.status !== 200) throw new SyncError('server')
      return { version: etag(res), data: await bytes(res) }
    },
    async write(data, version) {
      const res = await call('', 'PUT', version ? { 'If-Match': version } : { 'If-None-Match': '*' }, data)
      if (res.status === 412) return 'conflict'
      if (res.status !== 200 && res.status !== 201) throw new SyncError('server')
      return etag(res)
    },
    async destroy() {
      const res = await call('', 'DELETE')
      if (res.status !== 204 && res.status !== 404) throw new SyncError('server')
    },
    async blobs() {
      const res = await call('/blobs')
      if (res.status !== 200) throw new SyncError('server')
      const list: unknown = JSON.parse((await bytes(res)).toString('utf8'))
      return Array.isArray(list) ? list.filter((x): x is string => typeof x === 'string') : []
    },
    async readBlob(id) {
      const res = await call(`/blob/${id}`, 'GET', {}, undefined, 120_000)
      if (res.status === 404) throw new SyncError('gone')
      if (res.status !== 200) throw new SyncError('server')
      return bytes(res)
    },
    async writeBlob(id, data) {
      const res = await call(`/blob/${id}`, 'PUT', {}, data, 120_000)
      if (res.status !== 201 && res.status !== 200) throw new SyncError('server')
    },
    async deleteBlob(id) {
      await call(`/blob/${id}`, 'DELETE')
    },
  }
}
