// Anfrage/Antwort über die Brücke von stellwerk (`/__stellwerk.js`).
import type { Outgoing, Request } from '../shared/protocol'

export interface Bridge {
  ready: Promise<{ mode: 'dark' | 'light'; lang: string; groupId: string | null }>
  post(data: unknown): void
  onMessage(fn: (data: unknown) => void): void
  onContext(fn: (ctx: { mode: 'dark' | 'light' }) => void): void
}

/** Brücke der Plugin-Seite (nicht `window.stellwerk` des Renderers – anderer Typ, gleicher Name). */
export const bridge = (window as unknown as { stellwerk: Bridge }).stellwerk

let next = 1
const pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>()
const stateListeners: ((connId: string, state: 'connected' | 'disconnected') => void)[] = []

bridge.onMessage((raw) => {
  const m = raw as Outgoing
  if (m.type === 'reply') {
    const p = pending.get(m.id)
    pending.delete(m.id)
    if (!p) return
    if (m.ok) p.resolve(m.data)
    else p.reject(new Error(m.error))
  } else if (m.type === 'state') for (const fn of stateListeners) fn(m.connId, m.state)
})

export function call<T>(req: Request): Promise<T> {
  const id = next++
  return new Promise<T>((resolve, reject) => {
    pending.set(id, { resolve: resolve as (v: unknown) => void, reject })
    bridge.post({ id, req })
  })
}

export const onConnectionState = (fn: (connId: string, state: 'connected' | 'disconnected') => void): void =>
  void stateListeners.push(fn)
