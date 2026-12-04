import { describe, expect, it } from 'vitest'
import { DEFAULT_STORE, normalizeStore } from '../src/main/store'
import { resumeCommand, shQuote } from '../src/main/pty/env'

describe('normalizeStore', () => {
  it('liefert Standardwerte für Unbrauchbares', () => {
    expect(normalizeStore(null)).toEqual(DEFAULT_STORE)
    expect(normalizeStore('x')).toEqual(DEFAULT_STORE)
  })

  it('übernimmt gültige Tabs und verwirft kaputte', () => {
    const s = normalizeStore({
      tabs: [
        { id: 'a', cwd: '/p', sessionId: 's' },
        { id: 'b' },
        null,
        { id: 'c', cwd: '/q', customName: 'X' },
      ],
      activeTabId: 'a',
      sidebarWidth: 9999,
      sessionNames: { s: 'Name', t: 3 },
      history: [{ sessionId: 's2', cwd: '/r', closedAt: 5 }, { cwd: '/x' }],
      window: { width: 800, height: 600, x: 10 },
    })
    expect(s.tabs).toEqual([
      { id: 'a', cwd: '/p', customName: null, sessionId: 's' },
      { id: 'c', cwd: '/q', customName: 'X', sessionId: null },
    ])
    expect(s.sidebarWidth).toBe(520)
    expect(s.sessionNames).toEqual({ s: 'Name' })
    expect(s.history).toEqual([
      { sessionId: 's2', cwd: '/r', name: null, title: null, branch: null, closedAt: 5 },
    ])
    expect(s.window).toEqual({ width: 800, height: 600, x: 10, y: undefined })
  })
})

describe('Shell-Befehle', () => {
  it('quotet sicher', () => {
    expect(shQuote('abc-123')).toBe('abc-123')
    expect(shQuote("Philipp's Test")).toBe(`'Philipp'\\''s Test'`)
    expect(shQuote('$(rm -rf /)')).toBe(`'$(rm -rf /)'`)
  })
  it('baut den Resume-Befehl', () => {
    expect(resumeCommand('abc', null)).toBe('claude --resume abc')
    expect(resumeCommand('abc', 'Mein Tab')).toBe(`claude --resume abc --name 'Mein Tab'`)
  })
})
