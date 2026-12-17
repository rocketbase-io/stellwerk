// Das offene Kontextmenü – höchstens eins, aus dem Renderer (`showMenu`) oder von Main (Projekt, Tab, Untergruppe).
import { useSyncExternalStore } from 'react'
import { tidyMenu, type MenuItem } from '@shared/menu'

export interface OpenMenu {
  key: number
  items: MenuItem[]
  x: number
  y: number
  openedAt: number
  resolve(id: string | null): void
}

let current: OpenMenu | null = null
let seq = 0
let mounted = false
const listeners = new Set<() => void>()

function set(next: OpenMenu | null): void {
  current = next
  for (const l of listeners) l()
}

/** Wo zuletzt geklickt wurde: dort öffnet das Menü, ohne dass jeder Aufrufer die Stelle mitgeben muss. */
const last = { x: 0, y: 0 }
for (const type of ['mousedown', 'contextmenu'] as const)
  window.addEventListener(
    type,
    (e) => {
      last.x = e.clientX
      last.y = e.clientY
    },
    true,
  )

/** Menü an der Maus zeigen; liefert die id des gewählten Eintrags, null = abgebrochen. */
export function showMenu(
  items: readonly MenuItem[],
  at: { x: number; y: number } = last,
): Promise<string | null> {
  current?.resolve(null)
  const list = tidyMenu(items)
  if (!list.length) return Promise.resolve(null)
  return new Promise((done) => {
    const key = ++seq
    set({
      key,
      items: list,
      x: at.x,
      y: at.y,
      openedAt: Date.now(),
      resolve: (id) => {
        if (current?.key !== key) return
        set(null)
        // Erst nach dem Schließen: dabei bekommt das Feld von vorher den Fokus zurück, auf das die Aktion oft wirkt.
        window.setTimeout(() => done(id), 0)
      },
    })
  })
}

export const closeMenu = (): void => current?.resolve(null)
export const menuMounted = (): boolean => mounted
export const setMenuMounted = (on: boolean): void => {
  mounted = on
}

export const useMenu = (): OpenMenu | null =>
  useSyncExternalStore(
    (cb) => {
      listeners.add(cb)
      return () => listeners.delete(cb)
    },
    () => current,
  )
