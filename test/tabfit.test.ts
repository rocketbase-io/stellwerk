import { describe, expect, it } from 'vitest'
import { isImagePath } from '../src/shared/images'
import { fitTabs } from '../src/renderer/src/tabFit'

describe('Reiter im Umschalter', () => {
  const w = { core: [100, 80, 60], extra: [110, 90, 80, 80], more: 70 }

  it('zeigt alle, solange der Platz reicht (Spalten so breit wie die breiteste)', () => {
    expect(fitTabs(w, 770)).toEqual([0, 1, 2, 3])
    expect(fitTabs(w, 769)).toEqual([0, 1])
  })

  it('braucht neben „Mehr“ Platz für dessen Knopf', () => {
    expect(fitTabs(w, 660)).toEqual([0, 1])
    expect(fitTabs(w, 659)).toEqual([0])
    expect(fitTabs(w, 400)).toEqual([])
  })

  it('gibt der offenen Ansicht den letzten Platz', () => {
    expect(fitTabs(w, 660, 3)).toEqual([0, 3])
    expect(fitTabs(w, 660, 1)).toEqual([0, 1])
    expect(fitTabs(w, 550, 3)).toEqual([3])
  })

  it('ohne Plugins: nichts', () => {
    expect(fitTabs({ ...w, extra: [] }, 10)).toEqual([])
  })
})

it('erkennt Bilddateien an der Endung', () => {
  expect(['a/b.PNG', 'x.webp', 'fav.ico'].every(isImagePath)).toBe(true)
  expect(['png', 'a.png/b', 'a.ts', 'constructor', 'x.constructor'].some(isImagePath)).toBe(false)
})
