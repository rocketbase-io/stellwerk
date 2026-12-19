// Ansicht der Änderungslisten (Auge-Menü), gemeinsam für offene Änderungen und die Dateien eines Commits.
import { useSyncExternalStore } from 'react'
import { t } from '@shared/i18n'
import { showMenu } from '../menu/store'
import type { ChangesView } from './changesModel'

const KEY = 'stellwerk.git.view'
/** Frühere Wahl „Baum“/„Liste“. */
const OLD_KEY = 'stellwerk.git.changesView'

function load(): ChangesView {
  let raw: Partial<Record<keyof ChangesView, unknown>> = {}
  try {
    raw = (JSON.parse(localStorage.getItem(KEY) ?? 'null') as typeof raw | null) ?? {
      dir: localStorage.getItem(OLD_KEY) !== 'flat',
    }
  } catch {
    // Unlesbar: Standard.
  }
  return {
    areas: raw.areas === 'staging' ? 'staging' : 'check',
    module: raw.module === true,
    dir: raw.dir !== false,
    ignored: raw.ignored === true,
  }
}

let current = load()
const listeners = new Set<() => void>()

function set(patch: Partial<ChangesView>): void {
  current = { ...current, ...patch }
  localStorage.setItem(KEY, JSON.stringify(current))
  for (const fn of listeners) fn()
}

/** Nach einer Änderung von außen (Sync) neu aus dem localStorage lesen. */
export function reloadChangesView(): void {
  current = load()
  for (const fn of listeners) fn()
}

export const useChangesView = (): ChangesView =>
  useSyncExternalStore(
    (cb) => {
      listeners.add(cb)
      return () => listeners.delete(cb)
    },
    () => current,
  )

/** Auge-Menü: gruppieren, Ignoriertes, Häkchen oder Staging. */
export async function openViewMenu(): Promise<void> {
  const v = current
  const id = await showMenu([
    { id: 'dir', label: t('git:changes.view.dir'), checked: v.dir },
    { id: 'module', label: t('git:changes.view.module'), checked: v.module },
    { separator: true },
    { id: 'ignored', label: t('git:changes.view.ignored'), checked: v.ignored },
    { separator: true },
    { id: 'check', label: t('git:changes.view.check'), checked: v.areas === 'check' },
    { id: 'staging', label: t('git:changes.view.staging'), checked: v.areas === 'staging' },
  ])
  if (id === 'dir' || id === 'module' || id === 'ignored') set({ [id]: !v[id] })
  else if (id === 'check' || id === 'staging') set({ areas: id })
}
