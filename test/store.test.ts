import { describe, expect, it } from 'vitest'
import { DEFAULT_STORE, normalizeStore, pruneStore } from '../src/main/store'
import { resumeCommand, shQuote } from '../src/main/pty/env'
import { paletteOf } from '../src/shared/types'

describe('normalizeStore', () => {
  it('liefert Standardwerte für Unbrauchbares', () => {
    expect(normalizeStore(null)).toEqual(DEFAULT_STORE)
    expect(normalizeStore('x')).toEqual(DEFAULT_STORE)
  })

  it('neue Installation: Classic mit Auswahl, bestehende Daten behalten ihren Stil', () => {
    expect(normalizeStore(null)).toMatchObject({ look: 'app-classic', lookChosen: false })
    expect(normalizeStore({})).toMatchObject({ look: 'app-classic', lookChosen: true })
    expect(normalizeStore({ lookChosen: false })).toMatchObject({ lookChosen: false })
    // Eine früher gewählte Akzentfarbe wird ignoriert – Farben sind fest.
    const s = normalizeStore({ look: 'app-web', accent: 'pink' })
    expect(s).toMatchObject({ look: 'app-web' })
    expect(s).not.toHaveProperty('accent')
    expect(normalizeStore({ look: 'gibt-es-nicht' })).toMatchObject({ look: 'app-classic' })
    expect(normalizeStore({ look: 'terminal' })).toMatchObject({ look: 'app-classic' })
    expect(normalizeStore({ look: 'app' })).toMatchObject({ look: 'app-classic' })
    expect(normalizeStore({ look: 'app-native' })).toMatchObject({ look: 'app-classic' })
    // Modern heißt jetzt IDE.
    expect(normalizeStore({ look: 'terminal-blocks' })).toMatchObject({ look: 'app-ide' })
    expect(normalizeStore({ look: 'terminal-modern' })).toMatchObject({ look: 'app-ide' })
  })

  it('Farbschema je Stil: ohne Wahl IDE grau, Classic und Web-App blau', () => {
    const none = normalizeStore({}).darkPalette
    expect(none).toEqual({})
    expect(paletteOf(none, 'app-ide')).toBe('ide')
    expect(paletteOf(none, 'app-classic')).toBe('blue')
    expect(paletteOf(none, 'app-web')).toBe('blue')
    const chosen = normalizeStore({ darkPalette: { 'app-classic': 'ide', 'app-web': 'pink', weg: 'blue' } })
    expect(chosen.darkPalette).toEqual({ 'app-classic': 'ide' })
    expect(paletteOf(chosen.darkPalette, 'app-classic')).toBe('ide')
    // Früher ein einzelner Wert, der nur im Stil IDE galt.
    expect(normalizeStore({ darkPalette: 'blue' }).darkPalette).toEqual({ 'app-ide': 'blue' })
    expect(normalizeStore({ darkPalette: 'pink' }).darkPalette).toEqual({})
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
      { id: 'a', cwd: '/p', customName: null, groupId: null, sectionId: null, sessionId: 's' },
      { id: 'c', cwd: '/q', customName: 'X', groupId: null, sectionId: null, sessionId: null },
    ])
    expect(s.sidebarWidth).toBe(520)
    expect(s.sessionNames).toEqual({ s: 'Name' })
    expect(s.history).toEqual([
      { sessionId: 's2', cwd: '/r', name: null, title: null, branch: null, closedAt: 5 },
    ])
    expect(s.window).toEqual({ width: 800, height: 600, x: 10, y: undefined })
  })
})

describe('Zeiterfassung im Store', () => {
  it('übernimmt gültige Spans, verwirft kaputte, Beschreibung als Standard leer', () => {
    const s = normalizeStore({
      groups: [{ id: 'g', name: 'G', cwd: '/p' }],
      sessionSpans: [
        { sessionId: 's', groupId: 'g', from: 1, to: 5 },
        { sessionId: 's', groupId: 'g', from: 9, to: 2 },
        { sessionId: 's' },
      ],
    })
    expect(s.groups[0].description).toBe('')
    expect(s.sessionSpans).toEqual([{ sessionId: 's', groupId: 'g', from: 1, to: 5 }])
    expect(s.timeSummaries).toBe(true)
  })

  it('Erscheinungsbild: Standard System, nur bekannte Werte', () => {
    expect(normalizeStore({}).appearance).toBe('dark')
    expect(normalizeStore(null).appearance).toBe('dark')
    expect(normalizeStore({ appearance: 'light' }).appearance).toBe('light')
    expect(normalizeStore({ appearance: 'system' }).appearance).toBe('system')
    expect(normalizeStore({ appearance: 'pink' }).appearance).toBe('dark')
  })
})

describe('Gruppen und Aufräumen', () => {
  it('übernimmt Gruppen und verwirft kaputte oder doppelte', () => {
    const s = normalizeStore({
      groups: [
        { id: 'g1', name: 'Projekt', cwd: '/p', collapsed: true },
        { id: 'g1', name: 'Doppelt', cwd: '/x' },
        { id: 'g2', name: 'Ohne Ordner' },
        'kaputt',
      ],
    })
    expect(s.groups).toEqual([
      {
        id: 'g1',
        name: 'Projekt',
        cwd: '/p',
        collapsed: true,
        description: '',
        sections: [],
        color: s.groups[0].color,
        mark: 'logo',
        emoji: '',
        initials: '',
      },
    ])
  })

  it('löst Verweise auf gelöschte Gruppen beim Laden', () => {
    const s = normalizeStore({
      groups: [{ id: 'g1', name: 'P', cwd: '/p' }],
      tabs: [
        { id: 'a', cwd: '/p', groupId: 'g1' },
        { id: 'b', cwd: '/p', groupId: 'weg' },
      ],
    })
    expect(s.tabs.map((t) => t.groupId)).toEqual(['g1', null])
  })

  it('übernimmt Untergruppen und löst Verweise auf fehlende', () => {
    const s = normalizeStore({
      groups: [
        {
          id: 'g1',
          name: 'P',
          cwd: '/p',
          sections: [{ id: 's1', name: 'Server', collapsed: true }, { id: 's1' }],
        },
        { id: 'g2', name: 'Q', cwd: '/q' },
      ],
      tabs: [
        { id: 'a', cwd: '/p', groupId: 'g1', sectionId: 's1' },
        { id: 'b', cwd: '/p', groupId: 'g1', sectionId: 'weg' },
        { id: 'c', cwd: '/q', groupId: 'g2', sectionId: 's1' },
      ],
    })
    expect(s.groups[0].sections).toEqual([{ id: 's1', name: 'Server', collapsed: true }])
    expect(s.groups[1].sections).toEqual([])
    expect(s.tabs.map((t) => t.sectionId)).toEqual(['s1', null, null])
  })

  it('entfernt Session-Namen ohne offenen Tab oder Verlaufseintrag', () => {
    const s = normalizeStore({
      tabs: [{ id: 'a', cwd: '/p', sessionId: 'offen' }],
      history: [{ sessionId: 'verlauf', cwd: '/p' }],
      sessionNames: { offen: 'A', verlauf: 'B', alt: 'C' },
      activeTabId: 'gibts-nicht',
    })
    expect(s.sessionNames).toEqual({ offen: 'A', verlauf: 'B' })
    expect(s.activeTabId).toBe('a')
  })

  it('räumt nach dem Löschen einer Gruppe und von Tabs auf', () => {
    const d = normalizeStore({
      groups: [{ id: 'g1', name: 'P', cwd: '/p' }],
      tabs: [{ id: 'a', cwd: '/p', groupId: 'g1', sessionId: 's1' }],
      sessionNames: { s1: 'Name' },
    })
    d.groups = []
    pruneStore(d)
    expect(d.tabs[0].groupId).toBeNull()
    d.tabs = []
    pruneStore(d)
    expect(d.sessionNames).toEqual({})
    expect(d.activeTabId).toBeNull()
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
