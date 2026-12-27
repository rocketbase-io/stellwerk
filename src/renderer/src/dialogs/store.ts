// Offene Dialoge der App – Rückfragen aus dem Renderer und aus Main an einer Stelle, gezeigt von `DialogHost.tsx`.
import { useSyncExternalStore } from 'react'
import type { AskOptions, FolderOptions, HostPickOptions } from '@shared/dialogs'
import type { HostRef } from '@shared/host'
import { showMenu } from '../menu/store'

export type DialogItem = { key: number } & (
  | { type: 'ask'; options: AskOptions; resolve(id: string): void }
  /** `id` = Auswahl in Main; nur damit lassen sich Ordner auflisten. */
  | { type: 'folder'; id: number; options: FolderOptions; resolve(path: string | null): void }
  /** `id` = Auswahl in Main; nur damit lassen sich Container eines Servers abfragen. */
  | { type: 'host'; id: number; options: HostPickOptions; resolve(host: HostRef | null): void }
  | { type: 'image'; groupId: string; resolve(path: string | null): void }
  | { type: 'projectBar'; resolve(v: null): void }
  | { type: 'about'; version: string; resolve(v: null): void }
)
type Draft<T> = T extends unknown ? Omit<T, 'key'> : never

let items: DialogItem[] = []
let seq = 0
let mounted = false
const listeners = new Set<() => void>()

function set(next: DialogItem[]): void {
  items = next
  for (const l of listeners) l()
}

function push(d: Draft<DialogItem>): number {
  const key = ++seq
  // Erst schließen, dann antworten: die Antwort öffnet oft gleich den nächsten Dialog.
  const resolve = (v: never): void => {
    if (!items.some((x) => x.key === key)) return
    set(items.filter((x) => x.key !== key))
    d.resolve(v)
  }
  set([...items, { ...d, key, resolve } as DialogItem])
  return key
}

export const useDialogs = (): DialogItem[] =>
  useSyncExternalStore(
    (cb) => {
      listeners.add(cb)
      return () => listeners.delete(cb)
    },
    () => items,
  )

/** Ist ein Dialog offen? Dann nimmt das Fenster keine Menübefehle an (wie beim Systemdialog). */
export const dialogOpen = (): boolean => items.length > 0

/** Dialog abbrechen (⌘W). */
export function cancelDialog(): void {
  const top = items[items.length - 1]
  if (top?.type === 'ask') top.resolve(top.options.cancel)
  else top?.resolve(null)
}

/** Rückfrage; liefert die id des gewählten Knopfs. */
export const askDialog = (options: AskOptions): Promise<string> =>
  new Promise((resolve) => push({ type: 'ask', options, resolve }))

/** Bild des Projekts wählen: Pfad relativ zum Projektordner (absolut, falls außerhalb) oder null. */
export const pickImage = (groupId: string): Promise<string | null> =>
  new Promise((resolve) => push({ type: 'image', groupId, resolve }))

/** Symbole am Projekt auswählen, sortieren und anordnen (wirkt sofort). */
export const customizeProjectBar = (): Promise<null> =>
  new Promise((resolve) => push({ type: 'projectBar', resolve }))

export const showAbout = (version: string): Promise<null> =>
  new Promise((resolve) => push({ type: 'about', version, resolve }))

/** Der Host ist da und kann Anfragen aus Main zeigen. */
export function setHostMounted(on: boolean): void {
  mounted = on
}

const fromMain = new Map<number, number>()
window.stellwerk.onDialog((r) => {
  // Ohne Bestätigung nimmt Main nach kurzer Zeit den Systemdialog.
  if (!mounted) return
  window.stellwerk.dialogShown(r.id)
  const resolve = (v: string | HostRef | null): void => {
    fromMain.delete(r.id)
    window.stellwerk.dialogDone(r.id, v)
  }
  if (r.type === 'menu') return void showMenu(r.items).then(resolve)
  const key =
    r.type === 'ask'
      ? push({ type: 'ask', options: r.options, resolve })
      : r.type === 'host'
        ? push({ type: 'host', id: r.id, options: r.options, resolve })
        : push({ type: 'folder', id: r.id, options: r.options, resolve })
  fromMain.set(r.id, key)
})
window.stellwerk.onDialogClose((id) => {
  const key = fromMain.get(id)
  fromMain.delete(id)
  if (key !== undefined) set(items.filter((x) => x.key !== key))
})
