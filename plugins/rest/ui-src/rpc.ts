// Anfrage/Antwort über die Brücke von stellwerk (`/__stellwerk.js`).
import type { Outgoing, Request, RunStep } from '../shared/protocol'

interface Bridge {
  ready: Promise<{ mode: 'dark' | 'light'; lang: string; groupId: string | null }>
  post(data: unknown): void
  onMessage(fn: (data: unknown) => void): void
}
export const bridge = (window as unknown as { stellwerk: Bridge }).stellwerk

let next = 1
const pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>()
let onStep: (s: RunStep) => void = () => undefined
export const setStepListener = (fn: (s: RunStep) => void): void => void (onStep = fn)

bridge.onMessage((raw) => {
  const m = raw as Outgoing
  if (m.type === 'step') return onStep(m.step)
  const p = pending.get(m.id)
  pending.delete(m.id)
  if (m.ok) p?.resolve(m.data)
  else p?.reject(new Error(m.error))
})

export function call<T>(req: Request): Promise<T> {
  const id = next++
  return new Promise<T>((resolve, reject) => {
    pending.set(id, { resolve: resolve as (v: unknown) => void, reject })
    bridge.post({ id, req })
  })
}
