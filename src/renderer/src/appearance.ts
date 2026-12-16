import { language, setLanguage } from '@shared/i18n'
import { LOOK_STYLES, isLookStyle, type LookSettings, type LookStyle } from '@shared/types'

// Hell/Dunkel: Main setzt `nativeTheme.themeSource` (Menü Darstellung › Erscheinungsbild), CSS folgt per
// `prefers-color-scheme`. Was nicht in CSS lebt (xterm, Monaco), hört hier mit.

const query = window.matchMedia('(prefers-color-scheme: dark)')

export const isDark = (): boolean => query.matches

export function onSchemeChange(cb: (dark: boolean) => void): () => void {
  const fn = (e: MediaQueryListEvent): void => cb(e.matches)
  query.addEventListener('change', fn)
  return () => query.removeEventListener('change', fn)
}

// Stil (Classic, Modern, Web-App): Main schickt `LookSettings`, CSS reagiert auf `data-look`/`data-variant`. Die Farben
// (Akzent, Signale) sind fest aus dem Erscheinungsbild und stehen nur in theme.css.

let current: LookSettings | null = null
const styleListeners = new Set<() => void>()

/** Aktueller Stil (vor dem ersten `applyLook` aus dem DOM, das main.tsx früh setzt). */
export const lookStyle = (): LookStyle => {
  const s = current?.style ?? document.documentElement.dataset.variant
  return isLookStyle(s) ? s : 'app-classic'
}

/** Familie „Anwendung“ (Systemschrift, neutrale Flächen). */
export const isAppLook = (): boolean => LOOK_STYLES[lookStyle()].family === 'app'

/** Hintergrund von Terminal und Editor je Stil – wie `--surface` in theme.css (null = Farben des Themes). */
export const surfaceBackground = (dark = isDark()): string | null => {
  const s = LOOK_STYLES[lookStyle()].surface
  return s ? (dark ? s.dark : s.light) : null
}

/** Stilwechsel (für xterm und Monaco, die nicht in CSS leben). */
export function onStyleChange(cb: () => void): () => void {
  styleListeners.add(cb)
  return () => styleListeners.delete(cb)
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
  const styleChanged = current?.style !== look.style
  current = look
  const root = document.documentElement
  // `data-look` = Familie (gemeinsame Regeln), `data-variant` = der einzelne Stil.
  root.dataset.look = LOOK_STYLES[look.style]?.family ?? 'app'
  root.dataset.variant = look.style
  if (styleChanged) for (const cb of styleListeners) cb()
}
