import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { colorDistance, contrast, hexRgb } from '../src/shared/contrast'
import {
  PROJECT_COLORS,
  autoInitials,
  cleanEmoji,
  cleanInitials,
  lastEmoji,
  pickProjectColor,
  projectColorCss,
} from '../src/shared/project'
import { LOOK_STYLES } from '../src/shared/types'
import { normalizeStore } from '../src/main/store'
import { findProjectLogo, projectLogo } from '../src/main/projectLogo'

/** Alle Flächen, auf denen Projektfarben stehen (Fenstergrund und Terminal je Stil, Modus und Farbschema). */
function grounds(mode: 'dark' | 'light'): string[] {
  const out = new Set<string>()
  for (const def of Object.values(LOOK_STYLES)) {
    out.add(def.bg[mode])
    out.add(def.surface[mode])
    if (mode === 'dark')
      for (const o of ['blue', 'gray'] as const)
        if (o in def) Object.values((def as never)[o] as Record<string, string>).forEach((v) => out.add(v))
  }
  return [...out]
}

/** Farbton in Grad. */
function hue(hex: string): number {
  const [r, g, b] = hexRgb(hex).map((v) => v / 255)
  const max = Math.max(r, g, b)
  const d = max - Math.min(r, g, b)
  if (d === 0) return -1
  const h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4
  return (h * 60 + 360) % 360
}

describe('Projektfarben', () => {
  it('lesbar (≥ 3:1) auf jedem Grund jedes Stils, hell wie dunkel', () => {
    for (const c of PROJECT_COLORS) {
      for (const g of grounds('dark'))
        expect(contrast(c.dark, g), `${c.id} auf ${g}`).toBeGreaterThanOrEqual(3)
      for (const g of grounds('light'))
        expect(contrast(c.light, g), `${c.id} hell auf ${g}`).toBeGreaterThanOrEqual(3)
    }
  })

  it('weit genug weg von Grün, Gelb, Rot und Koralle der Signale', () => {
    const signals = ['#3ee06b', '#ffc531', '#ff4b4b', '#ff7a3d'].map(hue)
    for (const c of PROJECT_COLORS) {
      const h = hue(c.dark)
      // Graue und entsättigte Töne (Silber, Sand) zählen nicht als Signal.
      const [r, g, b] = hexRgb(c.dark)
      if (Math.max(r, g, b) - Math.min(r, g, b) < 90) continue
      for (const s of signals) {
        const dist = Math.min(Math.abs(h - s), 360 - Math.abs(h - s))
        expect(dist, `${c.id} gegen ${s}°`).toBeGreaterThanOrEqual(25)
      }
    }
  })

  it('alle untereinander klar verschieden, hell wie dunkel', () => {
    for (const mode of ['dark', 'light'] as const)
      PROJECT_COLORS.forEach((a, i) => {
        for (const b of PROJECT_COLORS.slice(i + 1))
          expect(colorDistance(a[mode], b[mode]), `${a.id}/${b.id} ${mode}`).toBeGreaterThanOrEqual(0.075)
      })
  })

  it('CSS enthält jede Farbe für [data-pc]', () => {
    const css = projectColorCss()
    for (const c of PROJECT_COLORS) {
      expect(css).toContain(`[data-pc='${c.id}']`)
      expect(css).toContain(c.dark)
      expect(css).toContain(c.light)
    }
  })

  it('vergibt erst unbenutzte Farben, fest je Startwert', () => {
    const used: string[] = []
    for (let i = 0; i < PROJECT_COLORS.length; i++) used.push(pickProjectColor(used, `g${i}`))
    expect(new Set(used).size).toBe(PROJECT_COLORS.length)
    expect(pickProjectColor(['violet'], 'x')).toBe(pickProjectColor(['violet'], 'x'))
    expect(pickProjectColor(['violet'], 'x')).not.toBe('violet')
  })

  it('alte Daten ohne Farbe bekommen beim Laden verschiedene Farben', () => {
    const s = normalizeStore({
      groups: [
        { id: 'a', name: 'A', cwd: '/a' },
        { id: 'b', name: 'B', cwd: '/b' },
        {
          id: 'c',
          name: 'C',
          cwd: '/c',
          color: 'pink',
          mark: 'emoji',
          emoji: '🚂x',
          initials: ' ab c d',
          watermark: true,
        },
      ],
    })
    const [a, b, c] = s.groups
    expect(a.color).not.toBe(b.color)
    expect(c).toMatchObject({ color: 'pink', mark: 'emoji', emoji: '🚂', initials: 'ABC', watermark: true })
    expect(a).toMatchObject({ mark: 'logo', emoji: '', initials: '', watermark: false })
    expect(normalizeStore({ groups: [{ id: 'a', name: 'A', cwd: '/a' }] }).groups[0].color).toBe(a.color)
  })
})

describe('Symbol', () => {
  it('Kürzel aus dem Namen', () => {
    expect(autoInitials('stellwerk')).toBe('ST')
    expect(autoInitials('rcktbs-code')).toBe('RC')
    expect(autoInitials('myProject')).toBe('MP')
    expect(autoInitials('  ')).toBe('?')
  })

  it('Emoji: genau ein Zeichen samt Hautton bzw. Verbindungen', () => {
    expect(cleanEmoji('👍🏽 und mehr')).toBe('👍🏽')
    expect(cleanEmoji('👩‍💻')).toBe('👩‍💻')
    expect(cleanEmoji(42)).toBe('')
    expect(lastEmoji('🚂🚀')).toBe('🚀')
    expect(cleanInitials('a b')).toBe('AB')
  })
})

describe('Logo im Projekt', () => {
  const dir = (): string => mkdtempSync(join(tmpdir(), 'sw-logo-'))

  it('nimmt ein ausdrückliches Logo vor dem Favicon', async () => {
    const root = dir()
    mkdirSync(join(root, 'public'))
    writeFileSync(join(root, 'public/favicon.svg'), '<svg/>')
    writeFileSync(join(root, 'logo.png'), 'png')
    const logo = await findProjectLogo(root, true)
    expect(logo?.path).toBe('logo.png')
    expect(logo?.src.startsWith('data:image/png;base64,')).toBe(true)
  })

  it('findet Logos in Mono-Repos und folgt keinem Symlink hinaus', async () => {
    const outside = dir()
    writeFileSync(join(outside, 'secret.svg'), '<svg/>')
    const root = dir()
    symlinkSync(join(outside, 'secret.svg'), join(root, 'logo.svg'))
    mkdirSync(join(root, 'apps/web/public'), { recursive: true })
    writeFileSync(join(root, 'apps/web/public/favicon.svg'), '<svg/>')
    expect((await findProjectLogo(root, true))?.path).toBe('apps/web/public/favicon.svg')
  })

  it('nimmt die selbst gewählte Datei, auch mit absolutem Pfad', async () => {
    const root = dir()
    writeFileSync(join(root, 'logo.png'), 'png')
    mkdirSync(join(root, 'apps/web'), { recursive: true })
    writeFileSync(join(root, 'apps/web/icon.JPG'), 'jpg')
    const logo = await projectLogo(root, 'apps/web/icon.JPG', true)
    expect(logo?.path).toBe('apps/web/icon.JPG')
    expect(logo?.src.startsWith('data:image/jpeg;base64,')).toBe(true)
    const abs = join(root, 'apps/web/icon.JPG')
    expect((await projectLogo(root, abs, true))?.path).toBe(abs)
  })

  it('gewählte Datei fehlt, ist kein Bild oder liegt außerhalb: automatisch gefundenes Logo', async () => {
    const outside = dir()
    writeFileSync(join(outside, 'x.png'), 'png')
    const root = dir()
    writeFileSync(join(root, 'logo.png'), 'png')
    writeFileSync(join(root, 'notes.txt'), 'text')
    symlinkSync(join(outside, 'x.png'), join(root, 'link.png'))
    for (const path of ['weg.png', 'notes.txt', 'link.png', join(outside, 'x.png'), '../x.png', ''])
      expect((await projectLogo(root, path, true))?.path).toBe('logo.png')
  })

  it('ohne Logo: null', async () => {
    expect(await findProjectLogo(dir(), true)).toBeNull()
  })
})
