import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto'
import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import type { Server } from 'node:http'
import { connect, createServer, type AddressInfo, type Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { bucket, normalizeStats, statsReport, systemInfo, withoutSystem } from '@shared/stats'
import {
  createSyncServer,
  ipv4Number,
  ipv6Net,
  loadCountries,
  PUBLIC_MIN,
  publicStats,
  type PublicWeek,
  type SyncOptions,
} from '../services/sync/server'

let server: Server | null = null
let base = ''
async function start(options: Partial<SyncOptions> = {}): Promise<void> {
  server = createSyncServer({ file: ':memory:', maxParallel: 50, ...options })
  await new Promise<void>((r) => server!.listen(0, '127.0.0.1', r))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
}
afterEach(async () => {
  server?.closeAllConnections()
  await new Promise((r) => (server ? server.close(r) : r(null)))
  server = null
})

/** Ein Gerät, wie es `docs/sync-protocol.md` beschreibt: alles kommt aus dem gemeinsamen Schlüssel. */
function device(key: Buffer) {
  const derive = (name: string, length: number): Buffer =>
    Buffer.from(hkdfSync('sha256', key, '', `stellwerk-sync/1/${name}`, length))
  const id = derive('box', 16).toString('hex')
  const token = derive('token', 32).toString('base64url')
  const content = derive('content', 32)
  const call = (method: string, headers: Record<string, string> = {}, body?: Buffer | string) =>
    fetch(`${base}/v1/box/${id}`, {
      method,
      headers: { Authorization: `Bearer ${token}`, ...headers },
      body: typeof body === 'string' ? body : body && new Uint8Array(body),
    })
  return {
    id,
    token,
    call,
    create: (body: Buffer | string = 'x') => call('PUT', { 'If-None-Match': '*' }, body),
    replace: (version: number, body: Buffer | string) => call('PUT', { 'If-Match': `"${version}"` }, body),
    seal(text: string): Buffer {
      const nonce = randomBytes(12)
      const c = createCipheriv('aes-256-gcm', content, nonce).setAAD(Buffer.from(id))
      return Buffer.concat([nonce, c.update(text, 'utf8'), c.final(), c.getAuthTag()])
    },
    open(sealed: Buffer): string {
      const d = createDecipheriv('aes-256-gcm', content, sealed.subarray(0, 12)).setAAD(Buffer.from(id))
      d.setAuthTag(sealed.subarray(-16))
      return Buffer.concat([d.update(sealed.subarray(12, -16)), d.final()]).toString('utf8')
    },
  }
}

/** Ein gerade freier Port zwischen 20000 und 30000. */
async function quietPort(): Promise<number> {
  for (let i = 0; i < 20; i++) {
    const port = 20_000 + Math.floor(Math.random() * 10_000)
    const free = await new Promise<boolean>((resolve) => {
      const probe = createServer()
      probe.once('error', () => resolve(false))
      probe.listen(port, () => probe.close(() => resolve(true)))
    })
    if (free) return port
  }
  throw new Error('no free port')
}

describe('Briefkasten', () => {
  it('bringt verschlüsselte Einstellungen von einem Gerät zum anderen', async () => {
    await start()
    const key = randomBytes(32)
    const [a, b] = [device(key), device(key)]
    expect((await a.create(a.seal('{"language":"es"}'))).status).toBe(201)
    const res = await b.call('GET')
    expect(res.headers.get('etag')).toBe('"1"')
    const raw = Buffer.from(await res.arrayBuffer())
    expect(raw.includes('language')).toBe(false)
    expect(b.open(raw)).toBe('{"language":"es"}')
    expect((await b.call('GET', { 'If-None-Match': '"1"' })).status).toBe(304)
  })

  it('überschreibt nie den Stand eines anderen Geräts', async () => {
    await start()
    const a = device(randomBytes(32))
    await a.create('eins')
    expect((await a.create('nochmal')).status).toBe(412)
    expect((await a.replace(1, 'zwei')).status).toBe(200)
    const late = await a.replace(1, 'zu spät')
    expect([late.status, late.headers.get('etag')]).toEqual([412, '"2"'])
    expect((await a.call('PUT', {}, 'blind')).status).toBe(428)
    expect(await (await a.call('GET')).text()).toBe('zwei')
  })

  it('lässt von gleichzeitigen Änderungen genau eine zu', async () => {
    await start()
    const a = device(randomBytes(32))
    await a.create()
    const all = await Promise.all(Array.from({ length: 8 }, (_, i) => a.replace(1, `stand ${i}`)))
    expect(all.filter((r) => r.status === 200)).toHaveLength(1)
  })

  it('verrät und ändert mit falschem Zugriffswort nichts', async () => {
    await start()
    const a = device(randomBytes(32))
    await a.create('geheim')
    const wrong = { Authorization: `Bearer ${randomBytes(32).toString('base64url')}` }
    expect((await a.call('GET', wrong)).status).toBe(404)
    expect((await a.call('PUT', { ...wrong, 'If-Match': '"1"' }, 'x')).status).toBe(404)
    expect((await a.call('DELETE', wrong)).status).toBe(404)
    expect((await a.call('GET', { Authorization: '' })).status).toBe(401)
    expect(await (await a.call('GET')).text()).toBe('geheim')
    expect((await a.call('DELETE')).status).toBe(204)
    expect((await a.call('GET')).status).toBe(404)
  })

  it('begrenzt Größe, Speicher, neue Briefkästen und Anfragen', async () => {
    await start({ maxBytes: 10, maxTotalBytes: 15, createsPerDay: 2, requestsPerMinute: 8 })
    const [a, b, c] = [1, 2, 3].map(() => device(randomBytes(32)))
    expect((await a.create('x'.repeat(11))).status).toBe(413)
    expect((await a.create('x'.repeat(10))).status).toBe(201)
    expect((await b.create('x'.repeat(10))).status).toBe(507)
    expect((await b.create('x'.repeat(5))).status).toBe(201)
    expect((await a.replace(1, 'x')).status).toBe(200)
    expect((await c.create('x')).status).toBe(429)
    expect((await a.call('GET')).status).toBe(200)
    expect((await a.call('GET')).status).toBe(200)
    expect((await a.call('GET')).status).toBe(429)
  })

  it('löscht, was lange niemand benutzt hat; Lesen zählt als Benutzen', async () => {
    let day = 0
    await start({ keepDays: 10, now: () => Date.UTC(2026, 0, 1) + day * 86_400_000 })
    const a = device(randomBytes(32))
    await a.create()
    day = 8
    expect((await a.call('GET')).status).toBe(200)
    day = 17
    expect((await a.call('GET')).status).toBe(200)
    day = 28
    expect((await a.call('GET')).status).toBe(404)
    expect((await a.create('neu')).status).toBe(201)
  })

  it('lässt sich nicht mit Uploads oder liegen gelassenen Antworten füllen', async () => {
    await start({ maxInFlight: 1000, maxParallel: 3, requestsPerMinute: 1000 })
    const a = device(randomBytes(32))
    const blob = `/blob/${'a'.repeat(32)}`
    const url = new URL(base)
    /** Kündigt einen Inhalt an, schickt ihn aber nie ganz. */
    const half = (path: string, send: number): { socket: Socket; answer: Promise<string> } => {
      const socket = connect(Number(url.port), url.hostname)
      const token = `Authorization: Bearer ${a.token}`
      socket.write(`PUT /v1/box/${path} HTTP/1.1\r\nHost: x\r\n${token}\r\nContent-Length: 5000\r\n\r\n`)
      socket.write('x'.repeat(send))
      socket.on('error', () => undefined)
      const answer = new Promise<string>((r) => socket.once('data', (d) => r(d.toString().slice(9, 12))))
      return { socket, answer }
    }
    // Ohne Briefkasten kommt die Absage, ohne dass der Inhalt gelesen wird.
    const stray = half(a.id + blob, 0)
    expect(await stray.answer).toBe('404')
    stray.socket.destroy()
    expect((await a.create()).status).toBe(201)
    const big = half(a.id + blob, 1500)
    expect(await big.answer).toBe('503')
    big.socket.destroy()
    const slow = [1, 2, 3].map(() => half(a.id + blob, 10))
    await vi.waitFor(async () => expect((await a.call('GET')).status).toBe(503))
    for (const x of slow) x.socket.destroy()
    await vi.waitFor(async () => expect((await a.call('GET')).status).toBe(200))
  })

  it('zählt hinter einem Proxy je Anschluss', async () => {
    await start({ trustProxy: true, requestsPerMinute: 1 })
    const a = device(randomBytes(32))
    const from = async (ip: string): Promise<number> =>
      (await a.call('GET', { 'X-Forwarded-For': `1.1.1.1, ${ip}` })).status
    expect(await from('2001:db8:1:2::1')).toBe(404)
    expect(await from('2001:db8:1:2:ffff::9')).toBe(429)
    expect(await from('2001:db8:1:3::1')).toBe(404)
    expect(await from('9.9.9.9')).toBe(404)
  })

  it('startet mit bloßem Node und behält die Daten über einen Neustart', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'stellwerk-sync-'))
    const a = device(randomBytes(32))
    // Unterhalb der Bereiche, aus denen Systeme von selbst Ports vergeben (Linux ab 32768, macOS und Windows ab
    // 49152): der Dienst startet zweimal auf derselben Nummer, und parallel laufende Tests öffnen eigene Ports.
    const port = await quietPort()
    const run = async (use: () => Promise<void>): Promise<void> => {
      const child = spawn(process.execPath, [join(__dirname, '../services/sync/server.ts')], {
        env: { ...process.env, PORT: String(port), DATA_DIR: dir },
      })
      const exit = new Promise<number | null>((r) => child.once('exit', r))
      let errors = ''
      child.stderr.on('data', (d: Buffer) => (errors += d.toString()))
      await Promise.race([
        new Promise((r) => child.stdout.once('data', r)),
        exit.then(() => Promise.reject(new Error(errors))),
      ])
      try {
        await use()
      } finally {
        child.kill('SIGTERM')
      }
      // Windows kennt keine Signale: `kill` beendet den Prozess sofort, ohne Rückgabewert. Dass dabei nichts
      // verloren geht, zeigt der zweite Start.
      expect(await exit).toBe(process.platform === 'win32' ? null : 0)
    }
    base = `http://127.0.0.1:${port}`
    try {
      await run(async () => expect((await a.create('bleibt')).status).toBe(201))
      await run(async () => expect(await (await a.call('GET')).text()).toBe('bleibt'))
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('Nutzungsdaten', () => {
  const report = statsReport({
    version: '0.12.3-develop.4',
    arch: 'arm64',
    lang: 'pt-BR',
    projects: 9,
    peakTabs: 40,
    plugins: [
      { id: 'rocketbase.rest', builtin: true },
      { id: 'kunde.geheim', builtin: false },
    ],
    switches: { sync: true, devices: false },
    appearance: 'dark',
  })
  const post = (body: unknown): Promise<Response> =>
    fetch(`${base}/v1/stats`, { method: 'POST', body: JSON.stringify(body) })
  const read = (token: string): Promise<Response> =>
    fetch(`${base}/v1/stats`, { headers: { Authorization: `Bearer ${token}` } })

  it('nennt nur Bereiche und mitgelieferte Plugins, aus ohne Zustimmung', () => {
    expect(report).toEqual({
      version: '0.12',
      arch: 'arm64',
      lang: 'pt-BR',
      appearance: 'dark',
      projects: '8-15',
      tabs: '32+',
      plugins: ['rocketbase.rest'],
      otherPlugins: '1-3',
      on: ['sync'],
    })
    expect([0, 1, 3, 4, 8, 16, 32].map(bucket)).toEqual(['0', '1-3', '1-3', '4-7', '8-15', '16-31', '32+'])
    expect(normalizeStats(undefined).enabled).toBe(false)
    expect(normalizeStats({ enabled: 'ja' }).enabled).toBe(false)
  })

  it('nennt das System nur grob: Plattform, Hauptversion, Paketart, Anzeigedienst', async () => {
    const linux = { platform: 'linux', systemVersion: '6.8.0-51-generic', wayland: true, appImage: true }
    const ubuntu = 'NAME="Ubuntu"\nVERSION_ID="24.04"\nID=ubuntu\nID_LIKE=debian\n'
    expect(systemInfo({ ...linux, osRelease: ubuntu })).toEqual({
      platform: 'linux',
      os: 'ubuntu-24',
      pkg: 'appimage',
      display: 'wayland',
    })
    expect(systemInfo({ ...linux, osRelease: 'ID=arch\n', wayland: false, appImage: false })).toEqual({
      platform: 'linux',
      os: 'arch',
      pkg: 'deb',
      display: 'x11',
    })
    expect(systemInfo({ ...linux, osRelease: 'ID="opensuse-tumbleweed"\nVERSION_ID="20261220"' }).os).toBe(
      'opensuse',
    )
    expect(systemInfo({ ...linux, osRelease: 'ID=meine-firma-distro\nVERSION_ID=7' }).os).toBe('other')
    expect(systemInfo({ ...linux, osRelease: '' }).os).toBe('other')
    const mac = {
      platform: 'darwin',
      systemVersion: '15.2.0',
      osRelease: '',
      wayland: false,
      appImage: false,
    }
    expect(systemInfo(mac)).toEqual({ platform: 'macos', os: 'macos-15', pkg: 'dmg' })
    expect(systemInfo({ ...mac, platform: 'freebsd' })).toEqual({})

    const full = { ...report, ...systemInfo({ ...linux, osRelease: ubuntu }) }
    expect(withoutSystem(full)).toEqual(report)
    await start({ statsToken: 'lesen', now: () => Date.UTC(2026, 11, 20) })
    expect((await post(full)).status).toBe(204)
    expect((await post({ ...report, ...systemInfo(mac) })).status).toBe(204)
    for (const bad of [
      { os: 'Ubuntu 24.04.1 LTS' },
      { platform: 'darwin' },
      { pkg: 'snap' },
      { display: ':0' },
    ])
      expect((await post({ ...report, ...bad })).status, JSON.stringify(bad)).toBe(400)
  })

  it('zeigt die Zähler öffentlich nur vergröbert und nur, wenn eingeschaltet', async () => {
    const rows = [
      { week: '2026-12-07', name: 'reports', value: 'all', n: 12 },
      { week: '2026-12-07', name: 'os', value: 'macos-15', n: 8 },
      { week: '2026-12-07', name: 'os', value: 'nixos', n: 1 },
      { week: '2026-12-07', name: 'os', value: 'arch', n: 3 },
      { week: '2026-12-07', name: 'plugins', value: 'rocketbase.rest', n: 6 },
      { week: '2026-12-07', name: 'plugins', value: 'rocketbase.database', n: 2 },
      { week: '2026-12-14', name: 'reports', value: 'all', n: 2 },
      { week: '2026-12-14', name: 'os', value: 'macos-15', n: 2 },
    ]
    expect(publicStats(rows, '2026-12-14')).toEqual([
      {
        week: '2026-12-07',
        complete: true,
        reports: 12,
        counts: { os: { 'macos-15': 8, other: 4 }, plugins: { 'rocketbase.rest': 6 } },
      },
      { week: '2026-12-14', complete: false, reports: 2, counts: { os: { other: 2 } } },
    ])

    await start({ statsToken: 'lesen', now: () => Date.UTC(2026, 11, 20) })
    expect((await fetch(`${base}/v1/stats/public`)).status).toBe(404)
    server?.closeAllConnections()
    await new Promise((r) => (server ? server.close(r) : r(null)))
    await start({ publicStats: true, now: () => Date.UTC(2026, 11, 20) })
    for (let i = 0; i < PUBLIC_MIN; i++) expect((await post(report)).status).toBe(204)
    expect((await post({ ...report, lang: 'de' })).status).toBe(204)
    const res = await fetch(`${base}/v1/stats/public`)
    expect(res.headers.get('cache-control')).toBe('public, max-age=600')
    expect(res.headers.get('access-control-allow-origin')).toBe('*')
    const body = (await res.json()) as { minimum: number; weeks: PublicWeek[] }
    expect(body.minimum).toBe(PUBLIC_MIN)
    expect(body.weeks).toHaveLength(1)
    expect(body.weeks[0].reports).toBe(PUBLIC_MIN + 1)
    expect(body.weeks[0].counts.lang).toEqual({ 'pt-BR': PUBLIC_MIN, other: 1 })
    expect((await fetch(`${base}/v1/stats/public`, { method: 'POST' })).status).toBe(405)
  })

  it('schreibt einmal am Tag ein Abbild der Datenbank und räumt alte weg', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'stellwerk-backup-'))
    try {
      for (const day of ['01', '02', '03', '04']) writeFileSync(join(dir, `boxes-2026-12-${day}.db`), 'alt')
      writeFileSync(join(dir, 'notizen.txt'), 'bleibt')
      await start({ backupDir: dir, backupKeep: 3, now: () => Date.UTC(2026, 11, 20, 9) })
      const today = join(dir, 'boxes-2026-12-20.db')
      await vi.waitFor(() => expect(existsSync(today)).toBe(true), { timeout: 5000 })
      await vi.waitFor(() =>
        expect(readdirSync(dir).sort()).toEqual([
          'boxes-2026-12-03.db',
          'boxes-2026-12-04.db',
          'boxes-2026-12-20.db',
          'notizen.txt',
        ]),
      )
      const copy = new DatabaseSync(today, { readOnly: true })
      const tables = copy.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all()
      copy.close()
      expect(tables.map((t) => t.name)).toEqual(['blob', 'box', 'stat'])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('zählt das Land aus der Adresse, nie aus dem Bericht', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'stellwerk-geo-'))
    try {
      const file = join(dir, 'countries.csv')
      writeFileSync(
        file,
        [
          '1.0.0.0,1.0.0.255,AU',
          '"2.16.0.0","2.16.255.255","DE"',
          '9.9.9.0,9.9.9.255,ZZ',
          '2a02:8100::,2a02:81ff:ffff:ffff:ffff:ffff:ffff:ffff,DE',
          '2001:4860::,2001:4860:ffff:ffff:ffff:ffff:ffff:ffff,US',
        ].join('\n'),
      )
      const countryOf = await loadCountries(file)
      expect(['1.0.0.7', '2.16.200.1', '2a02:8109:1::5', '2001:4860:4860::8888'].map(countryOf)).toEqual([
        'AU',
        'DE',
        'DE',
        'US',
      ])
      expect(['1.0.1.0', '9.9.9.9', '0.0.0.1', '2a03::1', 'unsinn', ''].map(countryOf)).toEqual([
        null,
        null,
        null,
        null,
        null,
        null,
      ])
      expect(ipv4Number('256.1.1.1')).toBeNull()
      expect(ipv6Net('2a02:8109::1')).toBe(0x2a02810900000000n)
      expect(ipv6Net('::1')).toBe(0n)
      expect(ipv6Net('1:2:3:4:5:6:7:8')).toBe(0x0001000200030004n)
      expect(ipv6Net('1::2::3')).toBeNull()

      await start({ statsToken: 'lesen', trustProxy: true, countryOf, now: () => Date.UTC(2026, 11, 20) })
      const from = (ip: string, body: unknown): Promise<Response> =>
        fetch(`${base}/v1/stats`, {
          method: 'POST',
          body: JSON.stringify(body),
          headers: { 'X-Forwarded-For': ip },
        })
      expect((await from('2.16.200.1', report)).status).toBe(204)
      expect((await from('2a02:8109:1::5', report)).status).toBe(204)
      expect((await from('1.0.0.7', report)).status).toBe(204)
      expect((await from('203.0.113.9', report)).status).toBe(204)
      expect((await from('2.16.200.1', { ...report, country: 'FR' })).status).toBe(400)
      const rows = (await (await read('lesen')).json()) as { name: string; value: string; n: number }[]
      expect(rows.filter((r) => r.name === 'country').map((r) => [r.value, r.n])).toEqual([
        ['DE', 2],
        ['AU', 1],
      ])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('der Dienst zählt je Woche, weist Fremdes ab und zeigt nur mit Zugriffswort', async () => {
    await start({ statsToken: 'lesen', now: () => Date.UTC(2026, 11, 20) })
    expect((await post(report)).status).toBe(204)
    expect((await post({ ...report, lang: 'de' })).status).toBe(204)
    const odd = [{ lang: 'ada' }, { lang: ['de', 'en'] }, { projects: '9' }, { plugins: ['kunde.geheim'] }]
    for (const bad of [{ name: 'Ada' }, { lang: '/Users/ada' }, { plugins: [1] }, [], 'x', ...odd])
      expect((await post(bad)).status, JSON.stringify(bad)).toBe(400)
    expect((await read('falsch')).status).toBe(404)
    const rows = (await (await read('lesen')).json()) as {
      week: string
      name: string
      value: string
      n: number
    }[]
    const n = (name: string, value: string): number | undefined =>
      rows.find((r) => r.name === name && r.value === value)?.n
    expect([n('reports', 'all'), n('tabs', '32+'), n('lang', 'de'), n('on', 'sync')]).toEqual([2, 2, 1, 2])
    expect(new Set(rows.map((r) => r.week))).toEqual(new Set(['2026-12-14']))
  })

  it('ist ohne Zugriffswort nicht lesbar und begrenzt Berichte', async () => {
    await start()
    expect((await read('undefined')).status).toBe(404)
    const all = await Promise.all(Array.from({ length: 21 }, () => post(report)))
    expect(all.filter((r) => r.status === 429)).toHaveLength(1)
  })
})
