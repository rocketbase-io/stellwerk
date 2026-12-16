import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { normalizeStore } from '../src/main/store'
import { contrast } from '../src/shared/contrast'
import { parseTheme, SIGNAL_COLORS, themeCss } from '../src/shared/theme'

const dark = { colors: { bg: '#282a36', text: '#f8f8f2', accent: '#bd93f9' } }

describe('Themes aus Plugins', () => {
  it('Signalfarben stimmen mit theme.css überein', () => {
    const css = readFileSync(join(__dirname, '../src/renderer/src/theme.css'), 'utf8')
    const blocks = {
      dark: /^:root \{([^}]*)\}/m.exec(css)![1],
      light: /@media \(prefers-color-scheme: light\) \{\s*:root \{([^}]*)\}/.exec(css)![1],
    }
    for (const mode of ['dark', 'light'] as const)
      for (const [name, hex] of Object.entries(SIGNAL_COLORS[mode]))
        expect(blocks[mode], `${mode} ${name}`).toMatch(new RegExp(`--${name}: ${hex};`))
  })

  it('ergänzt fehlende Farben lesbar', () => {
    const { theme, warnings } = parseTheme({ id: 'dracula', label: 'Dracula', dark }, 'acme.themes')
    expect(warnings).toEqual([])
    expect(theme).toMatchObject({ id: 'acme.themes/dracula', extends: 'app-classic', light: null })
    const c = theme!.dark!.colors
    expect(contrast(c.muted, c['bg-active'])).toBeGreaterThanOrEqual(4.5)
    expect(contrast(c.faint, c['bg-active'])).toBeGreaterThanOrEqual(3)
  })

  it('ignoriert Signalfarben, unbekannte Farben und alles außer Hex', () => {
    const { theme, warnings } = parseTheme(
      {
        id: 'x',
        dark: {
          colors: {
            ...dark.colors,
            green: '#ffffff',
            'viz-1': '#ffffff',
            foo: '#ffffff',
            line: 'url(http://x)',
          },
          terminal: { red: '#ff0000', background: '#000000', blue: '};body{display:none' },
          editor: { 'editor.foreground': '#ffffff80', 'a}b': '#ffffff' },
        },
      },
      'a.b',
    )
    expect(warnings).toHaveLength(7)
    expect(theme!.dark!.terminal).toEqual({ red: '#ff0000' })
    expect(theme!.dark!.editor).toEqual({ 'editor.foreground': '#ffffff80' })
    const css = themeCss(theme!)
    expect(css).not.toMatch(/--green|--viz|url|display/)
    expect(css).toContain('--accent-rgb:189 147 249')
  })

  it('lehnt einen Modus ab, auf dem Signale nicht lesbar wären', () => {
    const bad = { colors: { bg: '#c8c8c8', text: '#000000', accent: '#0000ff' } }
    const r = parseTheme({ id: 'x', dark: bad }, 'a.b')
    expect(r.theme).toBeNull()
    expect(r.warnings.join()).toMatch(/not readable/)
    expect(parseTheme({ id: 'x', dark, light: bad }, 'a.b').theme).toMatchObject({ light: null })
  })

  it('verträgt unbrauchbare Eingaben', () => {
    for (const raw of [null, 1, [], {}, { id: '../x' }, { id: 'x' }, { id: 'x', dark: { colors: 1 } }])
      expect(parseTheme(raw, 'a.b').theme).toBeNull()
  })

  it('Store merkt sich die Wahl, auch wenn das Plugin fehlt', () => {
    expect(normalizeStore({})).toMatchObject({ theme: null })
    // Der Stil ist vorerst fest IDE; die Theme-Wahl bleibt gespeichert, wird aber nicht angewendet.
    expect(normalizeStore({ theme: 'weg/weg', look: 'app-web' })).toMatchObject({
      theme: 'weg/weg',
      look: 'app-ide',
    })
  })
})
