import { afterEach, describe, expect, it } from 'vitest'
import {
  cleanWireTabs,
  isLocalAddress,
  normalizeRemote,
  parseAddress,
  parseRemoteId,
  REMOTE_PROTOCOL,
  remoteId,
  type RemoteSettings,
  type RemoteState,
  type TermSize,
  type WireTab,
} from '../src/shared/remote'
import { toFound, usableAddresses, type Discovery, type FoundDevice } from '../src/main/remote/discovery'
import { checkCommitment, commitment, deviceIdOf, newNonce, pairingCode } from '../src/main/remote/pairing'
import { RemoteService, type Answer } from '../src/main/remote/RemoteService'
import { generateKeyPair, Handshake } from '../src/main/remote/noise'
import { WebSocket } from 'ws'
import { createTransport } from '../src/main/remote/transport'

const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
async function until(check: () => boolean, ms = 4000): Promise<void> {
  const end = Date.now() + ms
  while (!check()) {
    if (Date.now() > end) throw new Error('timeout')
    await wait(10)
  }
}

const tab = (id: string, more: Partial<WireTab> = {}): WireTab => ({
  id,
  name: id,
  project: 'demo',
  repo: 'github.com/acme/demo',
  folder: 'demo',
  branch: 'main',
  tool: 'claude',
  claudeStatus: 'idle',
  sessionId: null,
  ...more,
})

interface Device {
  service: RemoteService
  settings: RemoteSettings
  state: RemoteState
  tabs: WireTab[]
  written: [string, string][]
  owners: Map<string, TermSize | null>
  out: [string, string][]
  found: ((d: FoundDevice) => void) | null
  self: { id: string; name: string; port: number } | null
}

const devices: Device[] = []

function device(name: string, opts: { keychain?: boolean } = {}): Device {
  const d: Device = {
    settings: normalizeRemote({ deviceName: name }),
    state: null as unknown as RemoteState,
    tabs: [],
    written: [],
    owners: new Map(),
    out: [],
    found: null,
    self: null,
    service: null as unknown as RemoteService,
  }
  const discovery: Discovery = {
    start: (self, events) => {
      d.self = self
      d.found = events.onFound
    },
    stop: async () => {
      d.self = null
      d.found = null
    },
  }
  d.service = new RemoteService({
    settings: () => d.settings,
    save: (change) => change(d.settings),
    keychain: {
      available: async () => opts.keychain !== false,
      encrypt: async (x) => `enc:${x}`,
      decrypt: async (x) => x.slice(4),
    },
    hostName: () => 'host',
    addresses: () => ['127.0.0.1'],
    transport: createTransport(),
    discovery,
    tabs: () => d.tabs,
    groups: () => [{ id: 'g1', repo: 'github.com/acme/demo' }],
    replay: (id) => `replay-${id}`,
    size: () => ({ cols: 100, rows: 30 }),
    write: (id, data) => d.written.push([id, data]),
    setOwner: (id, size) => d.owners.set(id, size),
    output: (id, data) => d.out.push([id, data]),
    onState: (s) => (d.state = s),
    serve: async (kind, body): Promise<Answer> => {
      if (kind === 'echo')
        return { body: { got: body.text }, blobs: { big: Buffer.alloc(3_000_000, 7), leer: Buffer.alloc(0) } }
      if (kind === 'small') return { body: {}, blobs: { big: Buffer.alloc(2_000_000) } }
      if (kind === 'slow') await wait(300)
      if (kind === 'secret') throw new Error('/Users/geheim/pfad nicht gefunden')
      throw new Error('gone')
    },
  })
  d.service.setPairable(true) // als stünde die Geräte-Ansicht offen
  devices.push(d)
  return d
}

/** Als hätte Bonjour das andere Gerät gemeldet. */
function introduce(a: Device, b: Device): void {
  a.found!({ ...b.self!, addresses: ['127.0.0.1'] })
  b.found!({ ...a.self!, addresses: ['127.0.0.1'] })
}

async function paired(): Promise<{ a: Device; b: Device }> {
  const a = device('A')
  const b = device('B')
  await a.service.setEnabled(true)
  await b.service.setEnabled(true)
  introduce(a, b)
  void a.service.pair(b.state.deviceId)
  await until(() => !!a.state.pairing && !!b.state.pairing)
  expect(a.state.pairing!.code).toBe(b.state.pairing!.code)
  a.service.confirmPairing(true)
  b.service.confirmPairing(true)
  await until(() => a.state.devices[0]?.status === 'online' && b.state.devices[0]?.status === 'online')
  return { a, b }
}

afterEach(async () => {
  await Promise.all(devices.splice(0).map((d) => d.service.stop()))
})

describe('Kennungen und Adressen', () => {
  it('erkennt entfernte Tabs', () => {
    const id = remoteId('a'.repeat(32), 'tab-1')
    expect(parseRemoteId(id)).toEqual({ deviceId: 'a'.repeat(32), tabId: 'tab-1' })
    expect(parseRemoteId('remote:kurz:tab')).toBeNull()
    expect(parseRemoteId(`remote:${'a'.repeat(32)}:../x`)).toBeNull()
  })

  it('nimmt nur Adressen aus dem lokalen Netz', () => {
    expect(isLocalAddress('010.1.1.1')).toBe(false) // oktal gelesen wäre das 8.1.1.1
    expect(normalizeRemote({ deviceName: 'Mac\u202e\u200bBook\u2028 Pro' }).deviceName).toBe('Mac Book Pro')
    for (const a of [
      '10.0.0.5',
      '192.168.1.20',
      '172.16.0.1',
      '172.31.255.1',
      '169.254.3.4',
      '127.0.0.1',
      '::1',
    ])
      expect(isLocalAddress(a), a).toBe(true)
    for (const a of ['fe80::1%en0', 'fd12:3456::1', '::ffff:192.168.1.4', '[fd00::1]'])
      expect(isLocalAddress(a), a).toBe(true)
    for (const a of ['8.8.8.8', '172.32.0.1', '192.169.1.1', '2001:db8::1', 'example.com', '', '999.1.1.1'])
      expect(isLocalAddress(a), a).toBe(false)
    expect(parseAddress('192.168.1.20:5000')).toEqual({ host: '192.168.1.20', port: 5000 })
    expect(parseAddress('[fd00::1]:80')).toEqual({ host: 'fd00::1', port: 80 })
    expect(parseAddress('8.8.8.8:80')).toBeNull()
    expect(parseAddress('192.168.1.20:70000')).toBeNull()
    expect(parseAddress('evil.example:80')).toBeNull()
  })

  it('bereinigt gemeldete Tabs', () => {
    const out = cleanWireTabs([
      tab('a', { name: 'x\x1b[31m\ny' }),
      tab('a'),
      { id: '../../etc' },
      'quatsch',
      { id: 'b', sessionId: 'x; rm -rf' },
    ])
    expect(out.map((x) => x.id)).toEqual(['a', 'b'])
    expect(out[0].name).toBe('x [31m y')
    expect(out[1].sessionId).toBeNull()
  })

  it('liest gespeicherte Einstellungen vorsichtig', () => {
    const key = Buffer.alloc(32, 1).toString('base64')
    const s = normalizeRemote({
      enabled: 'ja',
      peers: [
        { id: 'a'.repeat(32), name: 'Mac', key },
        { id: 'a'.repeat(32), key },
        { id: 'kurz', key },
        { id: 'b'.repeat(32), key: 'x' },
      ],
    })
    expect(s.enabled).toBe(false)
    expect(s.peers).toHaveLength(1)
    expect(normalizeRemote(null).peers).toEqual([])
  })

  it('wertet Bonjour-Einträge aus', () => {
    expect(usableAddresses(['fe80::1', '8.8.8.8', 'fd00::2', '192.168.1.2'])).toEqual([
      '192.168.1.2',
      'fd00::2',
    ])
    const id = 'c'.repeat(32)
    expect(
      toFound({ txt: { id, name: 'Mac\n', v: '1' }, port: 4000, addresses: ['10.0.0.2'] }, 'd'.repeat(32))
        ?.name,
    ).toBe('Mac')
    expect(toFound({ txt: { id, v: '1' }, port: 4000, addresses: ['10.0.0.2'] }, id)).toBeNull() // man selbst
    expect(toFound({ txt: { id, v: '2' }, port: 4000, addresses: ['10.0.0.2'] }, '')).toBeNull()
    expect(toFound({ txt: { id, v: '1' }, port: 4000, addresses: ['8.8.8.8'] }, '')).toBeNull()
  })
})

describe('Kopplung', () => {
  it('prüft die Festlegung und leitet den Code ab', () => {
    const a = { key: generateKeyPair().public, nonce: newNonce() }
    const b = { key: generateKeyPair().public, nonce: newNonce() }
    const c = commitment(a.key, a.nonce)
    expect(checkCommitment(c, a.key, a.nonce)).toBe(true)
    expect(checkCommitment(c, b.key, a.nonce)).toBe(false)
    expect(checkCommitment(c, a.key, b.nonce)).toBe(false)
    expect(pairingCode(a, b)).toMatch(/^\d{6}$/)
    expect(pairingCode(a, b)).toBe(pairingCode(a, b))
    expect(pairingCode(a, { ...b, nonce: newNonce() })).not.toBe(pairingCode(a, b))
    expect(deviceIdOf(a.key)).toMatch(/^[a-f0-9]{32}$/)
  })

  it('koppelt zwei Geräte, wenn beide bestätigen', async () => {
    const { a, b } = await paired()
    expect(a.settings.peers.map((p) => p.id)).toEqual([b.state.deviceId])
    expect(b.settings.peers.map((p) => p.id)).toEqual([a.state.deviceId])
    expect(a.state.devices[0]).toMatchObject({ name: 'B', paired: true })
    expect(a.state.pairing).toBeNull()
    expect(a.settings.secret).toMatch(/^enc:/)
  })

  it('nimmt keine Kopplung an, solange die Geräte-Ansicht zu ist', async () => {
    const a = device('A')
    const b = device('B')
    b.service.setPairable(false)
    await a.service.setEnabled(true)
    await b.service.setEnabled(true)
    introduce(a, b)
    void a.service.pair(b.state.deviceId)
    await until(() => !!a.state.error)
    expect(b.state.pairing).toBeNull()
    expect(a.state.pairing).toBeNull()
    expect(a.settings.peers).toEqual([])
  })

  it('koppelt nicht, wenn eine Seite ablehnt', async () => {
    const a = device('A')
    const b = device('B')
    await a.service.setEnabled(true)
    await b.service.setEnabled(true)
    introduce(a, b)
    void a.service.pair(b.state.deviceId)
    await until(() => !!a.state.pairing && !!b.state.pairing)
    a.service.confirmPairing(true)
    b.service.confirmPairing(false)
    await until(() => !a.state.pairing && !b.state.pairing)
    expect(a.settings.peers).toEqual([])
    expect(b.settings.peers).toEqual([])
    expect(a.state.error).toBeTruthy()
  })

  it('verbindet nicht mit einem ungekoppelten Gerät', async () => {
    const a = device('A')
    const b = device('B')
    await a.service.setEnabled(true)
    await b.service.setEnabled(true)
    // Ohne Suche im Netz: von Hand verbinden. Das Gerät erscheint dann zum Koppeln, mehr nicht.
    await a.service.connectAddress(`127.0.0.1:${b.state.port}`)
    await until(() => a.state.devices.length === 1)
    expect(a.state.devices[0]).toMatchObject({
      id: b.state.deviceId,
      name: 'B',
      paired: false,
      status: 'offline',
    })
    expect(b.state.devices).toEqual([])
    await a.service.connectAddress('8.8.8.8:80')
    expect(a.state.error).toBeTruthy()
    expect(a.state.tabs).toEqual([])
  })

  it('lehnt ein Gerät mit falschem Schlüssel ab', async () => {
    const { a, b } = await paired()
    // B kennt A, aber mit einem anderen Schlüssel (z. B. jemand gibt sich als A aus).
    b.settings.peers[0].key = generateKeyPair().public.toString('base64')
    await a.service.setEnabled(false)
    await until(() => b.state.devices[0].status === 'offline')
    await a.service.setEnabled(true)
    introduce(a, b)
    await wait(2200)
    expect(a.state.devices[0].status).not.toBe('online')
    expect(b.state.devices[0].status).not.toBe('online')
    expect(a.settings.peers).toHaveLength(1) // bleibt gekoppelt: „unbekannt“ kann jeder behaupten
  })

  it('ist ohne ausdrückliches Einschalten aus: kein Port, keine Suche, kein Schlüssel', async () => {
    // Neue Installation und bestehende Daten ohne den Eintrag.
    expect(normalizeRemote(undefined).enabled).toBe(false)
    expect(normalizeRemote({ peers: [], deviceName: 'x' }).enabled).toBe(false)
    expect(normalizeRemote({ enabled: 'true' }).enabled).toBe(false)
    const a = device('A')
    await a.service.start()
    expect(a.state).toMatchObject({ enabled: false, port: null, deviceId: '', devices: [], tabs: [] })
    expect(a.self).toBeNull() // nicht im Netz angemeldet
    expect(a.settings.secret).toBeNull() // Schlüsselbund nicht angefasst
    // Auch von Hand geht nichts hinaus, solange es aus ist.
    await a.service.connectAddress('127.0.0.1:1')
    await a.service.pair('f'.repeat(32))
    expect(a.state.port).toBeNull()
    // Ein und wieder aus: danach lauscht nichts mehr.
    await a.service.setEnabled(true)
    const port = a.state.port!
    expect(port).toBeGreaterThan(0)
    await a.service.setEnabled(false)
    expect(a.state).toMatchObject({ enabled: false, port: null })
    expect(a.self).toBeNull()
    await expect(
      new Promise((resolve, reject) => {
        const ws = new WebSocket(`ws://127.0.0.1:${port}`)
        ws.on('open', () => resolve('offen'))
        ws.on('error', reject)
      }),
    ).rejects.toThrow()
  })

  it('startet nicht ohne Schlüsselbund', async () => {
    const a = device('A', { keychain: false })
    await a.service.setEnabled(true)
    expect(a.state.enabled).toBe(false)
    expect(a.state.error).toBeTruthy()
    expect(a.settings.secret).toBeNull()
  })

  it('hebt die Kopplung auf beiden Seiten auf', async () => {
    const { a, b } = await paired()
    a.service.unpair(b.state.deviceId)
    await until(() => b.settings.peers.length === 0)
    expect(a.settings.peers).toEqual([])
  })
})

describe('Tabs anderer Geräte', () => {
  it('meldet Tabs und ordnet sie dem eigenen Projekt zu', async () => {
    const { a, b } = await paired()
    b.tabs = [tab('t1'), tab('t2', { repo: null, project: null })]
    b.service.tabsChanged()
    await until(() => a.state.tabs.length === 2)
    expect(a.state.tabs[0]).toMatchObject({ id: 't1', deviceName: 'B', groupId: 'g1' })
    expect(a.state.tabs[1].groupId).toBeNull()
    b.tabs = []
    b.service.tabsChanged()
    await until(() => a.state.tabs.length === 0)
  })

  it('liest ein Terminal mit, ohne schreiben zu können', async () => {
    const { a, b } = await paired()
    b.tabs = [tab('t1')]
    b.service.tabsChanged()
    await until(() => a.state.tabs.length === 1)
    const rid = a.state.tabs[0].remoteId
    a.service.open(rid, 'read', null)
    await until(() => a.out.length === 1)
    expect(a.out[0]).toEqual([rid, '\x1bcreplay-t1'])
    expect(a.state.sessions[0]).toMatchObject({ mode: 'read', size: { cols: 100, rows: 30 } })
    expect(b.state.watchers).toEqual([
      { tabId: 't1', deviceId: a.state.deviceId, deviceName: 'A', mode: 'read' },
    ])
    b.service.output('t1', 'hallo')
    b.service.output('t2', 'anderer tab')
    await until(() => a.out.length === 2)
    expect(a.out[1]).toEqual([rid, 'hallo'])
    a.service.write(rid, 'rm -rf /\r')
    a.service.resize(rid, 10, 10)
    await wait(100)
    expect(b.written).toEqual([])
    expect(b.owners.size).toBe(0)
    a.service.close(rid)
    await until(() => b.state.watchers.length === 0)
  })

  it('schreibt beim Lesen auch dann nicht, wenn das andere Gerät es einfach versucht', async () => {
    const { a, b } = await paired()
    b.tabs = [tab('t1')]
    b.service.tabsChanged()
    await until(() => a.state.tabs.length === 1)
    const rid = a.state.tabs[0].remoteId
    a.service.open(rid, 'read', null)
    await until(() => b.state.watchers.length === 1)
    // Am eigenen Zustand vorbei direkt senden.
    const link = (a.service as unknown as { links: Map<string, { send(m: unknown): void }> }).links.get(
      b.state.deviceId,
    )!
    link.send({ t: 'input', tab: 't1', data: 'x' })
    link.send({ t: 'resize', tab: 't1', cols: 50, rows: 20 })
    link.send({ t: 'input', tab: 'gibt-es-nicht', data: 'x' })
    link.send({ t: 'open', tab: 'gibt-es-nicht', mode: 'control' })
    link.send({ t: 'neu-in-version-2' })
    await wait(150)
    expect(b.written).toEqual([])
    expect(b.owners.size).toBe(0)
    expect(b.state.watchers).toHaveLength(1)
  })

  it('steuert ein Terminal fern und gibt es wieder frei', async () => {
    const { a, b } = await paired()
    b.tabs = [tab('t1')]
    b.service.tabsChanged()
    await until(() => a.state.tabs.length === 1)
    const rid = a.state.tabs[0].remoteId
    a.service.open(rid, 'control', { cols: 80, rows: 24 })
    await until(() => b.state.watchers[0]?.mode === 'control')
    expect(b.owners.get('t1')).toEqual({ cols: 80, rows: 24 })
    expect(b.service.controlled('t1')).toBe(true)
    a.service.write(rid, 'ls\r')
    a.service.resize(rid, 90, 28)
    await until(() => b.written.length === 1 && b.owners.get('t1')?.cols === 90)
    expect(b.written[0]).toEqual(['t1', 'ls\r'])
    a.service.open(rid, 'read', null)
    await until(() => b.state.watchers[0]?.mode === 'read')
    expect(b.owners.get('t1')).toBeNull()
    a.service.write(rid, 'nicht mehr')
    await wait(100)
    expect(b.written).toHaveLength(1)
  })

  it('trennt Zuschauer und beendet, was es nicht mehr gibt', async () => {
    const { a, b } = await paired()
    b.tabs = [tab('t1'), tab('t2')]
    b.service.tabsChanged()
    await until(() => a.state.tabs.length === 2)
    const [r1, r2] = a.state.tabs.map((x) => x.remoteId)
    a.service.open(r1, 'control', { cols: 80, rows: 24 })
    a.service.open(r2, 'read', null)
    await until(() => b.state.watchers.length === 2)
    b.service.kick('t1')
    await until(() => a.state.sessions.find((s) => s.remoteId === r1)?.ended === true)
    expect(b.owners.get('t1')).toBeNull()
    // Getrennt heißt getrennt: einfach wieder öffnen geht nicht.
    a.service.open(r1, 'read', null)
    await wait(150)
    expect(b.state.watchers.some((w) => w.tabId === 't1')).toBe(false)
    b.tabs = [tab('t1')]
    b.service.tabsChanged()
    await until(() => a.state.sessions.find((s) => s.remoteId === r2)?.ended === true)
    expect(b.state.watchers).toEqual([])
  })

  it('gibt alles frei, wenn die Verbindung endet, und nimmt Offenes wieder auf', async () => {
    const { a, b } = await paired()
    b.tabs = [tab('t1')]
    b.service.tabsChanged()
    await until(() => a.state.tabs.length === 1)
    const rid = a.state.tabs[0].remoteId
    a.service.open(rid, 'control', { cols: 80, rows: 24 })
    await until(() => b.state.watchers.length === 1)
    await a.service.setEnabled(false)
    await until(() => b.state.watchers.length === 0)
    expect(b.owners.get('t1')).toBeNull()
    expect(a.state.sessions[0].ended).toBe(true)
    expect(a.state.tabs).toEqual([])
    await a.service.setEnabled(true)
    introduce(a, b)
    await until(() => b.state.watchers[0]?.mode === 'control', 6000)
    expect(a.state.sessions[0].ended).toBe(false)
  }, 10_000)

  it('überträgt große Ausgaben in Stücken', async () => {
    const { a, b } = await paired()
    b.tabs = [tab('t1')]
    b.service.tabsChanged()
    await until(() => a.state.tabs.length === 1)
    const rid = a.state.tabs[0].remoteId
    a.service.open(rid, 'read', null)
    await until(() => a.out.length === 1)
    const big = 'ä€x'.repeat(100_000)
    b.service.output('t1', big)
    await until(() => a.out.length === 2)
    expect(a.out[1][1]).toBe(big)
  })

  it('beantwortet Anfragen mit großen Daten und verrät bei Fehlern nichts', async () => {
    const { a, b } = await paired()
    const r = await a.service.request(b.state.deviceId, 'echo', { text: 'hallo' }, 10_000, 8_000_000)
    // Ohne ausdrückliche Grenze nimmt eine Anfrage nur kleine Antworten an.
    await expect(a.service.request(b.state.deviceId, 'small', {})).rejects.toThrow('tooLarge')
    expect(r.body).toEqual({ got: 'hallo' })
    expect(r.blobs.get('big')?.length).toBe(3_000_000)
    expect(r.blobs.get('big')?.every((x) => x === 7)).toBe(true)
    await expect(a.service.request(b.state.deviceId, 'weg', {})).rejects.toThrow('gone')
    await expect(a.service.request(b.state.deviceId, 'secret', {})).rejects.toThrow('failed')
    await expect(a.service.request('f'.repeat(32), 'echo', {})).rejects.toThrow('offline')
    // Mehr als zwei gleichzeitig nimmt ein Gerät nicht an.
    const many = await Promise.allSettled(
      [1, 2, 3].map(() => a.service.request(b.state.deviceId, 'slow', {})),
    )
    expect(many.filter((x) => x.status === 'rejected' && String(x.reason).includes('busy'))).toHaveLength(1)
    // Bricht die Verbindung ab, endet die Anfrage.
    const open = a.service.request(b.state.deviceId, 'slow', {})
    await b.service.setEnabled(false)
    await expect(open).rejects.toThrow('offline')
  })

  /** Rohe Verbindung, wie sie ein Angreifer im Netz aufbauen würde. */
  const raw = (port: number): Promise<{ ws: WebSocket; msgs: (Buffer | string)[] }> =>
    new Promise((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${port}`)
      const msgs: (Buffer | string)[] = []
      ws.on('message', (d, binary) => msgs.push(binary ? Buffer.from(d as Buffer) : String(d)))
      ws.on('open', () => resolve({ ws, msgs }))
      ws.on('error', reject)
    })
  const keysOf = (d: Device) => generateKeyPair(Buffer.from(d.settings.secret!.slice(4), 'base64'))
  const hello = (d: Device): string =>
    JSON.stringify({ t: 'hello', v: REMOTE_PROTOCOL, mode: 'session', id: d.state.deviceId, name: 'B' })
  const handshake = (from: Device, to: Device): Handshake =>
    new Handshake({
      initiator: true,
      local: keysOf(from),
      remote: Buffer.from(from.settings.peers[0].key, 'base64'),
      prologue: Buffer.from(
        `stellwerk-remote/${REMOTE_PROTOCOL}/${from.state.deviceId}/${to.state.deviceId}`,
      ),
    })

  it('lässt ein entkoppeltes Gerät nicht mehr hinein, auch wenn es schon im Handshake wartete', async () => {
    const { a, b } = await paired()
    a.tabs = [tab('t1')]
    a.service.tabsChanged()
    const hs = handshake(b, a)
    // Das Gerät hält eine zweite Verbindung nach dem Hallo offen …
    const c = await raw(a.state.port!)
    c.ws.send(hello(b))
    await until(() => c.msgs.length >= 1)
    // … die Kopplung wird aufgehoben …
    a.service.unpair(b.state.deviceId)
    await b.service.stop()
    await wait(400)
    expect(a.settings.peers).toEqual([])
    // … und erst jetzt schließt es den Handshake ab.
    c.ws.send(hs.write())
    await until(() => c.msgs.some((m) => Buffer.isBuffer(m)))
    const i = c.msgs.findIndex((m) => Buffer.isBuffer(m))
    hs.read(c.msgs[i] as Buffer)
    const session = hs.finish()
    const send = (o: object): void =>
      c.ws.send(session.send.encrypt(Buffer.concat([Buffer.from([1]), Buffer.from(JSON.stringify(o))])))
    send({ t: 'open', tab: 't1', mode: 'control', cols: 80, rows: 24 })
    send({ t: 'input', tab: 't1', data: 'böse\r' })
    await wait(400)
    expect(c.msgs.slice(i + 1)).toEqual([]) // keine Tabs, kein Verlauf
    expect(a.written).toEqual([])
    expect(a.state.watchers).toEqual([])
    expect(c.ws.readyState).not.toBe(WebSocket.OPEN)
  })

  it('hält eine wiederholte erste Handshake-Nachricht nicht für eine Verbindung', async () => {
    const { a, b } = await paired()
    const recorded = handshake(b, a).write() // wie aus einer früheren Verbindung mitgeschnitten
    const id = hello(b)
    await b.service.stop()
    await until(() => a.state.devices[0]?.status !== 'online')
    const c = await raw(a.state.port!)
    c.ws.send(id)
    await until(() => c.msgs.length >= 1)
    c.ws.send(recorded)
    await wait(400)
    expect(a.state.devices[0].status).not.toBe('online')
    c.ws.close()
  })
})
