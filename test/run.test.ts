import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ProcTable } from '../src/main/inspect/ProcessTree'
import { readBuilders } from '../src/main/files/builders'
import { normalizeStore } from '../src/main/store'
import {
  listeningPorts,
  parseNetstat,
  parsePorts,
  parseProcNetTcp,
  portOf,
  probe,
  urlsIn,
} from '../src/main/run/detect'
import { buildReport, collect, plain, tailOf, type ConsoleEntry } from '../src/main/run/report'
import { RunManager, type RunDeps } from '../src/main/run/RunManager'
import { suggestRuns } from '../src/main/run/suggest'
import { cleanRuns, normalizeUrl, parseEnv, type RunProfile, type RunState } from '../src/shared/run'

const profile = (p: Partial<RunProfile> = {}): RunProfile => ({
  id: 'web',
  name: 'web',
  command: 'pnpm dev',
  dir: '',
  env: '',
  url: '',
  ...p,
})

describe('Startprofile', () => {
  it('nur vollständige, mit eindeutiger Kennung; alte Daten ohne Profile', () => {
    expect(
      cleanRuns([
        profile({ dir: './apps/web/', url: 'localhost:3000' }),
        profile(),
        { id: 'x' },
        'kaputt',
        { ...profile(), id: '../x' },
      ]),
    ).toEqual([profile({ dir: 'apps/web', url: 'http://localhost:3000/' })])
    expect(cleanRuns(undefined)).toEqual([])
    expect(normalizeStore({ groups: [{ id: 'a', name: 'A', cwd: '/a' }] }).groups[0].runs).toEqual([])
  })

  it('Adressen: nur http(s), Port allein genügt', () => {
    expect(normalizeUrl(':3000/app')).toBe('http://localhost:3000/app')
    expect(normalizeUrl('3000')).toBe('http://localhost:3000/')
    expect(normalizeUrl('https://x.test')).toBe('https://x.test/')
    expect(normalizeUrl('file:///etc/passwd')).not.toMatch(/^file/)
    expect(normalizeUrl('')).toBeNull()
  })

  it('Umgebung wie in einer .env', () => {
    expect(parseEnv('A=1\nexport B="x y" \n# C=3\nD=a#b\nE=1 # Kommentar\nF=\n1X=2')).toEqual({
      A: '1',
      B: 'x y',
      D: 'a#b',
      E: '1',
      F: '',
    })
  })

  function monorepo(scripts: Record<string, string>): string {
    const root = mkdtempSync(join(tmpdir(), 'sw-run-'))
    mkdirSync(join(root, 'apps/web'), { recursive: true })
    mkdirSync(join(root, 'apps/backend'), { recursive: true })
    writeFileSync(join(root, 'package.json'), JSON.stringify({ scripts }))
    writeFileSync(join(root, 'pnpm-lock.yaml'), '')
    writeFileSync(join(root, 'pom.xml'), '<parent>spring-boot-starter-parent</parent>')
    writeFileSync(join(root, 'apps/web/package.json'), '{"scripts":{"dev":"vite"}}')
    writeFileSync(join(root, 'apps/backend/pom.xml'), '<artifactId>spring-boot-maven-plugin</artifactId>')
    writeFileSync(join(root, 'go.mod'), 'module x')
    return root
  }
  const suggest = (root: string, have: RunProfile[] = []) =>
    suggestRuns(root, readBuilders(root, 'linux'), have)

  it('Monorepo: `dev` im Projektordner zuerst, auch neben Spring Boot; Teile danach', () => {
    const root = monorepo({ build: 'x', start: 'prod', 'dev:web': 'turbo -F web dev', dev: 'turbo run dev' })
    const all = suggest(root)
    expect(all[0]).toMatchObject({ name: 'dev', command: 'pnpm run dev', dir: '', main: true })
    expect(all.filter((r) => r.main)).toHaveLength(1)
    expect(all.slice(1).map((r) => [r.command, r.dir])).toEqual([
      ['mvn spring-boot:run', ''],
      ['pnpm run dev:web', ''],
      ['mvn spring-boot:run', 'apps/backend'],
      ['pnpm run dev', 'apps/web'],
    ])
    expect(suggest(root, [profile({ command: 'pnpm run dev' })]).some((r) => r.main)).toBe(false)
  })

  it('ohne Start im Projektordner: alle Teile gleichrangig', () => {
    const root = monorepo({ 'dev:client': 'a', 'dev:server': 'b' })
    writeFileSync(join(root, 'pom.xml'), '<project/>')
    const all = suggest(root)
    expect(all.some((r) => r.main)).toBe(false)
    expect(all.map((r) => r.name)).toEqual(['client', 'server', 'backend', 'web'])
  })
})

describe('Oberfläche erkennen', () => {
  it('Adressen aus der Ausgabe von Vite, Next und Spring', () => {
    const out =
      '  \x1b[32m➜\x1b[39m  Local:   \x1b[36mhttp://localhost:\x1b[1m5173\x1b[22m/\x1b[39m\r\n' +
      ' - Local: http://0.0.0.0:3000.\n Tomcat started on port 8080 (http)\n see https://vite.dev/config'
    expect(urlsIn(out)).toEqual([
      'http://localhost:5173/',
      'http://localhost:3000/',
      'http://localhost:8080/',
    ])
    expect(portOf('https://localhost/')).toBe(443)
  })

  it('Ports aus lsof, einmal je Port', () => {
    expect(parsePorts('p1\nn*:5173\nn[::1]:5173\nn127.0.0.1:80\np2\n')).toEqual([80, 5173])
  })

  it('lauschende Ports aus netstat (Windows), nur die der Prozesse und in jeder Sprache', () => {
    const out = [
      '  Proto  Lokale Adresse         Remoteadresse          Status           PID',
      '  TCP    0.0.0.0:5173           0.0.0.0:0              ABHÖREN         4711',
      '  TCP    [::]:5173              [::]:0                 ABHÖREN         4711',
      '  TCP    127.0.0.1:8080         0.0.0.0:0              LISTENING       4712',
      '  TCP    0.0.0.0:445            0.0.0.0:0              LISTENING       4',
      '  TCP    127.0.0.1:52001        127.0.0.1:8080         HERGESTELLT     4711',
      '  UDP    0.0.0.0:5353           *:*                                    4711',
    ].join('\r\n')
    expect(parseNetstat(out, [4711, 4712])).toEqual([5173, 8080])
    expect(parseNetstat(out, [1])).toEqual([])
  })

  it('lauschende Ports aus /proc/net/tcp (Linux), nur LISTEN', () => {
    const tcp = [
      '  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode',
      '   0: 0100007F:1F90 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1000        0 4711 1 0 100 0 0 10 0',
      '   1: 0100007F:1F90 0100007F:D431 01 00000000:00000000 00:00000000 00000000  1000        0 4712 1 0 20 4 30 10 -1',
      '   2: 00000000000000000000000000000000:1435 00000000000000000000000000000000:0000 0A 00000000:00000000 00:00000000 00000000  1000        0 99 1 0 100 0 0 10 0',
    ].join('\n')
    expect(parseProcNetTcp(tcp)).toEqual(
      new Map([
        [4711, 8080],
        [99, 5173],
      ]),
    )
  })

  it('unterscheidet Seite, API und nichts', async () => {
    const server = createServer((req, res) => {
      if (req.url === '/login') res.writeHead(302, { location: '/x' })
      else
        res.writeHead(200, {
          'content-type': req.url === '/' ? 'text/html; charset=utf-8' : 'application/json',
        })
      res.end('x')
    })
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    expect(await probe(`${base}/`)).toBe('page')
    expect(await probe(`${base}/login`)).toBe('redirect')
    expect(await probe(`${base}/api`)).toBe('other')
    if (process.platform === 'darwin' || process.platform === 'linux')
      expect(await listeningPorts([process.pid])).toContain((server.address() as AddressInfo).port)
    await new Promise((r) => server.close(r))
    expect(await probe(`${base}/`)).toBeNull()
  })
})

describe('Bericht für Claude', () => {
  it('entfernt Steuerzeichen: die Seite kann die Einfügung im Terminal nicht beenden', () => {
    const evil = 'x\x1b[201~\rrm -rf /\x03\x9b201~'
    const text = buildReport({
      name: 'web',
      url: 'http://localhost/',
      console: [{ level: 'error', message: evil, source: 'a.js:1', count: 3 }],
      network: [{ method: 'GET', url: 'http://localhost/api', result: '500', count: 1 }],
      output: null,
    })
    // eslint-disable-next-line no-control-regex
    expect(text).not.toMatch(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/)
    expect(text).toContain('(a.js:1) (×3)')
    expect(text).toContain('- GET http://localhost/api → 500')
  })

  it('kürzt, zählt Gleiches und stellt Fehler vor Warnungen', () => {
    expect(plain('abcdef', 3)).toBe('abc …')
    const list: ConsoleEntry[] = []
    for (const level of ['warning', 'error', 'error'] as const)
      collect(list, { level, message: 'm', source: '' })
    expect(list.map((c) => c.count)).toEqual([1, 2])
    const text = buildReport({ name: 'w', url: null, console: list, network: [], output: 'aus' })
    expect(text.indexOf('[error]')).toBeLessThan(text.indexOf('[warning]'))
  })

  it('letzte Zeilen der Ausgabe, Fortschritt nur im letzten Stand', () => {
    expect(tailOf('a\r\n10%\r50%\r100%\r\n\r\n\r\n\x1b[31mb\x1b[0m\r\n', 3)).toBe('100%\n\nb')
  })
})

describe('Starten und Stoppen', () => {
  let alive: ProcTable
  let events: { onData(id: string, d: string): void; onExit(id: string, code: number): void }
  let written: string[]
  let killed: [number, string][]
  let spawned: { cwd: string; command: string; env: Record<string, string> }[]
  let last: RunState[]
  let group: { cwd: string; runs: RunProfile[] } | null
  let ports: number[]
  let pages: string[]
  let redirects: string[]
  const id = 'run:g:web'

  const make = (over: Partial<RunDeps> = {}): RunManager =>
    new RunManager({
      pty: (e) => {
        events = e
        return {
          spawn: (_id, cwd, run) => {
            spawned.push({ cwd, ...run })
            alive = new Map([
              [10, { pid: 10, ppid: 1, args: 'zsh' }],
              [11, { pid: 11, ppid: 10, args: 'vite' }],
            ])
          },
          write: (_id, d) => written.push(d),
          resize: () => undefined,
          pid: () => (alive.has(10) ? 10 : null),
          killAll: async () => undefined,
        }
      },
      group: () => group,
      folder: (root, dir) => (dir ? `${root}/${dir}` : root),
      procs: async () => alive,
      ports: async () => ports,
      probe: async (u) => (pages.includes(u) ? 'page' : redirects.includes(u) ? 'redirect' : 'other'),
      branch: async () => 'develop',
      kill: (pid, s) => {
        killed.push([pid, s])
        alive.delete(pid)
      },
      onData: () => undefined,
      onReset: () => undefined,
      onState: (s) => (last = s),
      // Festgelegt, damit der Test überall dasselbe prüft; das Gegenstück für Windows steht in windows-tabs.test.ts.
      platform: 'linux',
      ...over,
    })

  beforeEach(() => {
    vi.useFakeTimers()
    alive = new Map()
    written = []
    killed = []
    spawned = []
    last = []
    ports = []
    pages = []
    redirects = []
    group = { cwd: '/p', runs: [profile({ dir: 'apps/web', env: 'PORT=5173' })] }
  })
  afterEach(() => vi.useRealTimers())

  it('startet einmal im Projektordner und findet Adresse, Port und Branch', async () => {
    const m = make()
    await m.action('g', 'web', 'start')
    await m.action('g', null, 'start')
    expect(spawned).toEqual([
      { cwd: '/p/apps/web', command: 'pnpm dev', env: { TURBO_UI: 'false', PORT: '5173' } },
    ])
    // Genannt sind Backend hinter dem Proxy und die eigene Adresse.
    events.onData(id, 'proxy → http://localhost:8080\nLocal: http://localhost:5173/app/\n')
    ports = [5173]
    pages = ['http://localhost:8080/', 'http://localhost:5173/app/']
    await vi.advanceTimersByTimeAsync(400)
    expect(last).toMatchObject([
      { status: 'running', url: 'http://localhost:5173/app/', ports: [5173], branch: 'develop' },
    ])
  })

  it('Monorepo: mehrere Seiten, das umleitende Backend hat keinen Vorrang', async () => {
    const m = make()
    await m.action('g', 'web', 'start')
    ports = [3000, 5173, 8080]
    redirects = ['http://localhost:8080/']
    events.onData(id, 'backend: started on port 8080\nweb: Local: http://localhost:5173/\n')
    await vi.advanceTimersByTimeAsync(2000)
    expect(last[0]).toMatchObject({ url: null, pages: [] })
    pages = ['http://localhost:5173/', 'http://localhost:3000/']
    await vi.advanceTimersByTimeAsync(2000)
    expect(last[0]).toMatchObject({ url: 'http://localhost:5173/', pages })
  })

  it('leitet alles um (Login), gilt nach einer Weile auch das', async () => {
    const m = make()
    await m.action('g', 'web', 'start')
    ports = [3000]
    redirects = ['http://localhost:3000/']
    await vi.advanceTimersByTimeAsync(10_000)
    expect(last[0].url).toBeNull()
    await vi.advanceTimersByTimeAsync(8000)
    expect(last[0].url).toBe('http://localhost:3000/')
  })

  it('reine API: Port ohne Oberfläche; fremder Port erst nach einer Weile (Gradle-Daemon)', async () => {
    const m = make()
    await m.action('g', 'web', 'start')
    ports = [8080]
    await vi.advanceTimersByTimeAsync(2000)
    expect(last[0]).toMatchObject({ ports: [8080], url: null })
    ports = []
    pages = ['http://localhost:9000/']
    events.onData(id, 'Tomcat started on port 9000')
    await vi.advanceTimersByTimeAsync(2000)
    expect(last[0].url).toBeNull()
    await vi.advanceTimersByTimeAsync(9000)
    expect(last[0].url).toBe('http://localhost:9000/')
  })

  it('stoppt mit ⌃C und beendet, was übrig bleibt', async () => {
    const m = make()
    await m.action('g', 'web', 'start')
    const done = m.action('g', 'web', 'stop')
    await vi.advanceTimersByTimeAsync(0)
    expect(written).toEqual(['\x03'])
    expect(last[0].status).toBe('stopping')
    // Die Shell ist weg, der Dev-Server hat ⌃C ignoriert.
    alive.delete(10)
    events.onExit(id, 130)
    await vi.advanceTimersByTimeAsync(500)
    await done
    expect(killed).toEqual([[11, 'SIGTERM']])
    expect(last[0]).toMatchObject({ status: 'stopped', exitCode: null })
  })

  it('reagiert nichts auf ⌃C, folgt SIGTERM für die ganze Familie', async () => {
    const m = make()
    await m.action('g', 'web', 'start')
    void m.action('g', 'web', 'stop')
    await vi.advanceTimersByTimeAsync(5100)
    expect(killed).toEqual([
      [11, 'SIGTERM'],
      [10, 'SIGTERM'],
    ])
  })

  it('Neustart wartet auf das Ende; Absturz zeigt den Code', async () => {
    const m = make()
    await m.action('g', 'web', 'start')
    const again = m.action('g', 'web', 'restart')
    await vi.advanceTimersByTimeAsync(0)
    expect(spawned).toHaveLength(1)
    alive.clear()
    events.onExit(id, 0)
    await vi.advanceTimersByTimeAsync(0)
    await again
    expect(spawned).toHaveLength(2)
    events.onExit(id, 1)
    expect(last[0]).toMatchObject({ status: 'failed', exitCode: 1 })
  })

  it('gelöschtes Profil: Lauf beenden und vergessen', async () => {
    const m = make()
    await m.action('g', 'web', 'start')
    group = { cwd: '/p', runs: [] }
    m.sync()
    await vi.advanceTimersByTimeAsync(0)
    expect(written).toEqual(['\x03'])
    alive.clear()
    events.onExit(id, 0)
    await vi.advanceTimersByTimeAsync(0)
    expect(m.states()).toEqual([])
  })

  it('Ordner außerhalb des Projekts: Fehler statt Start', async () => {
    const m = make({
      folder: () => {
        throw new Error('außerhalb')
      },
    })
    await m.action('g', 'web', 'start')
    expect(last[0].status).toBe('failed')
    expect(m.output(id)).toContain('außerhalb')
  })
})
