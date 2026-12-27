import { existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseRemote } from '../src/main/git/remotes'
import { createApi, type ApiDeps } from '../src/main/plugins/api'
import { PluginStorage } from '../src/main/plugins/data'
import { writeNew } from '../src/main/plugins/saveFile'
import { hostMatches, parseManifest, resolveViewUrl } from '../src/main/plugins/manifest'
import { PluginProcess, type ForkHost, type ProcessDeps } from '../src/main/plugins/PluginProcess'
import { PluginService, type ServiceDeps } from '../src/main/plugins/PluginService'
import type { HostMessage } from '../src/main/plugins/protocol'
import { parseViewModel } from '../src/main/plugins/viewModel'
import { normalizeStore, Store } from '../src/main/store'

const base = { id: 'acme.demo', version: '1.0.0', apiVersion: 1, name: 'Demo', main: 'main.mjs' }
const tmp = (): string => mkdtempSync(join(tmpdir(), 'stw-plugins-'))

describe('Manifest', () => {
  it('lehnt unbrauchbare Köpfe ab', () => {
    for (const raw of [
      null,
      [],
      {},
      { ...base, id: 'Demo' },
      { ...base, id: '../x.y' },
      { ...base, apiVersion: 2 },
      { ...base, version: 'neu' },
      { ...base, main: '../main.js' },
      { ...base, main: '/etc/passwd' },
      { ...base, permissions: ['alles'] },
      { ...base, permissions: ['exec:/bin/sh'] },
      { ...base, permissions: ['exec:gh; rm'] },
    ])
      expect(parseManifest(raw).manifest, JSON.stringify(raw)).toBeNull()
    expect(parseManifest({ ...base, apiVersion: 2 }).error).toMatch(/API 2/)
  })

  it('lässt fehlerhafte Beiträge aus und behält den Rest', () => {
    const r = parseManifest({
      ...base,
      contributes: {
        views: [
          { id: 'a', type: 'list', title: 'A', when: { remoteHosts: ['github.com'] } },
          { id: 'a', type: 'list' },
          { id: 'b', type: 'webview' },
          { id: 'c', type: 'webview', entry: 'ui/../../x.html' },
          { id: 'd', type: 'url', url: 'javascript:alert(1)' },
          { id: 'e', type: 'url', url: 'https://x.de/{project.name}' },
          { id: 'f', type: 'url', url: 'https://x.de/', hosts: ['x.de', 'a/b'] },
        ],
        statusItems: [{ id: 's', view: 'weg' }],
        settings: [
          { key: 'n', type: 'number', default: 'x' },
          { key: 'token', type: 'secret' },
        ],
      },
    })
    expect(r.manifest!.views.map((v) => v.id)).toEqual(['a', 'f'])
    expect(r.manifest!.views[0]).toMatchObject({ remoteHosts: ['github.com'], scope: 'project' })
    expect(r.manifest!.views[1].hosts).toEqual(['x.de'])
    expect(r.manifest!.statusItems).toEqual([{ id: 's', view: null }])
    expect(r.manifest!.settings).toMatchObject([{ key: 'n', default: 0 }])
    expect(r.warnings).toHaveLength(6)
  })

  it('baut Adressen eingebetteter Websites sicher zusammen', () => {
    const v = { url: 'https://x.de/p/{project.name}?q={settings.q}', hosts: [] }
    expect(resolveViewUrl(v, { q: 'a&b' }, { name: 'a/../b' })).toEqual({
      url: 'https://x.de/p/a%2F..%2Fb?q=a%26b',
      hosts: ['x.de'],
    })
    expect(resolveViewUrl(v, { q: '' }, { name: 'a' })).toBeNull()
    const b = { url: '{settings.base}/board', hosts: [] }
    expect(resolveViewUrl(b, { base: 'https://jira.acme.de/' }, null)?.url).toBe('https://jira.acme.de/board')
    for (const bad of ['file:///etc', 'http://acme.de', 'javascript:1', 'https://u:p@x.de'])
      expect(resolveViewUrl(b, { base: bad }, null), bad).toBeNull()
    expect(hostMatches('a.acme.de', ['*.acme.de'])).toBe(true)
    expect(hostMatches('bacme.de', ['*.acme.de'])).toBe(false)
  })
})

describe('Remotes', () => {
  it('entfernt Zugangsdaten und erkennt Host und Pfad', () => {
    for (const raw of [
      'https://user:geheim@github.com/acme/app.git',
      'git@github.com:acme/app.git',
      'ssh://git@github.com/acme/app.git',
    ]) {
      const r = parseRemote('origin', raw)!
      expect(r).toMatchObject({ host: 'github.com', path: 'acme/app' })
      expect(r.url).not.toMatch(/geheim|@/)
    }
    expect(parseRemote('o', 'https://gitlab.com/a/b/c')).toMatchObject({ path: 'a/b/c' })
    expect(parseRemote('o', '/srv/git/app')).toBeNull()
    expect(parseRemote('o', 'C:/git/app')).toBeNull()
  })
})

describe('API', () => {
  const opened: string[] = []
  const deps: ApiDeps = {
    project: async () => null,
    projects: async () => [],
    folder: (g) => (g === 'g1' ? tmpdir() : null),
    tabs: () => [],
    openTerminal: (o) => void opened.push(o.command),
    confirm: async () => true,
    openExternal: () => undefined,
    saveFile: async (o) => {
      saved.push(o)
      return `/x/${o.name}`
    },
  }
  const saved: { name: string; data: Buffer; start: string | null }[] = []
  const data = {
    settings: () => ({}),
    storageGet: () => undefined,
    storageSet: () => undefined,
    secretGet: async () => 'geheim',
    secretSet: async () => undefined,
  }
  const api = (p: string[]): ReturnType<typeof createApi> => createApi(p, deps, data)

  it('verlangt das passende Recht', async () => {
    for (const [method, ...args] of [
      ['projects.list'],
      ['projects.get', 'g1'],
      ['tabs.list'],
      ['secrets.get', 'a'],
      ['ui.openTerminal', { command: ['ls'] }],
      ['exec', 'node', ['-v']],
    ] as const)
      await expect(api([])(method, [...args]), method).rejects.toThrow()
    await expect(api(['exec:gh'])('exec', ['node', []])).rejects.toThrow()
    await expect(api(['exec:node'])('exec', ['node', [], { groupId: 'g1' }])).rejects.toThrow()
    await expect(api([])('constructor', [])).rejects.toThrow(/unknown call/)
  })

  it('speichert Dateien nur mit sauberem Namen, Start im Projekt nur mit Recht', async () => {
    saved.length = 0
    expect(await api([])('ui.saveFile', [{ name: 'a.svg', data: '<svg/>' }])).toBe('/x/a.svg')
    expect(saved[0]).toMatchObject({ name: 'a.svg', start: null })
    expect(saved[0].data.toString()).toBe('<svg/>')
    await api(['project:read'])('ui.saveFile', [
      { name: 'b.png', data: 'AAEC', encoding: 'base64', groupId: 'g1' },
    ])
    expect(saved[1].data).toEqual(Buffer.from([0, 1, 2]))
    expect(saved[1].start).toBe(tmpdir())
    await api([])('ui.saveFile', [{ name: 'c.png', data: '', groupId: 'g1' }])
    expect(saved[2].start).toBeNull()
    for (const name of ['../x.svg', '.zshrc', 'a/b.svg', 'a\\b', '', 'x\u0000y', 'a:b'])
      await expect(api([])('ui.saveFile', [{ name, data: '' }]), name).rejects.toThrow()
    await expect(api([])('ui.saveFile', [{ name: 'a.svg', data: 1 }])).rejects.toThrow()
  })

  it('führt Programme ohne Shell aus und begrenzt die Zeit', async () => {
    const run = api(['exec:node'])
    expect(await run('exec', ['node', ['-p', '"$HOME;x"']])).toMatchObject({ code: 0, stdout: '$HOME;x\n' })
    expect(await run('exec', ['node', ['-e', 'setInterval(()=>{},1e3)'], { timeoutMs: 500 }])).toMatchObject({
      code: null,
    })
    expect(await api(['exec:gibt-es-nicht'])('exec', ['gibt-es-nicht', []])).toMatchObject({ code: null })
  })

  it('quotet Terminal-Befehle je Argument', async () => {
    await api(['terminal:create'])('ui.openTerminal', [
      { groupId: 'g1', command: ['gh', 'run', '1; rm -rf ~', 'a\rb'] },
    ])
    expect(opened).toEqual(["gh run '1; rm -rf ~' 'a b'"])
  })
})

describe('PluginProcess', () => {
  beforeEach(() => void vi.useFakeTimers())
  afterEach(() => void vi.useRealTimers())

  type On = Parameters<ForkHost>[0]
  function setup(reply: (m: HostMessage, on: On) => void, onCall: ProcessDeps['onCall'] = async () => null) {
    const forks: { on: On; sent: HostMessage[]; killed: boolean }[] = []
    const states: string[] = []
    const proc = new PluginProcess({
      fork: (on) => {
        const f = { on, sent: [] as HostMessage[], killed: false }
        forks.push(f)
        return {
          post: (m) => {
            f.sent.push(m)
            queueMicrotask(() => reply(m, on))
          },
          kill: () => void (f.killed = true),
        }
      },
      init: () => ({ id: 'a.b', main: '/x', lang: 'de', dataDir: '/tmp/x', texts: {} }),
      onCall,
      onEvent: () => undefined,
      onLog: () => undefined,
      onState: (s) => void states.push(s),
    })
    return { proc, forks, states }
  }
  const polite = (m: HostMessage, on: On): void => {
    if (m.t === 'init') on.message({ t: 'ready' })
    if (m.t === 'call') on.message({ t: 'result', id: m.id, ok: true, value: m.method })
    if (m.t === 'ping') on.message({ t: 'pong', id: m.id })
  }

  it('startet einmal und beantwortet Aufrufe', async () => {
    const { proc, forks } = setup(polite)
    expect(await Promise.all([proc.call('a', []), proc.call('b', [])])).toEqual(['a', 'b'])
    expect(forks).toHaveLength(1)
  })

  it('beendet einen hängenden Prozess, aber keinen langsamen Aufruf', async () => {
    const slow = setup((m, on) => m.t !== 'call' && polite(m, on))
    const a = expect(slow.proc.call('x', [], 1000)).rejects.toThrow()
    await vi.advanceTimersByTimeAsync(7000)
    await a
    expect(slow.forks[0].killed).toBe(false)

    const hung = setup((m, on) => m.t === 'init' && polite(m, on))
    const b = expect(hung.proc.call('x', [], 1000)).rejects.toThrow()
    await vi.advanceTimersByTimeAsync(7000)
    await b
    expect(hung.forks[0].killed).toBe(true)
  })

  it('wartet, solange das Plugin den Nutzer fragt', async () => {
    let answer: (v: unknown) => void = () => undefined
    const s = setup(
      (m, on) => {
        if (m.t === 'init') on.message({ t: 'ready' })
        if (m.t === 'call') {
          on.message({ t: 'call', id: 1, method: 'ui.confirm', args: [] })
          s.callId = m.id
        }
        if (m.t === 'result') on.message({ t: 'result', id: s.callId, ok: true, value: 'fertig' })
      },
      () => new Promise((r) => (answer = r)),
    ) as ReturnType<typeof setup> & { callId: number }
    const r = s.proc.call('x', [], 1000)
    await vi.advanceTimersByTimeAsync(60_000)
    answer(true)
    expect(await r).toBe('fertig')
  })

  it('hält nach drei Abstürzen an; Ausschalten setzt zurück', async () => {
    const { proc, forks, states } = setup((m, on) => {
      if (m.t === 'init') on.message({ t: 'ready' })
      if (m.t === 'call') on.exit(1)
    })
    for (let i = 0; i < 3; i++) await expect(proc.call('x', [])).rejects.toThrow()
    expect(states.at(-1)).toBe('failed')
    await expect(proc.call('x', [])).rejects.toThrow()
    expect(forks).toHaveLength(3)
    proc.stop()
    await expect(proc.call('x', [])).rejects.toThrow()
    expect(forks).toHaveLength(4)
  })

  it('meldet einen Fehler beim Start, ohne es endlos zu versuchen', async () => {
    const { proc, forks } = setup((m, on) => m.t === 'init' && on.message({ t: 'fatal', error: 'kaputt' }))
    await expect(proc.call('x', [])).rejects.toThrow('kaputt')
    await expect(proc.call('x', [])).rejects.toThrow('kaputt')
    expect(forks).toHaveLength(1)
  })
})

describe('Ansichtsdaten', () => {
  it('begrenzt und säubert, was ein Plugin liefert', () => {
    const vm = parseViewModel({
      refreshMs: 1,
      message: { kind: 'x', text: 'Hallo' },
      sections: [
        {
          id: 's',
          items: [
            {
              id: 'a',
              title: 1,
              status: 'böse',
              url: 'javascript:1',
              actions: [{ id: 'x' }, { id: 'y', label: 'Y' }],
            },
            { title: 'ohne id' },
            ...Array.from({ length: 900 }, (_, i) => ({ id: `n${i}`, title: 'x' })),
          ],
        },
      ],
    })
    expect(vm).toMatchObject({ refreshMs: 2000, message: { kind: 'info' } })
    const { items } = vm.sections[0]
    expect(items.length).toBeLessThanOrEqual(500)
    expect(items[0]).toMatchObject({ title: '1', actions: [{ id: 'y', primary: false }] })
    expect(items[0].status).toBeUndefined()
    expect(items[0].url).toBeUndefined()
    for (const bad of [null, 1, 'x', [], { sections: {} }]) expect(parseViewModel(bad).sections).toEqual([])
  })
})

const crypto = {
  available: async () => true,
  encrypt: async (s: string) => Buffer.from(`k${s}`).toString('base64'),
  decrypt: async (s: string) => Buffer.from(s, 'base64').toString().slice(1),
}

describe('Daten eines Plugins', () => {
  it('speichert Werte und Zugangsdaten getrennt, nie im Klartext', async () => {
    const dir = join(tmp(), 'd')
    const s = new PluginStorage(dir, crypto)
    s.set('__proto__', { a: 1 })
    s.set('x', [1])
    await Promise.all([s.setSecret('token', 'geheim'), s.setSecret('b', 'c')])
    expect(await s.secret('b')).toBe('c')
    expect(s.get('x')).toEqual([1])
    expect(s.get('__proto__')).toEqual({ a: 1 })
    expect(s.get('toString')).toBeUndefined()
    expect(await s.secret('token')).toBe('geheim')
    expect(readFileSync(join(dir, 'secrets.json'), 'utf8')).not.toContain('geheim')
    expect(() => s.set('big', 'x'.repeat(2e6))).toThrow()
    const locked = new PluginStorage(dir, { ...crypto, available: async () => false })
    await expect(locked.setSecret('b', 'c')).rejects.toThrow()
    await s.setSecret('token', null)
    expect(s.hasSecret('token')).toBe(false)
  })
})

describe('PluginService', () => {
  const dark = { colors: { bg: '#282a36', text: '#f8f8f2', accent: '#bd93f9' } }
  function setup() {
    const userData = tmp()
    const dir = join(userData, 'quelle')
    mkdirSync(join(dir, 'ui'), { recursive: true })
    mkdirSync(join(dir, 'locales'))
    writeFileSync(join(dir, 'ui', 'index.html'), '<p>')
    writeFileSync(join(dir, 'locales', 'de.json'), '{"t":"Titel"}')
    const write = (over: object): void =>
      writeFileSync(
        join(dir, 'stellwerk.plugin.json'),
        JSON.stringify({
          ...base,
          permissions: ['exec:gh'],
          contributes: {
            views: [
              { id: 'ui', type: 'webview', entry: 'ui/index.html', title: '%t%' },
              { id: 'ci', type: 'list', title: 'CI', when: { remoteHosts: ['github.com'] } },
            ],
            themes: [{ id: 'dunkel', label: '%t%', dark }],
            settings: [{ key: 'n', type: 'number', default: 5 }],
          },
          ...over,
        }),
      )
    write({})
    const store = new Store(join(userData, 'state.json'))
    const deps: ServiceDeps = {
      store,
      userData,
      builtinDir: join(userData, 'keine'),
      lang: () => 'de',
      api: {
        project: async (id: string) => ({
          id,
          name: id,
          folder: '/',
          branch: null,
          remotes: id === 'g1' ? [parseRemote('o', 'git@github.com:a/b')!] : [],
        }),
      } as unknown as ApiDeps,
      fork: () => () => ({ post: () => undefined, kill: () => undefined }),
      crypto,
      onChange: () => undefined,
      onHalt: () => undefined,
      onViewRefresh: () => undefined,
      onWebviewMessage: () => undefined,
    }
    return { service: new PluginService(deps), deps, dir, store, write }
  }

  it('nimmt einen Ordner auf, übersetzt Titel und blendet Ansichten nach Remote ein', async () => {
    const { service, dir } = setup()
    service.add('acme.demo', dir, { source: 'folder', path: dir, repo: null })
    await service.groupsChanged([
      { id: 'g1', cwd: '/' },
      { id: 'g2', cwd: '/' },
    ])
    const s = service.state()
    expect(s.plugins).toMatchObject([{ state: 'ready', themes: ['Titel'] }])
    expect(s.views).toMatchObject([
      {
        key: 'plugin:acme.demo/ui',
        title: 'Titel',
        groups: null,
        src: 'stellwerk-plugin://acme.demo/ui/index.html',
      },
      { key: 'plugin:acme.demo/ci', groups: ['g1'] },
    ])
    expect(service.themes().map((x) => x.id)).toEqual(['acme.demo/dunkel'])
  })

  it('verlangt neue Zustimmung, wenn das Manifest mehr Rechte will', () => {
    const { service, dir, write, deps } = setup()
    service.add('acme.demo', dir, { source: 'folder', path: dir, repo: null })
    write({ permissions: ['exec:gh', 'secrets'] })
    service.reload('acme.demo')
    expect(service.state()).toMatchObject({ plugins: [{ state: 'consent' }], views: [] })
    expect(service.newPermissions('acme.demo')).toEqual(['secrets'])
    service.setEnabled('acme.demo', true)
    expect(service.state().plugins[0].state).toBe('ready')
    // Auch nach einem Neustart.
    const again = new PluginService(deps)
    again.load()
    expect(again.state().plugins[0].state).toBe('ready')
  })

  it('gibt nur Dateien aus dem Plugin-Ordner heraus', () => {
    const { service, dir } = setup()
    service.add('acme.demo', dir, { source: 'folder', path: dir, repo: null })
    expect(service.file('acme.demo', 'ui/index.html')).toBe(join(dir, 'ui/index.html'))
    expect(() => service.file('acme.demo', '../state.json')).toThrow()
    // Ein echter Ordner außerhalb (`/etc` gibt es unter Windows nicht); `junction` braucht dort keine Rechte.
    const outside = tmp()
    writeFileSync(join(outside, 'hosts'), 'x')
    symlinkSync(outside, join(dir, 'ui', 'etc'), 'junction')
    expect(existsSync(join(dir, 'ui', 'etc', 'hosts'))).toBe(true)
    expect(() => service.file('acme.demo', 'ui/etc/hosts')).toThrow()
    service.setEnabled('acme.demo', false)
    expect(service.file('acme.demo', 'ui/index.html')).toBeNull()
  })

  it('zeigt kaputte Plugins und lässt den Ordner beim Entfernen liegen', () => {
    const { service, dir, store } = setup()
    service.add('acme.demo', dir, { source: 'folder', path: dir, repo: null })
    writeFileSync(join(dir, 'stellwerk.plugin.json'), '{')
    service.reload('acme.demo')
    expect(service.state().plugins).toMatchObject([{ id: 'acme.demo', state: 'invalid' }])
    service.remove('acme.demo')
    expect(service.state().plugins).toEqual([])
    expect(store.data.plugins).toEqual({})
    expect(existsSync(dir)).toBe(true)
  })

  it('Store behält Plugins und Einstellungen über das Laden', () => {
    const rec = { source: 'folder', enabled: true, permissions: ['exec:gh'], path: '/x', repo: null }
    const s = normalizeStore({
      plugins: { 'a.b': rec, '../x': rec, 'c.d': { source: 'folder' } },
      pluginSettings: { 'a.b': { n: 1, o: {} } },
    })
    expect(s.plugins).toEqual({ 'a.b': rec })
    expect(s.pluginSettings).toEqual({ 'a.b': { n: 1 } })
  })
})

describe('Sprachserver aus Plugins', () => {
  it('nimmt nur Programme mit Zustimmung über exec:<programm>', () => {
    const r = parseManifest({
      ...base,
      main: undefined,
      permissions: ['exec:zls'],
      contributes: {
        languageServers: [
          {
            id: 'zig',
            name: 'Zig',
            languages: ['zig'],
            extensions: ['.zig', 'bad/../x'],
            command: 'zls',
            args: ['--stdio'],
            rootPatterns: ['build.zig'],
          },
          { id: 'ohne-recht', languages: ['x'], command: 'other' },
          { id: 'pfad', languages: ['x'], command: '/bin/sh' },
          { id: 'ohne-sprache', languages: [], command: 'zls' },
        ],
      },
    })
    expect(r.manifest?.languageServers.map((l) => l.id)).toEqual(['zig'])
    expect(r.manifest?.languageServers[0].extensions).toEqual(['.zig'])
    expect(r.warnings.join('\n')).toMatch(/exec:other/)
  })
})

describe('writeNew', () => {
  it('überschreibt nie, sondern zählt hoch', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sw-save-'))
    const a = await writeNew(dir, 'schema.svg', Buffer.from('1'))
    const b = await writeNew(dir, 'schema.svg', Buffer.from('2'))
    const c = await writeNew(dir, 'schema.svg', Buffer.from('3'))
    expect([a, b, c]).toEqual([join(dir, 'schema.svg'), join(dir, 'schema 2.svg'), join(dir, 'schema 3.svg')])
    expect(readFileSync(a, 'utf8')).toBe('1')
    expect(readFileSync(c, 'utf8')).toBe('3')
  })
})
