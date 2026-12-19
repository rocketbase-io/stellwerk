// Einstellungen des Editors (nur Renderer, localStorage). `.editorconfig` eines Projekts geht für Einrückung vor.
import { useSyncExternalStore } from 'react'

export type AutoSave = 'off' | 'delay' | 'focus'

export interface EditorSettings {
  /** null = wie das Terminal. */
  fontSize: number | null
  tabSize: number
  insertSpaces: boolean
  wordWrap: boolean
  minimap: boolean
  whitespace: boolean
  /** Beim Speichern mit dem Formatierer des Projekts formatieren (Spotless, Biome, Prettier – falls vorhanden). */
  formatOnSave: boolean
  autoSave: AutoSave
  /** Git-Änderungen am Rand. */
  gitGutter: boolean
  /** Ordnerketten ohne Dateien zu einer Zeile zusammenfassen (`io.foo.bar`). */
  compactFolders: boolean
  /** Einfacher Klick im Baum öffnet als Vorschau-Tab (der nächste Klick ersetzt ihn); aus = immer dauerhaft. */
  previewTabs: boolean
  /** Inlay Hints der Sprachserver (Parameternamen bei Literalen, wie in IntelliJ). */
  inlayHints: boolean
  /** Code Lenses: Verwendungen über Deklarationen, „▶ Ausführen“ über Tests. */
  codeLens: boolean
  /** TypeScript des ganzen Projekts prüfen, wenn Claude fertig ist oder „Probleme“ offen steht. */
  projectCheck: boolean
}

export const DEFAULT_SETTINGS: EditorSettings = {
  fontSize: null,
  tabSize: 2,
  insertSpaces: true,
  wordWrap: false,
  minimap: true,
  whitespace: false,
  formatOnSave: false,
  autoSave: 'off',
  gitGutter: true,
  compactFolders: true,
  previewTabs: true,
  inlayHints: true,
  codeLens: true,
  projectCheck: true,
}

const KEY = 'stellwerk.editor.settings'
const listeners = new Set<() => void>()

function load(): EditorSettings {
  try {
    return { ...DEFAULT_SETTINGS, ...JSON.parse(localStorage.getItem(KEY) ?? '{}') }
  } catch {
    return { ...DEFAULT_SETTINGS }
  }
}

let current = load()

export const getSettings = (): EditorSettings => current

export function updateSettings(patch: Partial<EditorSettings>): void {
  current = { ...current, ...patch }
  localStorage.setItem(KEY, JSON.stringify(current))
  for (const l of listeners) l()
}

/** Nach einer Änderung von außen (Sync) neu aus dem localStorage lesen. */
export function reloadSettings(): void {
  current = load()
  for (const l of listeners) l()
}

export function onSettings(cb: () => void): () => void {
  listeners.add(cb)
  return () => listeners.delete(cb)
}

export function useSettings(): EditorSettings {
  return useSyncExternalStore(onSettings, getSettings)
}
