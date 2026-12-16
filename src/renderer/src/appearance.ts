import { language, setLanguage } from '@shared/i18n'
import {
  ACCENT_PRESETS,
  LOOK_STYLES,
  isLookStyle,
  lookDef,
  type LookSettings,
  type LookStyle,
} from '@shared/types'

// Hell/Dunkel: Main setzt `nativeTheme.themeSource` (Menü Darstellung › Erscheinungsbild), CSS folgt per
// `prefers-color-scheme`. Was nicht in CSS lebt (xterm, Monaco), hört hier mit.

const query = window.matchMedia('(prefers-color-scheme: dark)')

export const isDark = (): boolean => query.matches

export function onSchemeChange(cb: (dark: boolean) => void): () => void {
  const fn = (e: MediaQueryListEvent): void => cb(e.matches)
  query.addEventListener('change', fn)
  return () => query.removeEventListener('change', fn)
}

// Stil (Terminal/Anwendung) und Akzentfarbe: Main schickt `LookSettings`, CSS reagiert auf `data-look` und die
// Variablen `--accent*`. Systemfarbe und feste Farben werden hier je Hell/Dunkel lesbar gemacht.

let current: LookSettings | null = null
let schemeHooked = false
const styleListeners = new Set<() => void>()

/** Aktueller Stil (vor dem ersten `applyLook` aus dem DOM, das main.tsx früh setzt). */
export const lookStyle = (): LookStyle => {
  const s = current?.style ?? document.documentElement.dataset.variant
  return isLookStyle(s) ? s : 'terminal'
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

type Rgb = [number, number, number]

const parseHex = (hex: string): Rgb | null => {
  const m = /^#([0-9a-f]{6})$/i.exec(hex)
  if (!m) return null
  const n = parseInt(m[1], 16)
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255]
}

const luminance = ([r, g, b]: Rgb): number => {
  const ch = (v: number): number => {
    const c = v / 255
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * ch(r) + 0.7152 * ch(g) + 0.0722 * ch(b)
}

const contrast = (a: Rgb, b: Rgb): number => {
  const [l1, l2] = [luminance(a), luminance(b)].sort((x, y) => y - x)
  return (l1 + 0.05) / (l2 + 0.05)
}

const mix = (a: Rgb, b: Rgb, t: number): Rgb =>
  [0, 1, 2].map((i) => Math.round(a[i] + (b[i] - a[i]) * t)) as Rgb

/** Mischt die Farbe Richtung Textfarbe, bis sie auf dem Hintergrund mindestens 3:1 Kontrast hat. */
export function readableAccent(color: Rgb, bg: Rgb, text: Rgb): Rgb {
  let c = color
  for (let t = 0.1; contrast(c, bg) < 3 && t <= 1; t += 0.1) c = mix(color, text, t)
  return c
}

function cssRgb(name: string): Rgb | null {
  const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim()
  if (v.startsWith('#')) return parseHex(v)
  const m = /^rgb\(\s*(\d+)[ ,]+(\d+)[ ,]+(\d+)/.exec(v)
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null
}

function applyAccent(): void {
  const root = document.documentElement
  const accent = current?.accent
  // Das Preset „Stellwerk“ ist die Hausfarbe – in Classic Gleisblau statt Cyan.
  const house = current ? lookDef(current.style).houseAccent : undefined
  const hex =
    accent === 'system'
      ? current?.systemAccent
      : accent === 'stellwerk' && house
        ? house
        : accent && accent !== 'green'
          ? ACCENT_PRESETS[accent]?.color
          : undefined
  const base = hex ? parseHex(hex) : null
  for (const n of ['--accent', '--accent-rgb', '--accent-dim', '--accent-soft']) root.style.removeProperty(n)
  if (!base) return
  const bg = cssRgb('--bg') ?? (isDark() ? [0, 0, 0] : [255, 255, 255])
  const text = cssRgb('--text-strong') ?? (isDark() ? [255, 255, 255] : [0, 0, 0])
  const c = readableAccent(base, bg, text)
  const rgb = (x: Rgb): string => `rgb(${x.join(' ')})`
  root.style.setProperty('--accent', rgb(c))
  root.style.setProperty('--accent-rgb', c.join(' '))
  root.style.setProperty('--accent-dim', rgb(mix(c, bg, 0.45)))
  root.style.setProperty('--accent-soft', rgb(mix(c, text, 0.35)))
}

/** Stil und Akzent auf das Dokument anwenden (Hauptfenster und Toasts). */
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
  root.dataset.look = LOOK_STYLES[look.style]?.family ?? 'terminal'
  root.dataset.variant = look.style
  root.dataset.accent = look.accent
  applyAccent()
  if (styleChanged) for (const cb of styleListeners) cb()
  if (!schemeHooked) {
    schemeHooked = true
    // Erst nach dem Umschalten der Variablen messen.
    onSchemeChange(() => requestAnimationFrame(applyAccent))
  }
}
