// JSON-RPC-Client für einen Language Server, der in Main läuft (Nachrichten über IPC durchgereicht).
import type { LspLang } from '@shared/types'

interface Pending {
  resolve(v: unknown): void
  reject(e: Error): void
}

type Handler = (params: unknown) => unknown

/** Kennung dieses Fensters: lädt es neu, startet Main den Server neu (kein zweites `initialize`). */
export const CLIENT_ID = Math.random().toString(36).slice(2)

const clients = new Map<string, LspClient>()
let listening = false

function listen(): void {
  if (listening) return
  listening = true
  window.stellwerk.onLspMessage((groupId, lang, msg) => clients.get(`${groupId}:${lang}`)?.receive(msg))
}

export class LspClient {
  private nextId = 1
  private pending = new Map<number, Pending>()
  private requestHandlers = new Map<string, Handler>()
  private notificationHandlers = new Map<string, Handler>()

  constructor(
    readonly groupId: string,
    readonly lang: LspLang,
  ) {
    listen()
    clients.set(`${groupId}:${lang}`, this)
  }

  dispose(): void {
    if (clients.get(`${this.groupId}:${this.lang}`) === this) clients.delete(`${this.groupId}:${this.lang}`)
    for (const p of this.pending.values()) p.reject(new Error('disposed'))
    this.pending.clear()
  }

  request<T = unknown>(
    method: string,
    params: unknown,
    cancel?: { onCancellationRequested(cb: () => void): unknown },
  ): Promise<T> {
    const id = this.nextId++
    const p = new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject })
    })
    cancel?.onCancellationRequested(() => {
      if (!this.pending.has(id)) return
      this.notify('$/cancelRequest', { id })
      this.pending.get(id)?.resolve(null)
      this.pending.delete(id)
    })
    this.post({ jsonrpc: '2.0', id, method, params })
    return p
  }

  notify(method: string, params: unknown): void {
    this.post({ jsonrpc: '2.0', method, params })
  }

  onRequest(method: string, h: Handler): void {
    this.requestHandlers.set(method, h)
  }

  onNotification(method: string, h: Handler): void {
    this.notificationHandlers.set(method, h)
  }

  private post(msg: unknown): void {
    window.stellwerk.lspSend(this.groupId, this.lang, msg)
  }

  receive(raw: unknown): void {
    const msg = raw as {
      id?: number | string
      method?: string
      params?: unknown
      result?: unknown
      error?: { message: string }
    }
    if (msg.method && msg.id !== undefined) {
      // Anfrage des Servers an uns.
      const h = this.requestHandlers.get(msg.method)
      if (!h) {
        this.post({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: `unhandled ${msg.method}` } })
        return
      }
      Promise.resolve()
        .then(() => h(msg.params))
        .then(
          (result) => this.post({ jsonrpc: '2.0', id: msg.id, result: result ?? null }),
          (e: unknown) =>
            this.post({ jsonrpc: '2.0', id: msg.id, error: { code: -32603, message: String(e) } }),
        )
      return
    }
    if (msg.method) {
      this.notificationHandlers.get(msg.method)?.(msg.params)
      return
    }
    if (typeof msg.id !== 'number') return
    const p = this.pending.get(msg.id)
    if (!p) return
    this.pending.delete(msg.id)
    if (msg.error) p.reject(new Error(msg.error.message))
    else p.resolve(msg.result)
  }
}
