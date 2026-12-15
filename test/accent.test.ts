import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { hueDistance, oklch, STATUS_HUES, statusClash } from '../src/shared/accent'
import { ACCENT_PRESETS } from '../src/shared/types'

const css = readFileSync(join(__dirname, '../src/renderer/src/theme.css'), 'utf8')

/** Alle Werte einer Status-Variable aus theme.css (jeder Stil, jeder Modus). */
const values = (name: string): string[] =>
  [...css.matchAll(new RegExp(`--${name}:\\s*(#[0-9a-f]{6})`, 'gi'))].map((m) => m[1])

describe('Akzentfarben gegen Tab-Status', () => {
  it('STATUS_HUES passen zu den Status-Farben in theme.css', () => {
    for (const [name, hue] of Object.entries(STATUS_HUES)) {
      const found = values(name)
      expect(found.length, name).toBeGreaterThan(0)
      for (const hex of found) expect(hueDistance(oklch(hex)!.h, hue), `${name} ${hex}`).toBeLessThan(20)
    }
  })

  it('kein Preset sieht aus wie ein Status', () => {
    for (const [key, p] of Object.entries(ACCENT_PRESETS)) expect(statusClash(p.color), key).toBeNull()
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
