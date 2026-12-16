import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { hueDistance, oklch, STATUS_HUES, statusClash } from '../src/shared/accent'
import { ACCENT_PRESETS, LOOK_STYLES, lookDef, type LookStyle } from '../src/shared/types'

const all = readFileSync(join(__dirname, '../src/renderer/src/theme.css'), 'utf8')
// Classic (`app-classic`) hat eigene Status-Farbtöne (Gelb = wartet, Koralle = ausstehend) – getrennt prüfen.
const classicStart = all.indexOf('/* ===== Anwendung · Classic')
const classicEnd = all.indexOf("[data-variant='app-classic'] .brand")
const classic = all.slice(classicStart, classicEnd)
const css = all.slice(0, classicStart) + all.slice(classicEnd)

/** Alle Werte einer Status-Variable aus einem CSS-Ausschnitt (jeder Stil, jeder Modus). */
const values = (name: string, src = css): string[] =>
  [...src.matchAll(new RegExp(`--${name}:\\s*(#[0-9a-f]{6})`, 'gi'))].map((m) => m[1])

const rgb = (hex: string): [number, number, number] => {
  const n = parseInt(hex.slice(1), 16)
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255]
}
const lum = (c: [number, number, number]): number =>
  c
    .map((v) => (v / 255 <= 0.03928 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4))
    .reduce((a, v, i) => a + v * [0.2126, 0.7152, 0.0722][i], 0)
const contrast = (a: [number, number, number], b: [number, number, number]): number => {
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p)
  return (x + 0.05) / (y + 0.05)
}

describe('Akzentfarben gegen Tab-Status', () => {
  it('STATUS_HUES passen zu den Status-Farben in theme.css', () => {
    for (const [name, hue] of Object.entries(STATUS_HUES)) {
      const found = values(name)
      expect(found.length, name).toBeGreaterThan(0)
      for (const hex of found) expect(hueDistance(oklch(hex)!.h, hue), `${name} ${hex}`).toBeLessThan(20)
    }
  })

  it('kein Preset sieht aus wie ein Status – in keinem Stil', () => {
    for (const style of Object.keys(LOOK_STYLES) as LookStyle[]) {
      const hues = lookDef(style).statusHues
      for (const [key, p] of Object.entries(ACCENT_PRESETS))
        expect(statusClash(p.color, hues), `${style} ${key}`).toBeNull()
    }
  })

  it('Classic: Status-Farben passen zu statusHues, Hausfarbe kollidiert nicht', () => {
    expect(classicStart).toBeGreaterThan(0)
    expect(classicEnd).toBeGreaterThan(classicStart)
    const hues = lookDef('app-classic').statusHues!
    for (const [name, hue] of Object.entries(hues)) {
      const found = values(name, classic)
      expect(found.length, name).toBe(2) // dunkel und hell
      for (const hex of found) expect(hueDistance(oklch(hex)!.h, hue), `${name} ${hex}`).toBeLessThan(20)
    }
    expect(statusClash(lookDef('app-classic').houseAccent!, hues)).toBeNull()
    expect(statusClash('#007aff', hues)).toBeNull() // macOS-Blau ist in Classic erlaubt
    expect(statusClash('#ffc600', hues)).toBe('wait')
  })

  it('Classic: Status und Hausfarbe mit mindestens 3:1 auf dem Grund', () => {
    const [dark, light] = values('bg', classic)
    for (const name of ['green', 'wait', 'amber', 'red', 'blue']) {
      const [d, l] = values(name, classic)
      expect(contrast(rgb(d), rgb(dark)), `${name} dunkel`).toBeGreaterThanOrEqual(3)
      expect(contrast(rgb(l), rgb(light)), `${name} hell`).toBeGreaterThanOrEqual(3)
    }
    // appearance.ts mischt erst unter 3:1 nach – Gleisblau bleibt also unverändert.
    const house = rgb(lookDef('app-classic').houseAccent!)
    expect(contrast(house, rgb(dark))).toBeGreaterThanOrEqual(3)
    expect(contrast(house, rgb(light))).toBeGreaterThanOrEqual(3)
  })

  it('erkennt Systemfarben, die mit Status kollidieren', () => {
    expect(statusClash('#007aff')).toBe('blue') // macOS Blau = „wartet“
    expect(statusClash('#ffc600')).toBe('amber')
    expect(statusClash('#f7821b')).toBe('amber')
    expect(statusClash('#ff5257')).toBe('red')
    expect(statusClash('#62ba46')).toBe('green')
    expect(statusClash('#953d96')).toBeNull() // macOS Lila
    expect(statusClash('#8c8c8c')).toBeNull() // Graphit
  })
})
