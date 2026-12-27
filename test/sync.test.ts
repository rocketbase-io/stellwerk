import { randomBytes, randomUUID } from 'node:crypto'
import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { cleanServer, type SyncLocal, type SyncState } from '@shared/sync'
import type { TabGroup } from '@shared/types'
import type { SessionFile } from '../src/main/claude/sessionFiles'
import { normalizeStore, type StoreData, type StoredTab } from '../src/main/store'
import { SyncError } from '../src/main/sync/client'
import { decodeCode, encodeCode, syncKeys } from '../src/main/sync/crypto'
import {
  localPath,
  merge,
  mergeOrder,
  parseWorkspace,
  shareFolder,
  sharePath,
  tabFolder,
} from '../src/main/sync/doc'
import { fromBlocks, packFiles, toBlocks, unpackFiles } from '../src/main/sync/sessions'
import { SyncService, type Memory } from '../src/main/sync/SyncService'
import type { SyncedTab } from '../src/main/TabManager'
import { createSyncServer, type SyncOptions } from '../services/sync/server'

let server: Server
let url = ''
let devices: Device[] = []
const listen = async (options: Partial<SyncOptions> = {}): Promise<void> => {
  server = createSyncServer({ file: ':memory:', requestsPerMinute: 10_000, createsPerDay: 100, ...options })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
}
beforeEach(() => listen())
afterEach(async () => {
  for (const d of devices) await d.sync.leave(false)
  devices = []
  server.closeAllConnections()
  await new Promise((r) => server.close(r))
})

let clock = 1_000_000

/** Ein Rechner mit eigenem Home, Ordnern, Sessions und Store; Tabs und Gruppen verhalten sich wie im TabManager. */
class Device {
  data: StoreData = normalizeStore(null)
  folders = new Map<string, string | null>()
  sessions = new Map<string, string>()
  memory: string | null = null
  busyTabs = new Set<string>()
  restarted: string[] = []
  /** Was nach einem Absturz noch auf der Platte steht. */
  disk: string | null = null
  flushFails = false
  blocked = new Set<string>()
  machineId: string | null = 'mac'
  local: SyncLocal = {}
  /** Zeiten: was dieses Gerät veröffentlicht und was es von anderen bekam (Gerät → Teil → Inhalt). */
  times: Record<string, string> = {}
  timesGot: Record<string, Record<string, string | null>> = {}
  state: SyncState | null = null
  sync: SyncService

  constructor(
    readonly name: string,
    readonly home: string,
  ) {
    this.sync = this.build()
    this.sync.setLocal({})
    devices.push(this)
  }

  private build(): SyncService {
    return new SyncService({
      settings: () => this.data.sync,
      save: (f) => f(this.data.sync),
      keychain: {
        available: async () => true,
        encrypt: async (t) => `zu:${t}`,
        decrypt: async (t) => t.slice(3),
      },
      home: this.home,
      // Die Geräte hier sind Macs und Linux-Rechner (`/Users/a`), gleich auf welchem System der Test läuft.
      platform: 'darwin',
      deviceName: () => this.name,
      data: () => this.data,
      applySettings: (v) => {
        this.data = { ...this.data, ...normalizeStore({ ...this.data, ...v }), tabs: this.data.tabs }
      },
      applyLocal: (v) => Object.assign(this.local, v),
      syncGroup: (id, cwd, p) => {
        const { color, sections, ...rest } = p
        let g = this.data.groups.find((x) => x.id === id)
        if (!g) this.data.groups.push((g = this.group(id, cwd, p.name)))
        Object.assign(g, rest, color ? { color } : {}, {
          sections: sections.map((s) => ({ ...s, collapsed: false })),
        })
      },
      dissolveGroup: (id) => {
        this.data.groups = this.data.groups.filter((g) => g.id !== id)
        for (const t of this.data.tabs) if (t.groupId === id) t.groupId = null
      },
      orderGroups: (ids) => this.data.groups.sort((a, b) => ids.indexOf(a.id) - ids.indexOf(b.id)),
      takeTabs: (next, closed, active, idle) => this.take(next, closed, active, idle),
      idleTabs: async () => new Set(this.data.tabs.map((t) => t.id).filter((id) => !this.busyTabs.has(id))),
      isBusy: (id) => this.blocked.has(id),
      flushStore: () => {
        if (!this.flushFails) this.disk = JSON.stringify(this.data)
        return !this.flushFails
      },
      machine: async () => this.machineId,
      isFolder: async (p) => p === this.home || this.folders.has(p),
      repoOf: async (p) => this.folders.get(p) ?? null,
      sessionStamp: async (id) => (this.sessions.has(id) ? `${this.sessions.get(id)!.length}` : null),
      exportSession: async (id) => {
        const s = this.sessions.get(id)
        return s === undefined ? null : [{ rel: 'main', data: Buffer.from(s) }]
      },
      importSession: async (id, _cwd, files: SessionFile[]) => {
        const [have, got] = [this.sessions.get(id) ?? '', files[0].data.toString()]
        if (!got.startsWith(have)) return 'exists'
        this.sessions.set(id, got)
        return got === have ? 'ok' : 'updated'
      },
      readMemory: () => (this.memory ? (JSON.parse(this.memory) as Memory) : null),
      writeMemory: (m) => (this.memory = m && JSON.stringify(m)),
      onState: (s) => (this.state = s),
      timeOut: async () =>
        Object.fromEntries(Object.entries(this.times).map(([k, v]) => [k, Buffer.from(v)])),
      timeIn: async (_box, device, name, parts) => {
        const got = (this.timesGot[`${device}/${name}`] ??= {})
        for (const [k, v] of Object.entries(parts)) got[k] = v && v.toString()
      },
      now: () => (clock += 10),
      pollMs: Infinity,
      sessionEveryMs: 0,
      timeEveryMs: 0,
    })
  }

  private take(
    next: SyncedTab[],
    closed: string[],
    active: string | null,
    idle: ReadonlySet<string>,
  ): string[] {
    const kept: string[] = []
    for (const n of next) {
      const old = this.data.tabs.find((t) => t.id === n.id)
      if (old && n.restart) {
        if (!idle.has(n.id)) kept.push(n.id)
        else this.restarted.push(n.id)
      }
      const sessionId = old && (!n.restart || !idle.has(n.id)) ? old.sessionId : n.session
      const tab = { ...this.tab(n.id, n.cwd, n.groupId, sessionId), customName: n.name }
      if (old) Object.assign(old, tab, { cwd: old.cwd })
      else this.data.tabs.push(tab)
    }
    for (const id of closed) {
      if (!idle.has(id)) kept.push(id)
      else this.data.tabs = this.data.tabs.filter((t) => t.id !== id)
    }
    this.data.activeTabId = active
    return kept
  }

  /** Absturz: nichts wird mehr gespeichert, es gilt, was auf der Platte steht. */
  async crash(): Promise<void> {
    const [disk, memory] = [this.disk, this.memory]
    const save = { ...this.data.sync }
    this.sync['client'] = null
    this.data = normalizeStore(disk ? JSON.parse(disk) : null)
    this.data.sync = save
    this.memory = memory
    this.sync = this.build()
    this.sync.setLocal(this.local)
    await this.sync.start()
  }

  /** Beenden und neu starten: alles kommt aus Store und Gemerktem. */
  async restart(): Promise<void> {
    await this.sync.stop()
    this.sync = this.build()
    this.sync.setLocal(this.local)
    await this.sync.start()
  }

  group(id: string, cwd: string, name: string): TabGroup {
    return normalizeStore({ groups: [{ id, cwd, name }] }).groups[0]
  }
  tab(id: string, cwd: string, groupId: string | null, sessionId: string | null = null): StoredTab {
    return { id, cwd, customName: null, groupId, sectionId: null, sessionId, pins: [] }
  }
  project(name: string, dir: string, repo: string | null = `github.com/acme/${name}`): string {
    const cwd = `${this.home}/${dir}`
    const id = randomUUID()
    this.folders.set(cwd, repo)
    this.data.groups.push(this.group(id, cwd, name))
    return id
  }
  open(groupId: string | null, sessionId: string | null = null, sub = ''): string {
    const id = randomUUID()
    const g = this.data.groups.find((x) => x.id === groupId)
    this.data.tabs.push(this.tab(id, (g?.cwd ?? this.home) + sub, groupId, sessionId))
    return id
  }
  names(): string[] {
    return this.data.groups.map((g) => g.name)
  }
}

async function pair(a: Device, b: Device): Promise<void> {
  expect(await a.sync.create(url)).toEqual({ ok: true })
  expect(await b.sync.join((await a.sync.code())!)).toEqual({ ok: true })
}

describe('Schlüssel und Code', () => {
  it('Code überlebt Kopieren mit Zeilenumbruch, Kleinschreibung und eigener Adresse, Tippfehler fallen auf', () => {
    const key = randomBytes(32)
    const code = encodeCode(key, 'https://sync.example.com/stw')
    expect(decodeCode(` ${code.replace('-', '\n').toLowerCase()} `)).toEqual({
      key,
      server: 'https://sync.example.com/stw',
    })
    expect(decodeCode(encodeCode(key, cleanServer('https://sync.stellwerkide.app')!))?.server).toBe(
      'https://sync.stellwerkide.app',
    )
    const wrong = (code[0] === '2' ? '3' : '2') + code.slice(1)
    expect(decodeCode(wrong)).toBeNull()
    expect(decodeCode(code.slice(3))).toBeNull()
    expect(decodeCode('')).toBeNull()
    expect(cleanServer('http://example.com')).toBeNull()
    expect(cleanServer('https://user:pw@example.com')).toBeNull()
  })

  it('Inhalte sind an ihren Platz gebunden', async () => {
    const keys = syncKeys(randomBytes(32))
    const sealed = await keys.seal(Buffer.from('geheim'), 'a')
    expect((await keys.open(sealed, 'a')).toString()).toBe('geheim')
    await expect(keys.open(sealed, 'b')).rejects.toThrow()
    await expect(syncKeys(randomBytes(32)).open(sealed, 'a')).rejects.toThrow()
  })
})

describe('Zusammenführen', () => {
  it('der neuere Eintrag gewinnt, Alter Stand vom Dienst nie, Unbekanntes bleibt', () => {
    const base = { a: { at: 5, value: 1 }, b: { at: 5, value: 1 } }
    const remote = { a: { at: 9, value: 2 }, b: { at: 1, value: 0 }, neu: { at: 3, value: 'x' } }
    expect(merge(base, { a: 1, b: 1 }, remote, 20)).toEqual({ a: remote.a, b: base.b, neu: remote.neu })
    expect(merge(base, { a: 7, b: 1 }, remote, 20).a).toEqual({ at: 20, value: 7 })
    // Uhr geht nach: die eigene Änderung gilt trotzdem.
    expect(merge(base, { a: 7, b: 1 }, remote, 2).a).toEqual({ at: 10, value: 7 })
  })
  it('beim ersten Mal gilt der Briefkasten', () => {
    expect(merge({}, { a: 1, b: 2 }, { a: { at: 3, value: 9 } }, 20)).toEqual({
      a: { at: 3, value: 9 },
      b: { at: 20, value: 2 },
    })
  })
  it('Reihenfolge lässt hier unbekannte Projekte an ihrem Platz', () => {
    expect(mergeOrder(['a', 'x', 'b'], ['a', 'b'])).toEqual(['a', 'x', 'b'])
    expect(mergeOrder(['a', 'x', 'b'], ['b', 'a', 'c'])).toEqual(['b', 'x', 'a', 'c'])
  })
})

describe('Pfade und Prüfung', () => {
  it('rechnet Ordner um und führt nie hinaus', () => {
    // Mit Plattform, damit der Test auf jedem System dasselbe rechnet; Windows-Pfade prüft `windows-claude.test.ts`.
    for (const os of ['darwin', 'linux']) {
      expect(sharePath('/Users/a/dev/x', '/Users/a', os)).toBe('~/dev/x')
      expect(sharePath('/Users/ab', '/Users/a', os)).toBe('/Users/ab')
      expect(localPath('~/dev/x', '/home/b', os)).toBe('/home/b/dev/x')
      expect(localPath('~/../etc', '/home/b', os)).toBeNull()
      expect(shareFolder('/Users/a/dev/x/web', '/Users/a/dev/x', '/Users/a', os)).toEqual({
        cwd: 'web',
        inProject: true,
      })
      expect(shareFolder('/Users/a/y', '/Users/a/x', '/Users/a', os)).toEqual({
        cwd: '~/y',
        inProject: false,
      })
      const tab = { inProject: true, cwd: '../../etc' } as never
      expect(tabFolder(tab, '/p', '/home/b', os)).toBeNull()
    }
  })
  it('nimmt aus dem Briefkasten nur Brauchbares', () => {
    const ws = parseWorkspace({
      device: 'geraet',
      tabs: [
        { id: 'ok', cwd: '', session: '$(rm -rf ~)', sessionName: 'x' },
        { id: '../x', cwd: '' },
        { id: 'ok', cwd: 'doppelt' },
      ],
      sessions: { '../../x': { size: 1, main: ['a'.repeat(32)], side: [] } },
    })
    expect(ws?.tabs.map((t) => [t.id, t.session])).toEqual([['ok', null]])
    expect(ws?.sessions).toEqual({})
  })
})

describe('Sessions in Blöcken', () => {
  it('nur der letzte Block ändert sich, wenn das Transcript wächst', async () => {
    const keys = syncKeys(randomBytes(32))
    const start = randomBytes(5 * 1024 * 1024)
    const side = { rel: 'subagents/a.jsonl', data: Buffer.from('neben') }
    const one = toBlocks([{ rel: 'main', data: start }, side], keys)!
    const files = [{ rel: 'main', data: Buffer.concat([start, Buffer.from('mehr')]) }, side]
    const two = toBlocks(files, keys)!
    expect(two.session.main.slice(0, 2)).toEqual(one.session.main.slice(0, 2))
    expect([...two.blocks.keys()].filter((b) => !one.blocks.has(b))).toHaveLength(1)
    const back = await fromBlocks(two.session, async (id) => two.blocks.get(id)!)
    expect(back.map((f) => [f.rel, f.data.equals(files.find((x) => x.rel === f.rel)!.data)])).toEqual([
      ['main', true],
      ['subagents/a.jsonl', true],
    ])
  })
  it('ein falsches Verzeichnis wirft', () => {
    const packed = packFiles([{ rel: 'a', data: Buffer.from('12345') }])
    expect(() => unpackFiles(packed.subarray(0, -1))).toThrow()
  })
})

describe('Zwei Geräte', () => {
  it('gleiche Projekte bei anderem Benutzer, anderem Ort und Projekte nur auf einer Seite', async () => {
    const [a, b] = [new Device('Büro', '/Users/a'), new Device('Laptop', '/Users/b')]
    a.project('shop', 'dev/shop')
    a.project('api', 'dev/api')
    const fehlt = a.project('intern', 'dev/intern')
    b.project('mein-shop', 'code/laden', 'github.com/acme/shop')
    b.project('privat', 'code/privat')
    // Liegt schon da, ist aber noch kein Projekt: neben den anderen gefunden.
    b.folders.set('/Users/b/code/api', 'github.com/acme/api')
    await pair(a, b)
    expect(b.data.groups.map((g) => [g.name, g.cwd])).toEqual([
      ['shop', '/Users/b/code/laden'],
      ['api', '/Users/b/code/api'],
      ['privat', '/Users/b/code/privat'],
    ])
    expect(b.sync.state().missing).toMatchObject([{ id: fehlt, name: 'intern', path: '~/dev/intern' }])
    await a.sync.run()
    expect(a.names()).toEqual(['shop', 'api', 'intern'])
    expect(a.sync.state().missing.map((m) => m.name)).toEqual(['privat'])

    b.folders.set('/Users/b/woanders', null)
    expect(await b.sync.locate(fehlt, '/Users/b/woanders')).toEqual({ ok: true })
    await b.sync.run()
    expect(b.sync.state().missing).toEqual([])
    expect(b.names()).toEqual(['shop', 'api', 'intern', 'privat'])
    // Ein Ordner mit gleichem Ort, aber anderem Repo ist nicht dasselbe Projekt.
    const c = new Device('Drittes', '/Users/c')
    c.folders.set('/Users/c/dev/shop', 'github.com/fremd/shop')
    await c.sync.join((await a.sync.code())!)
    expect(c.names()).not.toContain('shop')
  })

  it('Einstellungen und Projekte gehen in beide Richtungen, Löschen auch, ohne Hin und Her', async () => {
    const [a, b] = [new Device('A', '/Users/a'), new Device('B', '/Users/b')]
    const shop = a.project('shop', 'dev/shop')
    a.project('api', 'dev/api')
    b.folders.set('/Users/b/dev/shop', 'github.com/acme/shop')
    b.folders.set('/Users/b/dev/api', 'github.com/acme/api')
    a.data.language = 'fr'
    a.sync.setLocal({ 'stellwerk.fontSize': '15' })
    await pair(a, b)
    expect(b.data.language).toBe('fr')
    expect(b.local).toEqual({ 'stellwerk.fontSize': '15' })

    b.data.appearance = 'light'
    b.data.groups[0].description = 'von B'
    b.data.groups.reverse()
    await b.sync.run()
    await a.sync.run()
    expect(a.data.appearance).toBe('light')
    expect(a.data.groups.map((g) => [g.name, g.description])).toEqual([
      ['api', ''],
      ['shop', 'von B'],
    ])
    const version = (JSON.parse(a.memory!) as Memory).version
    for (const d of [a, b, a, b]) await d.sync.run()
    expect((JSON.parse(b.memory!) as Memory).version).toBe(version)

    a.data.groups = a.data.groups.filter((g) => g.id !== shop)
    await a.sync.run()
    await b.sync.run()
    expect(b.names()).toEqual(['api'])
    await a.restart()
    expect(a.names()).toEqual(['api'])
  })

  it('verlorene App-Daten löschen nicht überall die Projekte', async () => {
    const [a, b] = [new Device('A', '/Users/a'), new Device('B', '/Users/b')]
    a.project('shop', 'dev/shop')
    a.project('api', 'dev/api')
    for (const n of ['shop', 'api']) b.folders.set(`/Users/b/dev/${n}`, `github.com/acme/${n}`)
    await pair(a, b)
    b.data.groups = []
    await b.sync.run()
    expect(b.names()).toEqual(['shop', 'api'])
    await a.sync.run()
    expect(a.names()).toEqual(['shop', 'api'])
  })

  it('„Hier weitermachen“ hin und zurück: Tabs, Sessions, Geschlossenes, Laufendes', async () => {
    const [a, b] = [new Device('A', '/Users/a'), new Device('B', '/Users/b')]
    const s1 = randomUUID()
    const shop = a.project('shop', 'dev/shop')
    b.project('shop', 'code/shop')
    a.sessions.set(s1, 'eins\n')
    const t1 = a.open(shop, s1)
    const t2 = a.open(shop, null, '/web')
    const t3 = a.open(null)
    b.folders.set('/Users/b/code/shop/web', null)
    const own = b.open(null)
    await pair(a, b)
    expect(b.state?.active).toEqual({ name: 'A', here: false })
    expect(b.data.tabs.map((t) => t.id)).toEqual([own])

    expect(await b.sync.take()).toEqual({ ok: true, tabs: 3, kept: 0 })
    expect(b.data.tabs.map((t) => [t.id, t.cwd, t.sessionId])).toEqual([
      [own, '/Users/b', null],
      [t1, '/Users/b/code/shop', s1],
      [t2, '/Users/b/code/shop/web', null],
      [t3, '/Users/b', null],
    ])
    expect(b.sessions.get(s1)).toBe('eins\n')
    await a.sync.run()
    expect(a.state?.active).toEqual({ name: 'B', here: false })
    expect(a.data.tabs).toHaveLength(3)

    // Auf B weiterarbeiten: Session wächst, zwei Tabs zu, einer neu; auf A läuft in t3 noch etwas.
    b.sessions.set(s1, 'eins\nzwei\n')
    b.data.tabs = b.data.tabs.filter((t) => t.id !== t2 && t.id !== t3)
    const t4 = b.open(b.data.groups[0].id)
    await b.sync.run()
    a.busyTabs.add(t3)
    expect(await a.sync.take()).toEqual({ ok: true, tabs: 3, kept: 1 })
    expect(a.sessions.get(s1)).toBe('eins\nzwei\n')
    expect(a.restarted).toEqual([t1])
    expect(a.data.tabs.map((t) => t.id).sort()).toEqual([t1, t3, t4, own].sort())
  })

  it('weicht eine Session ab, bleibt hier alles, wie es ist', async () => {
    const [a, b] = [new Device('A', '/Users/a'), new Device('B', '/Users/b')]
    const s = randomUUID()
    const shop = a.project('shop', 'dev/shop')
    b.project('shop', 'dev/shop')
    a.sessions.set(s, 'eins\n')
    a.open(shop, s)
    await pair(a, b)
    await b.sync.take()
    b.sessions.set(s, 'eins\nB\n')
    await b.sync.run()
    a.sessions.set(s, 'eins\nA\n')
    await a.sync.take()
    expect(a.sessions.get(s)).toBe('eins\nA\n')
    expect(a.restarted).toEqual([])
    expect(b.sessions.get(s)).toBe('eins\nB\n')
  })

  it('Tabs ohne Ordner und Sessions ohne Datei gehen auf dem Rückweg nicht verloren', async () => {
    const [a, b] = [new Device('A', '/Users/a'), new Device('B', '/Users/b')]
    const [s1, s2] = [randomUUID(), randomUUID()]
    const fehlt = a.project('fehlt', 'dev/fehlt')
    const shop = a.project('shop', 'dev/shop')
    b.project('shop', 'dev/shop')
    a.sessions.set(s1, 'x\n')
    const t1 = a.open(fehlt, s1)
    const t2 = a.open(shop, s2) // Transcript gibt es nirgends
    await pair(a, b)
    expect(await b.sync.take()).toMatchObject({ ok: true, tabs: 1 })
    expect(b.data.tabs.map((t) => [t.id, t.sessionId])).toEqual([[t2, null]])
    await b.restart()
    expect(await a.sync.take()).toMatchObject({ ok: true, tabs: 2, kept: 0 })
    expect(a.data.tabs.map((t) => [t.id, t.sessionId])).toEqual([
      [t1, s1],
      [t2, s2],
    ])
    // Wieder auf B, und jetzt wird der Ordner gewählt: der Tab kommt nach.
    await b.sync.take()
    b.folders.set('/Users/b/hier', null)
    await b.sync.locate(fehlt, '/Users/b/hier')
    expect(b.data.tabs.find((t) => t.id === t1)).toMatchObject({ cwd: '/Users/b/hier', sessionId: s1 })
  })

  it('räumt alte Blöcke auf und lädt verschwundene neu hoch', async () => {
    const a = new Device('A', '/Users/a')
    const s = randomUUID()
    a.sessions.set(s, 'eins\n')
    a.open(null, s)
    await a.sync.create(url)
    const code = decodeCode((await a.sync.code())!)!
    const keys = syncKeys(code.key)
    const call = async (path: string, method = 'GET'): Promise<Response> =>
      fetch(`${url}/v1/box/${keys.box}${path}`, {
        method,
        headers: { Authorization: `Bearer ${keys.token}` },
      })
    const blobs = async (): Promise<string[]> => (await (await call('/blobs')).json()) as string[]
    const [first] = await blobs()
    expect(Buffer.from(await (await call(`/blob/${first}`)).arrayBuffer()).includes('eins')).toBe(false)
    a.sessions.set(s, 'eins\nzwei\n')
    await a.sync.run()
    const now = await blobs()
    expect(now).toHaveLength(1)
    expect(now).not.toContain(first)
    await call(`/blob/${now[0]}`, 'DELETE')
    await a.restart()
    expect(await blobs()).toEqual(now)
  })

  it('Zeiten jedes Geräts kommen bei den anderen an, Geändertes ersetzt, Entferntes verschwindet', async () => {
    const a = new Device('A', '/Users/a')
    const b = new Device('B', '/Users/b')
    a.times = { '2026-11': 'november', '2026-12': 'dezember' }
    await pair(a, b)
    await a.sync.run()
    await b.sync.run()
    const fromA = `${a.data.sync.deviceId}/A`
    expect(b.timesGot[fromA]).toEqual({ '2026-11': 'november', '2026-12': 'dezember' })
    expect(a.timesGot).toEqual({})

    b.times = { edits: 'geändert' }
    a.times = { '2026-12': 'dezember, länger' }
    await b.sync.run()
    await a.sync.run()
    await b.sync.run()
    expect(a.timesGot[`${b.data.sync.deviceId}/B`]).toEqual({ edits: 'geändert' })
    expect(b.timesGot[fromA]).toEqual({ '2026-11': null, '2026-12': 'dezember, länger' })

    // Nichts Neues: kein Teil wird noch einmal geholt.
    b.timesGot = {}
    await a.sync.run()
    await b.sync.run()
    expect(b.timesGot).toEqual({})
  })

  it('Zeiten überstehen das Aufräumen der Session-Blöcke und kommen wieder, wenn sie im Briefkasten fehlen', async () => {
    const a = new Device('A', '/Users/a')
    const b = new Device('B', '/Users/b')
    const s = randomUUID()
    a.sessions.set(s, 'eins\n')
    a.open(null, s)
    b.times = { '2026-12': 'von b' }
    await pair(a, b)
    await b.sync.run()
    const keys = syncKeys(decodeCode((await a.sync.code())!)!.key)
    const call = async (path: string, method = 'GET'): Promise<Response> =>
      fetch(`${url}/v1/box/${keys.box}${path}`, {
        method,
        headers: { Authorization: `Bearer ${keys.token}` },
      })
    const blobs = async (): Promise<string[]> => (await (await call('/blobs')).json()) as string[]
    const time = keys.blobId(Buffer.from('von b'))
    expect(await blobs()).toContain(time)

    // Das aktive Gerät lädt eine gewachsene Session hoch und räumt dabei auf.
    a.sessions.set(s, 'eins\nzwei\n')
    await a.sync.run()
    await a.sync.run()
    expect(await blobs()).toContain(time)
    expect(a.timesGot[`${b.data.sync.deviceId}/B`]).toEqual({ '2026-12': 'von b' })

    // Ein älteres stellwerk hätte den Block gelöscht: nach dem Neustart liegt er wieder da.
    await call(`/blob/${time}`, 'DELETE')
    await b.restart()
    expect(await blobs()).toContain(time)

    // Der eigene abgelöste Block geht gleich mit weg.
    b.times = { '2026-12': 'von b, neuer' }
    await b.sync.run()
    expect(await blobs()).not.toContain(time)
    expect(await blobs()).toContain(keys.blobId(Buffer.from('von b, neuer')))
  })

  it('ein Absturz gleich nach dem Abgleich löscht nirgends ein Projekt', async () => {
    const [a, b] = [new Device('A', '/Users/a'), new Device('B', '/Users/b')]
    await pair(a, b)
    a.project('api', 'dev/api')
    b.folders.set('/Users/b/dev/api', 'github.com/acme/api')
    a.data.appearance = 'light'
    await a.sync.run()
    b.flushFails = true
    await b.sync.run()
    expect(b.names()).toEqual(['api'])
    b.flushFails = false
    await b.crash()
    await a.sync.run()
    expect(a.names()).toEqual(['api'])
    expect([a.data.appearance, b.data.appearance]).toEqual(['light', 'light'])
  })

  it('geht die Antwort auf den Anspruch verloren, kommen die Tabs trotzdem', async () => {
    for (const how of ['nochmal', 'von selbst', 'absturz']) {
      const [a, b] = [new Device('A', '/Users/a'), new Device('B', '/Users/b')]
      const t1 = a.open(null)
      await pair(a, b)
      const client = b.sync['client']!
      const write = client.write.bind(client)
      let lost = false
      client.write = async (data, version) => {
        const r = await write(data, version)
        if (lost) return r
        lost = true
        throw new SyncError('offline')
      }
      expect(await b.sync.take(), how).toMatchObject({ ok: false })
      if (how === 'nochmal') expect(await b.sync.take()).toMatchObject({ ok: true, tabs: 1 })
      else if (how === 'absturz') await b.crash()
      else await b.sync.run()
      expect(b.data.tabs.map((t) => t.id)).toContain(t1)
      await a.sync.run()
      await a.sync.take()
      expect(a.data.tabs.map((t) => t.id)).toContain(t1)
    }
  })

  it('arbeitet das andere Gerät beim Wechsel weiter, startet die Session trotzdem neu', async () => {
    const [a, b] = [new Device('A', '/Users/a'), new Device('B', '/Users/b')]
    const s = randomUUID()
    a.sessions.set(s, 'eins\n')
    const t1 = a.open(null, s)
    await pair(a, b)
    await b.sync.take()
    b.sessions.set(s, 'eins\nzwei\n')
    await b.sync.run()
    // Während A übernimmt, schreibt B noch einmal – samt neuem letzten Block, der alte ist dann weg.
    const client = a.sync['client']!
    const read = client.readBlob.bind(client)
    let once = true
    client.readBlob = async (id) => {
      if (once) {
        once = false
        b.sessions.set(s, 'eins\nzwei\ndrei\n')
        await b.sync.run()
      }
      return read(id)
    }
    expect(await a.sync.take()).toEqual({ ok: true, tabs: 1, kept: 0 })
    expect(a.sessions.get(s)).toBe('eins\nzwei\ndrei\n')
    expect(a.restarted).toEqual([t1])
    // Was A danach nennt, gibt es auch: B kann sofort zurück.
    await b.sync.run()
    expect(await b.sync.take()).toMatchObject({ ok: true, tabs: 1 })
  })

  it('rührt Transcript und Terminal nicht an, solange in dem Tab etwas läuft', async () => {
    const [a, b] = [new Device('A', '/Users/a'), new Device('B', '/Users/b')]
    const s = randomUUID()
    a.sessions.set(s, 'eins\n')
    a.busyTabs.add(a.open(null, s))
    await pair(a, b)
    await b.sync.take()
    b.sessions.set(s, 'eins\nzwei\n')
    await b.sync.run()
    expect(await a.sync.take()).toEqual({ ok: true, tabs: 1, kept: 1 })
    expect([a.sessions.get(s), a.restarted]).toEqual(['eins\n', []])
  })

  it('fehlende Blöcke verhindern den Wechsel nicht', async () => {
    const [a, b] = [new Device('A', '/Users/a'), new Device('B', '/Users/b')]
    const s = randomUUID()
    a.sessions.set(s, 'eins\n')
    const t1 = a.open(null, s)
    const t2 = a.open(null)
    await pair(a, b)
    const client = a.sync['client']!
    for (const id of await client.blobs()) await client.deleteBlob(id)
    expect(await b.sync.take()).toMatchObject({ ok: true, tabs: 2 })
    expect(b.data.tabs.map((t) => [t.id, t.sessionId])).toEqual([
      [t1, null],
      [t2, null],
    ])
    await a.sync.take()
    expect(a.data.tabs.find((t) => t.id === t1)?.sessionId).toBe(s)
  })

  it('Löschen während eines Abgleichs gilt', async () => {
    const [a, b] = [new Device('A', '/Users/a'), new Device('B', '/Users/b')]
    const shop = a.project('shop', 'dev/shop')
    b.folders.set('/Users/b/dev/shop', 'github.com/acme/shop')
    await pair(a, b)
    const client = a.sync['client']!
    const write = client.write.bind(client)
    client.write = async (data, version) => {
      a.data.groups = a.data.groups.filter((g) => g.id !== shop)
      return write(data, version)
    }
    a.data.language = 'it'
    await a.sync.run()
    client.write = write
    await a.sync.run()
    await b.sync.run()
    expect([a.names(), b.names()]).toEqual([[], []])
  })

  it('wartet mit dem Entfernen, solange hier etwas offen ist', async () => {
    const [a, b] = [new Device('A', '/Users/a'), new Device('B', '/Users/b')]
    const shop = a.project('shop', 'dev/shop')
    const own = b.project('shop', 'dev/shop')
    await pair(a, b)
    b.blocked.add(own)
    a.data.groups = a.data.groups.filter((g) => g.id !== shop)
    await a.sync.run()
    await b.sync.run()
    await b.sync.run()
    await a.sync.run()
    expect([a.names(), b.names()]).toEqual([[], ['shop']])
    b.blocked.clear()
    await b.sync.run()
    expect(b.names()).toEqual([])
  })

  it('Werte des Fensters gehen beim Start nicht verloren', async () => {
    const [a, b] = [new Device('A', '/Users/a'), new Device('B', '/Users/b')]
    a.sync.setLocal({ 'stellwerk.fontSize': '15' })
    await pair(a, b)
    await b.sync.stop()
    a.sync.setLocal({ 'stellwerk.fontSize': '20' })
    await a.sync.run()
    b.sync = b['build']()
    // Erster Abgleich, bevor das Fenster geladen ist; danach meldet es den alten Wert.
    await b.sync.start()
    expect(b.local).toEqual({ 'stellwerk.fontSize': '15' })
    b.sync.setLocal({ 'stellwerk.fontSize': '15' })
    await b.sync.run()
    await a.sync.run()
    expect([a.local, b.local]).toEqual([{}, { 'stellwerk.fontSize': '20' }])
  })

  it('kopierte App-Daten bekommen auf dem neuen Mac eine eigene Kennung', async () => {
    const a = new Device('A', '/Users/a')
    await a.sync.create(url)
    const before = a.data.sync.deviceId
    await a.restart()
    expect(a.data.sync.deviceId).toBe(before)
    a.machineId = 'anderer'
    await a.restart()
    expect(a.data.sync.deviceId).not.toBe(before)
  })

  it('gleichzeitige Änderungen gehen nicht verloren', async () => {
    const [a, b] = [new Device('A', '/Users/a'), new Device('B', '/Users/b')]
    await pair(a, b)
    a.data.language = 'it'
    b.data.appearance = 'light'
    await Promise.all([a.sync.run(), b.sync.run()])
    await Promise.all([a.sync.run(), b.sync.run()])
    for (const d of [a, b]) expect([d.data.language, d.data.appearance]).toEqual(['it', 'light'])
  })

  it('meldet unbekannten Code, falsche Adresse und Ausfall; erholt sich wieder', async () => {
    const a = new Device('A', '/Users/a')
    expect(await a.sync.join(encodeCode(randomBytes(32), url))).toMatchObject({ ok: false })
    expect(await a.sync.create('http://127.0.0.1:9')).toMatchObject({ ok: false })
    expect(a.data.sync.secret).toBeNull()
    await a.sync.create(url)
    const port = (server.address() as AddressInfo).port
    server.closeAllConnections()
    await new Promise((r) => server.close(r))
    await a.sync.run()
    expect(a.state?.status).toBe('offline')
    // Derselbe Dienst kommt leer zurück: das Gerät legt seinen Stand neu an.
    server = createSyncServer({ file: ':memory:' })
    await new Promise<void>((r) => server.listen(port, '127.0.0.1', r))
    await a.sync.run()
    expect(a.state).toMatchObject({ status: 'ok', error: null })
  })

  it('voller Dienst: Projekte und Tabs kommen trotzdem mit', async () => {
    server.close()
    await listen({ maxBoxBytes: 10 })
    const [a, b] = [new Device('A', '/Users/a'), new Device('B', '/Users/b')]
    const s = randomUUID()
    a.sessions.set(s, 'lang genug\n')
    const t = a.open(null, s)
    await pair(a, b)
    expect(a.state).toMatchObject({ status: 'ok', skipped: 1 })
    await b.sync.take()
    expect(b.data.tabs.map((x) => x.id)).toEqual([t])
  })

  it('beenden lässt hier alles stehen und löscht auf Wunsch beim Dienst', async () => {
    const [a, b] = [new Device('A', '/Users/a'), new Device('B', '/Users/b')]
    a.project('shop', 'dev/shop')
    await pair(a, b)
    const code = (await a.sync.code())!
    await b.sync.leave(false)
    expect(await a.sync.leave(true)).toEqual({ ok: true })
    expect(a.names()).toEqual(['shop'])
    expect([a.memory, a.data.sync.secret, a.state?.status]).toEqual([null, null, 'off'])
    expect(await b.sync.join(code)).toMatchObject({ ok: false })
  })
})
