import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { LOOK_STYLES } from '../src/shared/types'

// Farben aus dem Erscheinungsbild (brand/, „Stellwerk Erscheinungsbild“ S. 3): fest in allen Stilen, nicht
// einstellbar. Sie stehen nur im Grundblock von theme.css; Stile ändern Flächen und Schrift, nie diese Farben.
const CI = {
  dark: {
    accent: '#3f79d6',
    green: '#3ee06b',
    wait: '#ffc531',
    red: '#ff4b4b',
    off: '#3a4866',
    amber: '#ff7a3d',
  },
  light: { green: '#12924a', wait: '#a86a00', red: '#d92d2d' },
}
const SIGNALS = ['green', 'wait', 'red', 'amber', 'accent'] as const

const css = readFileSync(join(__dirname, '../src/renderer/src/theme.css'), 'utf8')
const dark = /^:root \{([^}]*)\}/m.exec(css)![1]
const light = /@media \(prefers-color-scheme: light\) \{\s*:root \{([^}]*)\}/.exec(css)![1]
const get = (block: string, name: string): string | undefined =>
  new RegExp(`--${name}:\\s*(#[0-9a-f]{6})`, 'i').exec(block)?.[1].toLowerCase()

const rgb = (hex: string): [number, number, number] => {
  const n = parseInt(hex.slice(1), 16)
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255]
}
const lum = (c: [number, number, number]): number =>
  c
    .map((v) => (v / 255 <= 0.03928 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4))
    .reduce((a, v, i) => a + v * [0.2126, 0.7152, 0.0722][i], 0)
const contrast = (a: string, b: string): number => {
  const [x, y] = [lum(rgb(a)), lum(rgb(b))].sort((p, q) => q - p)
  return (x + 0.05) / (y + 0.05)
}

describe('Farben aus dem Erscheinungsbild', () => {
  it('Grundblock dunkel und hell nutzt die CI-Werte', () => {
    for (const [name, hex] of Object.entries(CI.dark)) expect(get(dark, name), name).toBe(hex)
    for (const [name, hex] of Object.entries(CI.light)) expect(get(light, name), `${name} hell`).toBe(hex)
  })

  it('kein Stil setzt Status- oder Akzentfarben selbst', () => {
    const rest = css.replace(dark, '').replace(light, '')
    for (const name of ['green', 'wait', 'red', 'amber', 'accent', 'off'])
      expect(rest, name).not.toMatch(new RegExp(`--${name}(-rgb)?:`))
  })

  it('Linienfarben für Projekte in Reihenfolge des Erscheinungsbilds, mit mindestens 3:1 auf jedem Grund', () => {
    // Violett, Koralle, Indigo, Türkis, Pink, Graphit, Silber – wo nötig je Modus heller bzw. dunkler.
    expect(get(dark, 'viz-1')).toBe('#9b5de5')
    expect(get(dark, 'viz-3')).toBe('#5b6cf0')
    expect(get(dark, 'viz-8')).toBeUndefined()
    for (const [style, def] of Object.entries(LOOK_STYLES))
      for (const mode of ['dark', 'light'] as const)
        for (let i = 1; i <= 7; i++) {
          const c = get(mode === 'dark' ? dark : light, `viz-${i}`)!
          for (const ground of [def.bg[mode], def.surface?.[mode] ?? def.bg[mode]])
            expect(contrast(c, ground), `${style} ${mode} viz-${i}`).toBeGreaterThanOrEqual(3)
        }
  })

  it('Signale und Akzent mit mindestens 3:1 auf dem Grund jedes Stils', () => {
    for (const [style, def] of Object.entries(LOOK_STYLES))
      for (const mode of ['dark', 'light'] as const) {
        const block = mode === 'dark' ? dark : light
        for (const name of SIGNALS) {
          const c = get(block, name) ?? get(dark, name)!
          expect(contrast(c, def.bg[mode]), `${style} ${mode} ${name}`).toBeGreaterThanOrEqual(3)
        }
      }
  })

  it('Text, Hinweise und Statuspunkte auf jeder Fläche jedes Stils lesbar', () => {
    // Werte je Stil und Modus: Grundblock, darüber der Block des Stils (falls vorhanden).
    const block = (sel: string, isLight: boolean): string => {
      const re = isLight
        ? new RegExp(`@media \\(prefers-color-scheme: light\\) \\{\\s*${sel} \\{([^}]*)\\}`)
        : new RegExp(`^${sel} \\{([^}]*)\\}`, 'm')
      return re.exec(css)?.[1] ?? ''
    }
    for (const style of Object.keys(LOOK_STYLES))
      for (const isLight of [false, true]) {
        const own = block(`:root\\[data-variant='${style}'\\]`, isLight)
        const v = (name: string): string => (get(own, name) ?? get(isLight ? light : dark, name))!
        const at = `${style} ${isLight ? 'hell' : 'dunkel'}`
        for (const ground of ['bg', 'bg-side', 'bg-hover', 'bg-active']) {
          expect(contrast(v('text'), v(ground)), `${at} text/${ground}`).toBeGreaterThanOrEqual(7)
          expect(contrast(v('muted'), v(ground)), `${at} muted/${ground}`).toBeGreaterThanOrEqual(4.5)
          expect(contrast(v('faint'), v(ground)), `${at} faint/${ground}`).toBeGreaterThanOrEqual(3)
          for (const sig of ['green', 'wait', 'red', 'amber'])
            expect(contrast(v(sig), v(ground)), `${at} ${sig}/${ground}`).toBeGreaterThanOrEqual(3)
        }
        // Hover und Auswahl müssen sich von der Seitenleiste abheben.
        expect(contrast(v('bg-hover'), v('bg-side')), `${at} hover/side`).toBeGreaterThanOrEqual(1.05)
      }
  })
})
