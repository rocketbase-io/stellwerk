// Verbindungen zu den Hosts entfernter Projekte (`shared/host.ts`), wie Main sie mit dem Zustand meldet.
import { useSyncExternalStore } from 'react'
import { hostKey, type HostRef, type HostState } from '@shared/host'

let states: HostState[] = []
const listeners = new Set<() => void>()

export function setHosts(next: HostState[] | undefined): void {
  const list = next ?? []
  if (JSON.stringify(list) === JSON.stringify(states)) return
  states = list
  for (const l of listeners) l()
}

/** Zustand der Verbindung zu einem Host; ohne Meldung gilt sie als im Aufbau. */
export function useHostState(host: HostRef | undefined): HostState | null {
  const all = useSyncExternalStore(
    (cb) => {
      listeners.add(cb)
      return () => listeners.delete(cb)
    },
    () => states,
  )
  if (!host) return null
  const key = hostKey(host)
  return all.find((s) => s.key === key) ?? { key, host, status: 'connecting', message: '' }
}
