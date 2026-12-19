import { useSyncExternalStore } from 'react'
import { normalizeProjectBar, type ProjectBarSettings } from '@shared/projectBar'
import { language, setLanguage } from '@shared/i18n'
import { projectColorCss } from '@shared/project'
import { themeCss, type ThemeMode } from '@shared/theme'
import {
  LOOK_STYLES,
  defaultPalette,
  isDarkPalette,
  isLookStyle,
  lookGround,
  type DarkPalette,
  type LookSettings,
  type LookStyle,
} from '@shared/types'

// Hell/Dunkel: Main setzt `nativeTheme.themeSource` (Menü Darstellung › Erscheinungsbild), CSS folgt per
// `prefers-color-scheme`. Was nicht in CSS lebt (xterm, Monaco), hört hier mit.

const query = window.matchMedia('(prefers-color-scheme: dark)')

// Projektfarben (`[data-pc]`) in jedem Fenster, das diesen Modul lädt (Hauptfenster, Toasts).
const projectStyle = document.createElement('style')
projectStyle.dataset.stellwerk = 'project-colors'
projectStyle.textContent = projectColorCss()
document.head.append(projectStyle)

export const isDark = (): boolean => query.matches

export function onSchemeChange(cb: (dark: boolean) => void): () => void {
  const fn = (e: MediaQueryListEvent): void => cb(e.matches)
  query.addEventListener('change', fn)
  return () => query.removeEventListener('change', fn)
}

// Stil (Classic, IDE, Web-App): Main schickt `LookSettings`, CSS reagiert auf `data-look`/`data-variant`. Akzent und
// Signale sind fest aus dem Erscheinungsbild und stehen nur in theme.css; allein der Stil IDE bringt das Blau von
// IntelliJ mit. Im Dunkelmodus hat jeder Stil zwei Farbschemata (`data-palette`): `ide` = Grau wie IntelliJ, `blue` =
// Nacht aus dem Erscheinungsbild. Ein Theme aus einem Plugin legt sich als eigenes <style> darüber
// (`shared/theme.ts`), Signalfarben bleiben auch dann fest.

let current: LookSettings | null = null
const styleListeners = new Set<() => void>()

let projectBar = normalizeProjectBar(undefined)
const barListeners = new Set<() => void>()
/** Anordnung, Zähler und Reihenfolge der Einträge am Projekt (Seitenleiste). */
export const useProjectBar = (): ProjectBarSettings =>
  useSyncExternalStore(
    (cb) => {
      barListeners.add(cb)
      return () => barListeners.delete(cb)
    },
    () => projectBar,
  )

/** Aktueller Stil (vor dem ersten `applyLook` aus dem DOM, das main.tsx früh setzt). */
export const lookStyle = (): LookStyle => {
  const s = current?.style ?? document.documentElement.dataset.variant
  return isLookStyle(s) ? s : 'app-classic'
}

/** Farbschema des Stils im Dunkelmodus (vor dem ersten `applyLook` aus dem DOM, sonst der Standard des Stils). */
export const darkPalette = (): DarkPalette => {
  if (current) return current.palette
  const set = document.documentElement.dataset.palette
  return isDarkPalette(set) ? set : defaultPalette(lookStyle())
}

/**
 * Gilt das Farbschema von IntelliJ für Terminal und Editor? Dunkel in jedem Stil mit dem grauen Farbschema (mit
 * `blue` gelten die Farben aus dem Erscheinungsbild), hell nur im Stil IDE. Ein Plugin-Theme hat eigene Farben.
 */
export const ideScheme = (dark = isDark()): boolean =>
  !themeMode(dark) && (dark ? darkPalette() === 'ide' : lookStyle() === 'app-ide')

/** Familie „Anwendung“ (Systemschrift, neutrale Flächen). */
export const isAppLook = (): boolean => LOOK_STYLES[lookStyle()].family === 'app'

/** Farben des gewählten Plugin-Themes für diesen Modus (null = kein Theme oder Modus fehlt darin). */
export const themeMode = (dark = isDark()): ThemeMode | null =>
  current?.theme?.[dark ? 'dark' : 'light'] ?? null

/** ID des gewählten Plugin-Themes. */
export const themeId = (): string | null => current?.theme?.id ?? null

/** Hintergrund von Terminal und Editor je Stil – wie `--surface` in theme.css (bzw. die Fläche des Plugin-Themes). */
export const surfaceBackground = (dark = isDark()): string => {
  const theme = themeMode(dark)
  if (theme) return theme.colors.surface
  return lookGround(lookStyle(), dark ? 'dark' : 'light', darkPalette()).surface
}

/** Stilwechsel (für xterm und Monaco, die nicht in CSS leben). */
export function onStyleChange(cb: () => void): () => void {
  styleListeners.add(cb)
  return () => styleListeners.delete(cb)
}

/** Farben des Plugin-Themes als eigenes <style> (Werte sind im Main geprüft). */
function applyTheme({ theme }: LookSettings): void {
  const id = 'stellwerk-theme'
  let el = document.getElementById(id)
  if (!theme) {
    el?.remove()
    delete document.documentElement.dataset.theme
    return
  }
  if (!el) {
    el = document.createElement('style')
    el.id = id
    document.head.append(el)
  }
  el.textContent = themeCss(theme)
  document.documentElement.dataset.theme = theme.id
}

/** Stil auf das Dokument anwenden (Hauptfenster und Toasts). */
export function applyLook(look: LookSettings): void {
  // Sprache: beim ersten Mal setzen; ändert sie sich später, neu laden (Texte sind nicht reaktiv verdrahtet).
  if (!current) {
    setLanguage(look.lang)
    document.documentElement.lang = look.lang
  } else if (look.lang !== language()) {
    location.reload()
    return
  }
  const styleChanged =
    current?.style !== look.style ||
    current.palette !== look.palette ||
    JSON.stringify(current.theme) !== JSON.stringify(look.theme)
  current = look
  const root = document.documentElement
  // `data-look` = Familie (gemeinsame Regeln), `data-variant` = der einzelne Stil.
  root.dataset.look = LOOK_STYLES[look.style]?.family ?? 'app'
  root.dataset.variant = look.style
  root.dataset.palette = look.palette
  applyTheme(look)
  if (styleChanged) for (const cb of styleListeners) cb()
  if (JSON.stringify(projectBar) !== JSON.stringify(look.projectBar)) {
    projectBar = look.projectBar
    for (const cb of barListeners) cb()
  }
}
