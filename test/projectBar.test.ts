import { describe, expect, it } from 'vitest'
import { fitCount, moveKey, normalizeProjectBar, orderKeys } from '../src/shared/projectBar'

const KEYS = ['calendar', 'report', 'db', 'ci', 'settings']

describe('Einträge am Projekt', () => {
  it('Einstellungen: Standard, früherer Schalter, Unsinn', () => {
    const std = { layout: 'row', count: true, order: [], hidden: [] }
    expect(normalizeProjectBar(undefined)).toEqual(std)
    expect(normalizeProjectBar(true)).toEqual(std)
    expect(normalizeProjectBar(false)).toEqual({ ...std, layout: 'menu' })
    expect(
      normalizeProjectBar({ layout: 'x', count: false, order: ['a', 1, 'a', '', 'b'], hidden: ['c', null] }),
    ).toEqual({
      layout: 'row',
      count: false,
      order: ['a', 'b'],
      hidden: ['c'],
    })
  })

  it('ohne eigene Reihenfolge gilt der Standard', () => {
    expect(orderKeys([], KEYS)).toEqual(KEYS)
  })

  it('verschiebt vor und hinter ein Ziel', () => {
    expect(moveKey([], KEYS, 'settings', 'calendar', 'before')[0]).toBe('settings')
    expect(moveKey([], KEYS, 'calendar', 'db', 'after')).toEqual([
      'report',
      'db',
      'calendar',
      'ci',
      'settings',
    ])
    expect(moveKey([], KEYS, 'db', 'db', 'after')).toEqual(KEYS)
  })

  it('merkt sich Einträge, die dieses Projekt nicht hat, und ordnet neue ein', () => {
    const order = ['settings', 'ci', 'calendar', 'report', 'db']
    const without = KEYS.filter((k) => k !== 'ci')
    expect(orderKeys(order, without)).toEqual(['settings', 'calendar', 'report', 'db'])
    expect(moveKey(order, without, 'db', 'settings', 'before')).toContain('ci')
    expect(orderKeys(['settings', 'report', 'calendar'], KEYS)).toEqual([
      'settings',
      'report',
      'db',
      'ci',
      'calendar',
    ])
  })

  it('Platz: alle oder einer weniger für „⋯“', () => {
    expect(fitCount(5, 140, 28)).toBe(5)
    expect(fitCount(5, 139, 28)).toBe(3)
    expect(fitCount(5, 28, 28)).toBe(0)
    expect(fitCount(5, 0, 28)).toBe(0)
  })
})
