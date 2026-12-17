import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ProcTable } from '../src/main/inspect/ProcessTree'
import { readBuilders } from '../src/main/files/builders'
import { normalizeStore } from '../src/main/store'
import { listeningPorts, parsePorts, portOf, probe, urlsIn } from '../src/main/run/detect'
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

  it('Vorschläge: Start-Aufgabe je Werkzeug, ohne vorhandene', () => {
    const root = mkdtempSync(join(tmpdir(), 'sw-run-'))
    mkdirSync(join(root, 'apps/web'), { recursive: true })
    mkdirSync(join(root, 'apps/api'), { recursive: true })
    writeFileSync(join(root, 'package.json'), '{"scripts":{"build":"x","start":"y","dev":"turbo dev"}}')
    writeFileSync(join(root, 'apps/web/package.json'), '{"scripts":{"dev":"vite"}}')
    writeFileSync(join(root, 'apps/api/pom.xml'), '<artifactId>spring-boot-maven-plugin</artifactId>')
    writeFileSync(join(root, 'go.mod'), 'module x')
    writeFileSync(join(root, 'compose.yml'), '')
    const tools = readBuilders(root, (s) => s)
    const all = suggestRuns(root, 'nova', tools, [])
    expect(all.map((r) => [r.name, r.command, r.dir])).toEqual([
      ['nova', 'npm run dev', ''],
      ['api', 'mvn spring-boot:run', 'apps/api'],
      ['web', 'npm run dev', 'apps/web'],
      ['Docker', 'docker compose up', ''],
    ])
    const have = [profile({ command: 'npm run dev', dir: 'apps/web' })]
    expect(suggestRuns(root, 'nova', tools, have).map((r) => r.name)).not.toContain('web')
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
    expect(await probe(`${base}/login`)).toBe('page')
    expect(await probe(`${base}/api`)).toBe('other')
    if (process.platform === 'darwin')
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
      probe: async (u) => (pages.includes(u) ? 'page' : 'other'),
      branch: async () => 'develop',
      kill: (pid, s) => {
        killed.push([pid, s])
        alive.delete(pid)
      },
      onData: () => undefined,
      onReset: () => undefined,
      onState: (s) => (last = s),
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
    group = { cwd: '/p', runs: [profile({ dir: 'apps/web', env: 'PORT=5173' })] }
  })
  afterEach(() => vi.useRealTimers())

  it('startet einmal im Projektordner und findet Adresse, Port und Branch', async () => {
    const m = make()
    await m.action('g', 'web', 'start')
    await m.action('g', null, 'start')
    expect(spawned).toEqual([{ cwd: '/p/apps/web', command: 'pnpm dev', env: { PORT: '5173' } }])
    // Genannt sind Backend hinter dem Proxy und die eigene Adresse.
    events.onData(id, 'proxy → http://localhost:8080\nLocal: http://localhost:5173/app/\n')
    ports = [5173]
    pages = ['http://localhost:8080/', 'http://localhost:5173/app/']
    await vi.advanceTimersByTimeAsync(400)
    expect(last).toMatchObject([
      { status: 'running', url: 'http://localhost:5173/app/', ports: [5173], branch: 'develop' },
    ])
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
