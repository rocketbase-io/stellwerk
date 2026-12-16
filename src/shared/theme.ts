import { contrast, hexRgb, mixHex } from './contrast'
import { isLookStyle, type LookStyle } from './types'

// Themes aus Plugins. Ein Theme setzt auf einem eingebauten Stil auf (`extends`: Aufbau, Schrift, Abstände) und tauscht
// Farben. Signalfarben bleiben überall die aus theme.css – sonst bedeutet „Gelb“ je Theme etwas anderes.

export type ThemeModeName = 'dark' | 'light'

/** Geprüfte Farben eines Modus. */
export interface ThemeMode {
  /** Vollständig: was das Theme nicht nennt, ist aus Grund und Text abgeleitet. Schlüssel = CSS-Variable ohne `--`. */
  colors: Record<ThemeColor, string>
  /** Farben für xterm (Namen wie `ITheme`). */
  terminal: Record<string, string>
  /** Farben für Monaco (Namen wie in VS-Code-Themes). */
  editor: Record<string, string>
}

export interface ThemeDef {
  /** `<plugin>/<theme>`. */
  id: string
  label: string
  extends: LookStyle
  dark: ThemeMode | null
  light: ThemeMode | null
}

const REQUIRED = ['bg', 'text', 'accent'] as const
const DERIVED = [
  'surface',
  'bg-side',
  'bg-hover',
  'bg-active',
  'bg-deep',
  'bg-pop',
  'line',
  'text-strong',
  'text-soft',
  'muted',
  'faint',
  'blue',
  'cyan',
  'magenta',
  'seg-track',
  'seg-on',
  'seg-on-line',
] as const
export type ThemeColor = (typeof REQUIRED)[number] | (typeof DERIVED)[number]
export const THEME_COLORS: readonly ThemeColor[] = [...REQUIRED, ...DERIVED]

/** Signalfarben je Modus, Werte wie im Grundblock von theme.css (`test/theme.test.ts` vergleicht). */
export const SIGNAL_COLORS = {
  dark: { green: '#3ee06b', wait: '#ffc531', red: '#ff4b4b', amber: '#ff7a3d' },
  light: { green: '#12924a', wait: '#a86a00', red: '#d92d2d', amber: '#b04512' },
} as const
/** Von Themes nicht änderbar. */
const FIXED = /^(green|wait|red|amber|orange|off|viz)(-|$)/

const TERMINAL_KEYS = new Set([
  'foreground',
  'cursor',
  'selectionBackground',
  ...['black', 'red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'white'].flatMap((c) => [
    c,
    `bright${c[0].toUpperCase()}${c.slice(1)}`,
  ]),
])

const HEX = /^#[0-9a-f]{6}$/i
const HEX_ALPHA = /^#([0-9a-f]{6}|[0-9a-f]{8})$/i
const EDITOR_KEY = /^[a-zA-Z][a-zA-Z0-9]*(\.[a-zA-Z0-9]+)*$/

const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

function pickColors(
  raw: unknown,
  ok: (key: string) => boolean,
  at: string,
  warnings: string[],
): Record<string, string> {
  const out: Record<string, string> = {}
  if (!isObj(raw)) return out
  for (const [k, v] of Object.entries(raw)) {
    if (!ok(k)) warnings.push(`${at}.${k}: unknown color`)
    else if (typeof v !== 'string' || !HEX_ALPHA.test(v)) warnings.push(`${at}.${k}: not a hex color`)
    else out[k] = v.toLowerCase()
  }
  return out
}

/** Fehlende Farben aus Grund, Text und Akzent. */
function complete(c: Partial<Record<ThemeColor, string>>, dark: boolean): Record<ThemeColor, string> {
  const bg = c.bg!
  const text = c.text!
  const accent = c.accent!
  const edge = dark ? '#000000' : mixHex(bg, text, 0.5)
  const side = c['bg-side'] ?? mixHex(bg, edge, dark ? 0.15 : 0.08)
  const hover = c['bg-hover'] ?? mixHex(bg, text, 0.06)
  const active = c['bg-active'] ?? mixHex(bg, text, 0.11)
  const line = c.line ?? mixHex(bg, text, 0.14)
  return {
    bg,
    text,
    accent,
    surface: c.surface ?? bg,
    'bg-side': side,
    'bg-hover': hover,
    'bg-active': active,
    'bg-deep': c['bg-deep'] ?? mixHex(bg, edge, dark ? 0.22 : 0.12),
    'bg-pop': c['bg-pop'] ?? (dark ? mixHex(bg, text, 0.05) : mixHex(bg, '#ffffff', 0.6)),
    line,
    'text-strong': c['text-strong'] ?? mixHex(text, dark ? '#ffffff' : '#000000', 0.5),
    'text-soft': c['text-soft'] ?? mixHex(text, bg, 0.12),
    muted: c.muted ?? mixHex(text, bg, 0.25),
    faint: c.faint ?? mixHex(text, bg, 0.4),
    blue: c.blue ?? accent,
    cyan: c.cyan ?? mixHex(accent, text, 0.4),
    magenta: c.magenta ?? mixHex(accent, text, 0.2),
    'seg-track': c['seg-track'] ?? side,
    'seg-on': c['seg-on'] ?? active,
    'seg-on-line': c['seg-on-line'] ?? line,
  }
}

const GROUNDS = ['bg', 'bg-side', 'bg-hover', 'bg-active'] as const

function parseMode(raw: unknown, name: ThemeModeName, at: string, warnings: string[]): ThemeMode | null {
  if (raw === undefined) return null
  if (!isObj(raw) || !isObj(raw.colors)) {
    warnings.push(`${at}: "colors" missing`)
    return null
  }
  const given: Partial<Record<ThemeColor, string>> = {}
  for (const [k, v] of Object.entries(raw.colors)) {
    if (FIXED.test(k)) warnings.push(`${at}.colors.${k}: signal and project colors are fixed, ignored`)
    else if (!(THEME_COLORS as readonly string[]).includes(k))
      warnings.push(`${at}.colors.${k}: unknown color`)
    else if (typeof v !== 'string' || !HEX.test(v)) warnings.push(`${at}.colors.${k}: expected #rrggbb`)
    else given[k as ThemeColor] = v.toLowerCase()
  }
  const missing = REQUIRED.filter((k) => !given[k])
  if (missing.length) {
    warnings.push(`${at}.colors: ${missing.join(', ')} required`)
    return null
  }
  const colors = complete(given, name === 'dark')
  for (const g of GROUNDS)
    for (const [sig, hex] of Object.entries(SIGNAL_COLORS[name]))
      if (contrast(hex, colors[g]) < 3) {
        warnings.push(
          `${at}: signal color "${sig}" is not readable on ${g} (${contrast(hex, colors[g]).toFixed(1)}:1, needs 3:1) – mode rejected`,
        )
        return null
      }
  // Wie in test/colors.test.ts, aber nur als Hinweis: hier liegt es in der Hand des Themes.
  for (const [k, min] of [
    ['text', 7],
    ['muted', 4.5],
    ['faint', 3],
  ] as const) {
    const worst = Math.min(...GROUNDS.map((g) => contrast(colors[k], colors[g])))
    if (worst < min) warnings.push(`${at}.colors.${k}: low contrast (${worst.toFixed(1)}:1, better ${min}:1)`)
  }
  return {
    colors,
    terminal: pickColors(raw.terminal, (k) => TERMINAL_KEYS.has(k), `${at}.terminal`, warnings),
    editor: pickColors(raw.editor, (k) => EDITOR_KEY.test(k), `${at}.editor`, warnings),
  }
}

/**
 * Prüft ein Theme aus einem Plugin-Manifest. Nur bekannte Farben und nur Hex-Werte, nie freies CSS.
 * null = unbrauchbar; `warnings` sagt, warum bzw. was ignoriert wurde (für die Plugin-Verwaltung, englisch).
 */
export function parseTheme(raw: unknown, pluginId: string): { theme: ThemeDef | null; warnings: string[] } {
  const warnings: string[] = []
  if (!isObj(raw) || typeof raw.id !== 'string' || !/^[a-z0-9][a-z0-9-]{0,40}$/.test(raw.id))
    return { theme: null, warnings: ['theme: invalid "id"'] }
  const at = `theme ${raw.id}`
  if (raw.extends !== undefined && !isLookStyle(raw.extends))
    warnings.push(`${at}: unknown "extends", using app-classic`)
  const theme: ThemeDef = {
    id: `${pluginId}/${raw.id}`,
    label: typeof raw.label === 'string' && raw.label.trim() ? raw.label.trim().slice(0, 60) : raw.id,
    extends: isLookStyle(raw.extends) ? raw.extends : 'app-classic',
    dark: parseMode(raw.dark, 'dark', `${at}.dark`, warnings),
    light: parseMode(raw.light, 'light', `${at}.light`, warnings),
  }
  if (!theme.dark && !theme.light) {
    warnings.push(`${at}: no usable mode`)
    return { theme: null, warnings }
  }
  return { theme, warnings }
}

const channels = (hex: string): string => hexRgb(hex).join(' ')

function modeCss(m: ThemeMode): string {
  const c = m.colors
  const vars: Record<string, string> = { ...c }
  vars['accent-rgb'] = channels(c.accent)
  vars['blue-rgb'] = channels(c.blue)
  // Toast-Fenster (toast.css) hat eigene Namen.
  vars['t-bg'] = `rgb(${channels(c['bg-pop'])} / 0.95)`
  vars['t-bg-hover'] = `rgb(${channels(c['bg-hover'])} / 0.97)`
  vars['t-text'] = c.text
  vars['t-strong'] = c['text-strong']
  vars['t-muted'] = c.muted
  vars['t-faint'] = c.faint
  return Object.entries(vars)
    .map(([k, v]) => `--${k}:${v};`)
    .join('')
}

/** CSS eines geprüften Themes. Der Selektor ist spezifischer als die Blöcke der Stile in theme.css. */
export function themeCss(t: ThemeDef): string {
  const block = (name: ThemeModeName): string => {
    const m = t[name]
    return m
      ? `@media (prefers-color-scheme: ${name}){:root[data-theme][data-look][data-variant]{${modeCss(m)}}}`
      : ''
  }
  return block('dark') + block('light')
}
