import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { contrast } from '../src/shared/contrast'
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

describe('Farben aus dem Erscheinungsbild', () => {
  it('Grundblock dunkel und hell nutzt die CI-Werte', () => {
    for (const [name, hex] of Object.entries(CI.dark)) expect(get(dark, name), name).toBe(hex)
    for (const [name, hex] of Object.entries(CI.light)) expect(get(light, name), `${name} hell`).toBe(hex)
  })

  it('kein Stil setzt Status- oder Akzentfarben selbst – nur IDE bringt das Blau von IntelliJ mit', () => {
    const rest = css.replace(dark, '').replace(light, '')
    for (const name of ['green', 'wait', 'red', 'amber', 'off'])
      expect(rest, name).not.toMatch(new RegExp(`--${name}(-rgb)?:`))
    // Akzent: außerhalb der Blöcke des Stils IDE nirgends.
    const ide = /:root\[data-variant='app-ide'\](\[data-palette='blue'\])? \{[^}]*\}/g
    expect(rest.match(ide)).toHaveLength(3)
    expect(rest.replace(ide, '')).not.toMatch(/--accent(-rgb)?:/)
  })

  it('IDE: Blau von IntelliJ, mit der Farbwelt „Blau“ wieder der Akzent aus dem Erscheinungsbild', () => {
    const own = (sel: string): string => new RegExp(`${sel} \\{([^}]*)\\}`).exec(css)![1]
    const gray = own("\\n:root\\[data-variant='app-ide'\\]")
    const blue = own(":root\\[data-variant='app-ide'\\]\\[data-palette='blue'\\]")
    const hell = own("@media \\(prefers-color-scheme: light\\) \\{\\s*:root\\[data-variant='app-ide'\\]")
    expect(get(gray, 'accent')).toBe('#3574f0')
    expect(get(hell, 'accent')).toBe('#3574f0')
    expect(get(blue, 'accent')).toBe(CI.dark.accent)
    // Flächen wie in LOOK_STYLES (Fenstergrund vor dem ersten Rendern, Terminal und Editor).
    const def = LOOK_STYLES['app-ide']
    expect([get(gray, 'bg'), get(gray, 'surface')]).toEqual([def.bg.dark, def.surface.dark])
    expect([get(hell, 'bg'), get(hell, 'surface')]).toEqual([def.bg.light, def.surface.light])
    expect([get(blue, 'bg'), get(blue, 'surface')]).toEqual([def.blue.bg, def.blue.surface])
    // Akzent und Text auf den Flächen jeder Farbwelt.
    for (const [at, b] of Object.entries({ gray, blue, hell }))
      for (const ground of ['bg', 'bg-side', 'surface']) {
        expect(contrast(get(b, 'accent')!, get(b, ground)!), `${at} accent/${ground}`).toBeGreaterThanOrEqual(
          3,
        )
        expect(contrast(get(b, 'text')!, get(b, ground)!), `${at} text/${ground}`).toBeGreaterThanOrEqual(7)
        expect(contrast(get(b, 'viz-6')!, get(b, ground)!), `${at} viz-6/${ground}`).toBeGreaterThanOrEqual(3)
      }
  })

  it('Farbschema Grau in Classic und Web-App: Flächen wie in LOOK_STYLES, alles darauf lesbar', () => {
    for (const style of ['app-classic', 'app-web'] as const) {
      const own = new RegExp(`:root\\[data-variant='${style}'\\]\\[data-palette='ide'\\] \\{([^}]*)\\}`).exec(
        css,
      )![1]
      const v = (name: string): string => (get(own, name) ?? get(dark, name))!
      const def = LOOK_STYLES[style]
      expect([v('bg'), v('surface')]).toEqual([def.gray.bg, def.gray.surface])
      for (const ground of ['bg', 'bg-side', 'bg-hover', 'bg-active', 'surface']) {
        const at = `${style} grau ${ground}`
        expect(contrast(v('text'), v(ground)), `${at} text`).toBeGreaterThanOrEqual(7)
        expect(contrast(v('muted'), v(ground)), `${at} muted`).toBeGreaterThanOrEqual(4.5)
        expect(contrast(v('faint'), v(ground)), `${at} faint`).toBeGreaterThanOrEqual(3)
        for (const sig of ['green', 'wait', 'red', 'amber'])
          expect(contrast(v(sig), v(ground)), `${at} ${sig}`).toBeGreaterThanOrEqual(3)
      }
      for (const ground of ['bg', 'surface']) {
        expect(contrast(v('accent'), v(ground)), `${style} grau accent/${ground}`).toBeGreaterThanOrEqual(3)
        for (let i = 1; i <= 7; i++)
          expect(
            contrast(v(`viz-${i}`), v(ground)),
            `${style} grau viz-${i}/${ground}`,
          ).toBeGreaterThanOrEqual(3)
      }
      expect(contrast(v('bg-hover'), v('bg-side')), `${style} grau hover/side`).toBeGreaterThanOrEqual(1.05)
    }
  })

  it('Linienfarben für Projekte in Reihenfolge des Erscheinungsbilds, mit mindestens 3:1 auf jedem Grund', () => {
    // Violett, Koralle, Indigo, Türkis, Pink, Graphit, Silber – wo nötig je Modus heller bzw. dunkler.
    expect(get(dark, 'viz-1')).toBe('#9b5de5')
    expect(get(dark, 'viz-3')).toBe('#5b6cf0')
    expect(get(dark, 'viz-8')).toBeUndefined()
    for (const [style, def] of Object.entries(LOOK_STYLES))
      for (const mode of ['dark', 'light'] as const)
        for (let i = 1; i <= 7; i++) {
          const own = new RegExp(
            mode === 'dark'
              ? `\\n:root\\[data-variant='${style}'\\] \\{([^}]*)\\}`
              : `@media \\(prefers-color-scheme: light\\) \\{\\s*:root\\[data-variant='${style}'\\] \\{([^}]*)\\}`,
          ).exec(css)?.[1]
          const c = get(own ?? '', `viz-${i}`) ?? get(mode === 'dark' ? dark : light, `viz-${i}`)!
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
