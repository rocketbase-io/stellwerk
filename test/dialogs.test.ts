import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import type { AskOptions, DialogRequest } from '../src/shared/dialogs'
import { Dialogs } from '../src/main/dialogs'
import { browseCreate, browseDir, browseStart, expandPath, projectKind } from '../src/main/files/browse'
import { matchEntries, parentQuery, splitQuery, tilde } from '../src/renderer/src/dialogs/paths'

const ask: AskOptions = {
  kind: 'warning',
  message: 'Löschen?',
  buttons: [
    { id: 'cancel', label: 'Abbrechen' },
    { id: 'ok', label: 'Löschen', role: 'danger' },
  ],
  cancel: 'cancel',
}

function setup(open = true) {
  const sent: DialogRequest[] = []
  const closed: number[] = []
  const nativeAsk = vi.fn(async () => 'ok')
  const nativeFolder = vi.fn(async () => '/nativ')
  const d = new Dialogs({
    open: (r) => {
      if (open) sent.push(r)
      return open
    },
    close: (id) => closed.push(id),
    nativeAsk,
    nativeFolder,
    nativeMenu: async () => null,
  })
  return { d, sent, closed, nativeAsk, nativeFolder }
}

describe('Rückfragen im Fenster', () => {
  it('liefert den gewählten Knopf, Unbekanntes gilt als abgebrochen', async () => {
    const { d, sent, nativeAsk } = setup()
    const a = d.ask(ask)
    d.shown(sent[0].id)
    d.done(sent[0].id, 'ok')
    expect(await a).toBe('ok')
    const b = d.ask(ask)
    d.done(sent[1].id, { böse: true })
    expect(await b).toBe('cancel')
    expect(nativeAsk).not.toHaveBeenCalled()
  })

  it('ohne Fenster oder ohne Antwort des Renderers kommt der Systemdialog', async () => {
    const none = setup(false)
    expect(await none.d.ask(ask)).toBe('ok')
    vi.useFakeTimers()
    const { d, sent, closed, nativeFolder } = setup()
    const p = d.folder({ title: 'x', ok: 'ok', start: null })
    await vi.advanceTimersByTimeAsync(1600)
    expect(await p).toBe('/nativ')
    expect(closed).toEqual([sent[0].id])
    // Wird der Dialog angezeigt, darf die Antwort beliebig lange dauern.
    const q = d.folder({ title: 'x', ok: 'ok', start: null })
    d.shown(sent[1].id)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(d.isPicking(sent[1].id)).toBe(true)
    d.done(sent[1].id, '/a')
    expect(await q).toBe('/a')
    expect(d.isPicking(sent[1].id)).toBe(false)
    expect(nativeFolder).toHaveBeenCalledTimes(1)
    vi.useRealTimers()
  })

  it('verschwindet das Fenster, ist die Antwort „Abbrechen“', async () => {
    const { d, sent } = setup()
    const a = d.ask(ask)
    const f = d.folder({ title: 'x', ok: 'ok', start: null })
    d.shown(sent[0].id)
    d.abort()
    expect(await a).toBe('cancel')
    expect(await f).toBeNull()
  })
})

describe('Ordnerauswahl', () => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'sw-home-')))
  const dev = join(home, 'dev')
  for (const p of ['dev/nova/.git', 'dev/alt', 'dev/.versteckt', 'dev/web', 'Documents/geheim/.git'])
    mkdirSync(join(home, p), { recursive: true })
  writeFileSync(join(dev, 'web/package.json'), '{}')
  writeFileSync(join(dev, 'datei.txt'), '')

  it('listet Ordner mit erkannter Projektart, versteckte nur auf Wunsch', async () => {
    const l = await browseDir('~/dev', false, home)
    expect(l).toMatchObject({ path: dev, parent: home, error: null })
    expect(l.entries.map((e) => [e.name, e.project])).toEqual([
      ['alt', null],
      ['nova', 'git'],
      ['web', 'node'],
    ])
    expect((await browseDir('~/dev', true, home)).entries.map((e) => e.name)).toContain('.versteckt')
    expect((await browseDir('~/weg', false, home)).error).toBe('missing')
  })

  it('schlägt Nachbarn offener Projekte vor, schon offene zuletzt', async () => {
    const s = await browseStart([join(dev, 'nova')], [], home)
    expect(s.places).toEqual([dev])
    expect(s.suggestions.map((e) => [e.name, e.open])).toEqual([
      ['web', false],
      ['nova', true],
    ])
  })

  it('schaut für Vorschläge nie ins Home selbst oder in geschützte Ordner', async () => {
    // Das Home selbst gilt überall als zu breit.
    const own = await browseStart([join(home, 'dev')], [], home)
    expect(own.places).toEqual([])
    expect(own.suggestions).toEqual([])
    // Geschützte Ordner kennen nur macOS und Linux; unter Windows liegen Projekte oft unter Dokumente.
    const s = await browseStart([join(home, 'dev'), join(home, 'Documents/geheim')], [], home)
    const guarded = process.platform !== 'win32'
    expect(s.places).toEqual(guarded ? [] : [join(home, 'Documents')])
    expect(s.suggestions.map((e) => e.name)).toEqual(guarded ? [] : ['geheim'])
  })

  it('legt nur einzelne Ordner an', async () => {
    expect(await browseCreate('~/dev', ' neu ', home)).toBe(join(dev, 'neu'))
    await expect(browseCreate('~/dev', '../x', home)).rejects.toThrow()
    await expect(browseCreate('~/dev', 'neu', home)).rejects.toThrow()
    await expect(browseCreate('relativ', 'x', home)).rejects.toThrow()
  })

  it('Pfade', () => {
    // Mit Plattform: unter Windows hinge sonst das Laufwerk des Prozesses davor (`D:\\h`).
    expect(expandPath('~', '/h', 'darwin')).toBe('/h')
    expect(expandPath('a/b', '/h', 'darwin')).toBeNull()
    expect(expandPath('~', 'C:\\Users\\h', 'win32')).toBe('C:\\Users\\h')
    expect(expandPath('a\\b', 'C:\\Users\\h', 'win32')).toBeNull()
    expect(projectKind(['.git', 'pom.xml'])).toBe('java')
    expect(splitQuery('~/a/ne', 'darwin')).toEqual({ dir: '~/a/', filter: 'ne' })
    expect(parentQuery('~/a/b/', 'darwin')).toBe('~/a/')
    expect(parentQuery('/', 'darwin')).toBe('/')
    expect(tilde('/h/a', '/h')).toBe('~/a')
    expect(tilde('/hx', '/h')).toBe('/hx')
  })

  it('Wortanfang vor Treffer im Namen vor Treffer im Pfad', () => {
    const e = (name: string, path = `/p/${name}`): { name: string; path: string } => ({ name, path })
    const list = [e('x', '/nova/x'), e('supernova'), e('nova')]
    expect(matchEntries(list, 'nova').map((x) => x.name)).toEqual(['nova', 'supernova', 'x'])
    expect(matchEntries(list, '')).toBe(list)
  })
})
