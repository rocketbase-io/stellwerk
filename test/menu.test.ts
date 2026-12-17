import { describe, expect, it } from 'vitest'
import { acceleratorLabel, tidyMenu, type MenuItem } from '../src/shared/menu'
import { pathFrom } from '../src/main/git/run'

const sep = { separator: true } as const

describe('Kontextmenüs', () => {
  it('räumt Trennlinien und leere Untermenüs auf, graut Untermenüs ohne Wählbares aus', () => {
    const items: MenuItem[] = [
      sep,
      { id: 'a', label: 'A' },
      sep,
      sep,
      { id: 'leer', label: 'Leer', submenu: [sep] },
      { id: 'grau', label: 'Grau', submenu: [{ id: 'x', label: 'X', enabled: false }] },
      sep,
    ]
    expect(tidyMenu(items)).toEqual([
      { id: 'a', label: 'A' },
      sep,
      { id: 'grau', label: 'Grau', enabled: false, submenu: [{ id: 'x', label: 'X', enabled: false }] },
    ])
  })

  it('Tastenkürzel wie in macOS, sonst ausgeschrieben', () => {
    expect(acceleratorLabel('CmdOrCtrl+Shift+F', true)).toBe('⇧⌘F')
    expect(acceleratorLabel('Alt+CmdOrCtrl+K', true)).toBe('⌥⌘K')
    expect(acceleratorLabel('Ctrl+Alt+H', true)).toBe('⌃⌥H')
    expect(acceleratorLabel('Alt+Enter', true)).toBe('⌥↩')
    expect(acceleratorLabel('F12', true)).toBe('F12')
    expect(acceleratorLabel('CmdOrCtrl+W', false)).toBe('Ctrl+W')
  })
})

it('PATH aus der Ausgabe der Shell, auch wenn ihre Startdateien etwas schreiben', () => {
  expect(pathFrom('Now using node v24\n__STELLWERK_PATH__/a:/b__STELLWERK_PATH__')).toBe('/a:/b')
  expect(pathFrom('nichts')).toBeNull()
})
