import { WebSocket, WebSocketServer, type RawData } from 'ws'
import { isLocalAddress } from '@shared/remote'
import type { Socket } from './link'

// Transportweg im WLAN: WebSocket direkt von Gerät zu Gerät. Hier ist nichts verschlüsselt – das macht die Schicht
// darüber (`link.ts`), damit derselbe Verkehr später auch über einen Vermittlungsserver laufen kann.

/** Größter einzelner Rahmen: eine Noise-Nachricht (64 KB) bzw. ein kurzes Hallo. */
const MAX_FRAME = 70_000
const PING_MS = 15_000
const DIAL_TIMEOUT_MS = 6000
/** Gleichzeitige Verbindungen, die noch kein Gerät sind – mehr nimmt der Dienst nicht an. */
const MAX_SOCKETS = 32

export interface Transport {
  /** Lauscht auf einem freien Port; liefert ihn. */
  listen(onSocket: (s: Socket) => void): Promise<number>
  dial(host: string, port: number): Promise<Socket>
  stop(): Promise<void>
}

function wrap(ws: WebSocket, address: string): Socket {
  const closers: (() => void)[] = []
  let alive = true
  let closed = false
  const done = (): void => {
    if (closed) return
    closed = true
    clearInterval(ping)
    for (const c of closers) c()
  }
  // Tote Verbindungen (Gerät zugeklappt, WLAN weg) meldet TCP erst spät: selbst nachfragen.
  const ping = setInterval(() => {
    if (!alive) return ws.terminate()
    alive = false
    try {
      ws.ping()
    } catch {
      ws.terminate()
    }
  }, PING_MS)
  ws.on('pong', () => (alive = true))
  ws.on('close', done)
  ws.on('error', () => {
    ws.terminate()
    done()
  })
  return {
    address,
    send: (data) => {
      if (ws.readyState === WebSocket.OPEN) ws.send(data, { binary: typeof data !== 'string' })
    },
    close: () => {
      if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) ws.close()
      // Schließt die Gegenseite nicht mit, bliebe die Verbindung sonst offen.
      setTimeout(() => ws.terminate(), 1000).unref()
    },
    onMessage: (cb) =>
      ws.on('message', (data: RawData, isBinary: boolean) => {
        const buf = Array.isArray(data) ? Buffer.concat(data) : Buffer.from(data as ArrayBuffer)
        cb(isBinary ? buf : buf.toString('utf8'))
      }),
    onClose: (cb) => {
      if (closed) cb()
      else closers.push(cb)
    },
    buffered: () => ws.bufferedAmount,
  }
}

const hostFor = (host: string): string => (host.includes(':') ? `[${host}]` : host)

export function createTransport(): Transport {
  let server: WebSocketServer | null = null
  const open = new Set<WebSocket>()
  return {
    listen: (onSocket) =>
      new Promise((resolve, reject) => {
        const s = new WebSocketServer({
          port: 0,
          maxPayload: MAX_FRAME,
          perMessageDeflate: false,
          // Nur Gegenstellen aus dem lokalen Netz; Browser (mit Origin) haben hier nichts zu suchen.
          verifyClient: (info: { origin?: string; req: { socket: { remoteAddress?: string } } }) =>
            !info.origin && isLocalAddress(info.req.socket.remoteAddress ?? '') && open.size < MAX_SOCKETS,
        })
        s.once('error', reject)
        s.once('listening', () => {
          server = s
          const a = s.address()
          resolve(typeof a === 'object' && a ? a.port : 0)
        })
        s.on('connection', (ws, req) => {
          open.add(ws)
          ws.on('close', () => open.delete(ws))
          onSocket(wrap(ws, req.socket.remoteAddress ?? ''))
        })
      }),
    dial: (host, port) =>
      new Promise((resolve, reject) => {
        if (!isLocalAddress(host)) return reject(new Error('not a local address'))
        const ws = new WebSocket(`ws://${hostFor(host)}:${port}`, {
          maxPayload: MAX_FRAME,
          perMessageDeflate: false,
          handshakeTimeout: DIAL_TIMEOUT_MS,
        })
        ws.once('error', reject)
        ws.once('open', () => {
          ws.off('error', reject)
          open.add(ws)
          ws.on('close', () => open.delete(ws))
          resolve(wrap(ws, host))
        })
      }),
    stop: () =>
      new Promise((resolve) => {
        for (const ws of open) ws.terminate()
        open.clear()
        if (!server) return resolve()
        const s = server
        server = null
        s.close(() => resolve())
      }),
  }
}
