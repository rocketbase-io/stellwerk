import { execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync, existsSync, readdirSync } from 'node:fs'
import { connect, createServer as createTcpServer, type AddressInfo, type Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  commandLine,
  hostCommand,
  hostKey,
  hostLabel,
  normalizeHost,
  parseDevContainerUp,
  runScript,
  sameHost,
  splitSshTarget,
  sshConfigHosts,
  terminalScript,
  type HostRef,
  type HostState,
} from '../src/shared/host'
import { decode, dispatch, encode, Peer, READY_MARK, remoteProxy } from '../src/main/host/rpc'
import { classifyFailure, HostManager, parseProbe, type HostDeps } from '../src/main/host/HostManager'
import type { HostEvent } from '../src/main/host/services'
import { uploadEntries } from '../src/main/host/upload'

const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
async function until(check: () => boolean, ms = 8000): Promise<void> {
  const end = Date.now() + ms
  while (!check()) {
    if (Date.now() > end) throw new Error('timeout')
    await wait(20)
  }
}

describe('host description', () => {
  it('accepts only names that cannot be read as options or shell syntax', () => {
    expect(normalizeHost({ kind: 'ssh', host: 'rot' })).toEqual({ kind: 'ssh', host: 'rot' })
    expect(normalizeHost({ kind: 'ssh', host: 'me@10.0.0.2:2222' })).toEqual({
      kind: 'ssh',
      host: 'me@10.0.0.2:2222',
    })
    expect(normalizeHost({ kind: 'ssh', host: '-oProxyCommand=evil' })).toBeNull()
    expect(normalizeHost({ kind: 'ssh', host: 'a b' })).toBeNull()
    expect(normalizeHost({ kind: 'ssh', host: 'a;rm -rf' })).toBeNull()
    expect(normalizeHost({ kind: 'container', name: 'web-1' })).toEqual({ kind: 'container', name: 'web-1' })
    expect(normalizeHost({ kind: 'container', name: 'web', via: 'rot' })).toEqual({
      kind: 'container',
      name: 'web',
      via: 'rot',
    })
    expect(normalizeHost({ kind: 'container', name: '$(x)' })).toBeNull()
    expect(normalizeHost({ kind: 'container', name: 'web', via: '-x' })).toBeNull()
    expect(normalizeHost({ kind: 'wsl', distro: 'Ubuntu-24.04' })).toEqual({
      kind: 'wsl',
      distro: 'Ubuntu-24.04',
    })
    expect(normalizeHost({ kind: 'wsl', distro: 'a"b' })).toBeNull()
    expect(normalizeHost({ kind: 'local' })).toBeNull()
    expect(normalizeHost(null)).toBeNull()
  })

  it('names and compares hosts', () => {
    const a: HostRef = { kind: 'container', name: 'web', via: 'rot' }
    expect(hostKey(a)).toBe('container:rot/web')
    expect(hostLabel(a)).toBe('web @ rot')
    expect(hostKey({ kind: 'wsl', distro: 'Ubuntu' })).toBe('wsl:Ubuntu')
    expect(sameHost(a, { kind: 'container', name: 'web', via: 'rot' })).toBe(true)
    expect(sameHost(a, { kind: 'container', name: 'web' })).toBe(false)
    expect(sameHost(null, undefined)).toBe(true)
  })

  it('splits a port off an ssh target', () => {
    expect(splitSshTarget('me@host:2222')).toEqual({ dest: 'me@host', port: 2222 })
    expect(splitSshTarget('host')).toEqual({ dest: 'host', port: null })
    expect(splitSshTarget('host:99999')).toEqual({ dest: 'host:99999', port: null })
  })

  it('builds the ssh command with a shared connection and one quoted script', () => {
    const c = hostCommand({ kind: 'ssh', host: 'me@rot:2222' }, `echo 'hi' "$HOME"`, {
      tty: false,
      controlDir: '/tmp/x',
    })
    expect(c.file).toBe('ssh')
    expect(c.args).toContain('BatchMode=yes')
    expect(c.args).toContain('ControlPath=/tmp/x/%C')
    expect(c.args.slice(-5)).toEqual(['-p', '2222', '--', 'me@rot', `exec sh -c 'echo '\\''hi'\\'' "$HOME"'`])
    const tty = hostCommand({ kind: 'ssh', host: 'rot' }, 'true', { tty: true, controlDir: null })
    expect(tty.args[0]).toBe('-tt')
    expect(tty.args).not.toContain('BatchMode=yes')
    expect(tty.args.join(' ')).not.toContain('ControlPath')
  })

  it('builds container and wsl commands', () => {
    expect(hostCommand({ kind: 'container', name: 'web' }, 'ls', { tty: true, controlDir: null })).toEqual({
      file: 'docker',
      args: ['exec', '-it', 'web', 'sh', '-c', 'ls'],
    })
    const via = hostCommand({ kind: 'container', name: 'web', via: 'rot' }, `echo 'a'`, {
      tty: false,
      controlDir: null,
    })
    expect(via.file).toBe('ssh')
    // Zweimal gequotet: einmal für die Shell des Hosts, einmal für `docker exec … sh -c`.
    expect(
      execFileSync('sh', [
        '-c',
        `set -- ${via.args.at(-1)!.replace(/^exec sh -c /, '')}; printf %s "$1"`,
      ]).toString(),
    ).toBe(`exec docker exec -i web sh -c 'echo '\\''a'\\'''`)
    const wsl = hostCommand({ kind: 'wsl', distro: 'Ubuntu' }, `echo "$HOME"`, {
      tty: false,
      controlDir: null,
    })
    expect(wsl).toEqual({
      file: 'wsl.exe',
      args: ['-d', 'Ubuntu', '-e', 'sh', '-c', 'eval "$STELLWERK_SCRIPT"'],
      env: { STELLWERK_SCRIPT: `echo "$HOME"`, WSLENV: 'STELLWERK_SCRIPT/u' },
    })
    expect(commandLine({ file: 'docker', args: ['exec', 'a b'] })).toBe(`docker exec 'a b'`)
  })

  it('starts a terminal in the folder with the tab id in the environment', () => {
    const dir = mkdtempSync(join(tmpdir(), 'sw-term-'))
    const sub = join(dir, `it's here`)
    mkdirSync(sub)
    const script = terminalScript('tab-1', sub).replace(
      'exec "$s" -l',
      'pwd; echo "$STELLWERK_TAB_ID $TERM_PROGRAM"',
    )
    const out = execFileSync('sh', ['-c', script], { env: { ...process.env, SHELL: '/bin/sh' } }).toString()
    expect(out.trim().split('\n').at(-1)).toBe('tab-1 stellwerk')
    expect(out).toContain(`it's here`)
    rmSync(dir, { recursive: true })
  })

  it('runs a command in the folder with the profile environment', () => {
    const dir = mkdtempSync(join(tmpdir(), 'sw-run-'))
    const script = runScript('run:g:p', dir, 'echo "$STELLWERK_TAB_ID|$A|$B"; pwd', {
      A: "it's",
      B: '1 2',
      'BAD KEY': 'x',
    })
    const out = execFileSync('sh', ['-c', script], { env: { ...process.env, SHELL: '/bin/sh' } }).toString()
    expect(out).toContain("run:g:p|it's|1 2")
    expect(script).not.toContain('BAD KEY')
    rmSync(dir, { recursive: true })
  })

  it('works in a container as a given user and reads the result of devcontainer up', () => {
    const host: HostRef = { kind: 'container', name: 'web', user: 'node' }
    expect(hostKey(host)).toBe('container:node@web')
    expect(hostCommand(host, 'ls', { tty: false, controlDir: null }).args).toEqual([
      'exec',
      '-i',
      '-u',
      'node',
      'web',
      'sh',
      '-c',
      'ls',
    ])
    expect(normalizeHost({ kind: 'container', name: 'web', user: '-u root' })).toBeNull()
    const id = 'a'.repeat(64)
    expect(hostLabel({ kind: 'container', name: id })).toBe('aaaaaaaaaaaa')
    expect(
      parseDevContainerUp(
        `noise\n{"outcome":"success","containerId":"${id}","remoteUser":"node","remoteWorkspaceFolder":"/workspaces/x"}\n`,
      ),
    ).toEqual({ host: { kind: 'container', name: id, user: 'node' }, folder: '/workspaces/x' })
    expect(parseDevContainerUp('{"outcome":"error","message":"Docker not running"}')).toEqual({
      error: 'Docker not running',
    })
    expect(
      parseDevContainerUp('{"outcome":"success","containerId":"$(x)","remoteWorkspaceFolder":"/w"}'),
    ).toEqual({ error: '' })
    expect(parseDevContainerUp('')).toEqual({ error: '' })
  })

  it('reads named hosts from an ssh config', () => {
    expect(
      sshConfigHosts(
        `# Kommentar\nHost rot blau\n  HostName 1.2.3.4\nhost *\n  User me\nHost *.intern !x\nHost git # c\n`,
      ),
    ).toEqual(['rot', 'blau', 'git'])
  })
})

describe('rpc', () => {
  it('carries bytes, maps and sets', () => {
    const v = decode(
      encode({ a: Buffer.from([1, 2, 255]), m: new Map([['x', 1]]), s: new Set(['y']), n: null }),
    ) as {
      a: Buffer
      m: Map<string, number>
      s: Set<string>
      n: null
    }
    expect([...v.a]).toEqual([1, 2, 255])
    expect(v.m.get('x')).toBe(1)
    expect(v.s.has('y')).toBe(true)
    expect(v.n).toBeNull()
  })

  it('calls across two peers in both directions and ignores text before the mark', async () => {
    const events: unknown[] = []
    const ends: { a?: Peer } = {}
    const b: Peer = new Peer(
      (line) => ends.a!.feed(`${line}\n`),
      (m, args) =>
        dispatch(
          { math: { add: (x: number, y: number) => x + y, fail: () => Promise.reject(new Error('nope')) } },
          m,
          args,
        ),
    )
    const a = (ends.a = new Peer(
      (line) => b.feed(`${line}\n`),
      (m) => (m === 'confirm' ? true : Promise.reject(new Error('unknown'))),
      true,
    ))
    a.onEvent = (n, p) => events.push([n, p])
    a.feed(`Welcome to host\n{"n":"x","p":1}\n`)
    a.feed(`motd ${READY_MARK}\n`)
    const api = remoteProxy<{ math: { add(x: number, y: number): number; fail(): void } }>((m, args) =>
      a.call(m, args),
    )
    expect(await api.math.add(2, 3)).toBe(5)
    await expect(api.math.fail()).rejects.toThrow('nope')
    await expect(a.call('math.constructor', [])).rejects.toThrow('unknown method')
    await expect(a.call('__proto__.toString', [])).rejects.toThrow('unknown method')
    expect(await b.call('confirm', [])).toBe(true)
    b.notify('host', { type: 'x' })
    expect(events).toEqual([['host', { type: 'x' }]])
    a.close(new Error('gone'))
    await expect(a.call('math.add', [1, 1])).rejects.toThrow('gone')
  })

  it('fails waiting calls when the line closes', async () => {
    const p = new Peer(
      () => {},
      () => null,
    )
    const call = p.call('x', [])
    p.close(new Error('closed'))
    await expect(call).rejects.toThrow('closed')
  })
})

describe('host manager', () => {
  it('tells a missing login from other failures', () => {
    expect(classifyFailure('me@rot: Permission denied (publickey).')).toBe('auth')
    expect(classifyFailure('Host key verification failed.')).toBe('auth')
    expect(classifyFailure('ssh: connect to host rot port 22: Connection refused')).toBe('error')
    expect(parseProbe('hello\r\nSTELLWERK:node=/usr/bin/node\nSTELLWERK:have=0\n')).toEqual({
      node: '/usr/bin/node',
      have: '0',
    })
  })

  describe('with a host on this machine', () => {
    const base = mkdtempSync(join(tmpdir(), 'sw-host-'))
    const home = join(base, 'home')
    const project = join(base, 'project')
    const host: HostRef = { kind: 'ssh', host: 'test' }
    const states: HostState[][] = []
    const events: HostEvent[] = []
    let manager: HostManager
    let confirmed = 0

    const deps = (over: Partial<HostDeps> = {}): HostDeps => ({
      agentFile: join(base, 'agent/agent.cjs'),
      controlDir: null,
      lang: () => 'de',
      env: async () => ({ ...process.env, HOME: home }),
      confirm: async () => {
        confirmed++
        return true
      },
      offerNode: async () => false,
      // Statt ssh: dieselben Skripte in einer Shell dieses Rechners, mit eigenem Home.
      wrap: (_h, script) => ({ file: 'sh', args: ['-c', script] }),
      onEvent: (_h, e) => events.push(e),
      onState: (s) => states.push(s),
      ...over,
    })

    beforeAll(() => {
      mkdirSync(home)
      mkdirSync(join(project, 'src'), { recursive: true })
      writeFileSync(join(project, 'src/a.txt'), 'eins\n')
      execFileSync('node', ['scripts/build-agent.mjs', '--out', join(base, 'agent')], { stdio: 'ignore' })
      manager = new HostManager(deps())
    }, 120_000)

    afterAll(() => {
      manager.closeAll()
      rmSync(base, { recursive: true, force: true })
    })

    it('installs the agent, starts it and serves files', async () => {
      const api = manager.api(host)
      expect(manager.ready(host)).toBeNull()
      const info = await api.sys.info()
      expect(info.home).toBe(home)
      expect(manager.home(host)).toBe(home)
      expect(states.flat().map((s) => s.status)).toEqual(
        expect.arrayContaining(['connecting', 'installing', 'ready']),
      )
      const dirs = readdirSync(join(home, '.stellwerk-server')).filter((d) => /^[0-9a-f]{16}$/.test(d))
      expect(dirs).toHaveLength(1)
      expect(existsSync(join(home, '.stellwerk-server', dirs[0], 'agent.cjs'))).toBe(true)

      expect((await api.files.list(project)).files).toEqual(['src/a.txt'])
      const read = await api.files.read(project, 'src/a.txt')
      expect(read.kind === 'text' && read.content).toBe('eins\n')
      const hash = read.kind === 'text' ? read.hash : ''
      expect(
        await api.files.write(project, 'src/a.txt', 'zwei\n', { expectedHash: hash, bom: false }),
      ).toMatchObject({ ok: true })
      expect(readFileSync(join(project, 'src/a.txt'), 'utf8')).toBe('zwei\n')
      await expect(api.files.read(project, '../home/x')).rejects.toThrow()
      expect(manager.ready(host)).not.toBeNull()
    })

    it('reports changes, keeps deleted files and lists folders', async () => {
      const api = manager.api(host)
      await api.files.watch('g1', project)
      await wait(200)
      writeFileSync(join(project, 'src/b.txt'), 'neu')
      await until(() => events.some((e) => e.type === 'files' && e.change.groupId === 'g1'))
      await api.files.unwatch('g1')
      await api.files.trash(project, 'src/b.txt')
      expect(existsSync(join(project, 'src/b.txt'))).toBe(false)
      const trash = join(home, '.stellwerk-server/data/trash')
      expect(readdirSync(trash).flatMap((d) => readdirSync(join(trash, d)))).toEqual(['b.txt'])
      const listing = await api.browse.dir(base, false)
      expect(listing.entries.map((e) => e.name)).toEqual(expect.arrayContaining(['home', 'project']))
    })

    it('writes the group context per tab and removes what is gone', async () => {
      const api = manager.api(host)
      const dir = join(home, '.stellwerk-server/data/group-context')
      await api.claude.context({ 'tab-a': 'A', 'tab-b': 'B', '../x': 'no' })
      expect(readdirSync(dir).sort()).toEqual(['tab-a.txt', 'tab-b.txt'])
      await api.claude.context({ 'tab-b': 'B2' })
      expect(readdirSync(dir)).toEqual(['tab-b.txt'])
      expect(readFileSync(join(dir, 'tab-b.txt'), 'utf8')).toBe('B2')
    })

    it('asks stellwerk before git discards something', async () => {
      execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: project })
      execFileSync(
        'git',
        ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'init', '--allow-empty'],
        {
          cwd: project,
        },
      )
      const api = manager.api(host)
      const snap = { groupId: 'g1', root: project, tabDirs: [], busy: [] }
      const overview = (await api.git.view(snap, 'overview', [null])) as { workdirs: { path: string }[] }
      expect(overview.workdirs).toHaveLength(1)
      const wd = overview.workdirs[0].path
      const before = confirmed
      const r = (await api.git.view(snap, 'action', [{ type: 'discard', wd, paths: ['src/a.txt'] }])) as {
        ok: boolean
      }
      expect(confirmed).toBe(before + 1)
      expect(r.ok).toBe(true)
      expect(existsSync(join(project, 'src/a.txt'))).toBe(false)
    })

    it('forwards a local port to a port on the host and ends its connections when it closes', async () => {
      // Antwortet auf jede Zeile mit `hallo <zeile>`; die Verbindung bleibt offen wie bei Keep-Alive.
      const server = createTcpServer((socket) => {
        socket.on('error', () => {})
        socket.on('data', (d) => socket.write(`hallo ${String(d).trim()}\n`))
      })
      await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
      const remote = (server.address() as AddressInfo).port
      /** Schickt eine Zeile und liefert die Antwort, `closed`, wenn die Verbindung vorher endet, sonst `timeout`. */
      const ask = (port: number, address: string, text: string, keep?: Socket[]): Promise<string> =>
        new Promise((resolve) => {
          const socket = connect({ host: address, port })
          const timer = setTimeout(() => (socket.destroy(), resolve('timeout')), 5000)
          const done = (answer: string): void => {
            clearTimeout(timer)
            if (keep && answer !== 'closed') keep.push(socket)
            else socket.destroy()
            resolve(answer)
          }
          socket.on('error', () => done('closed'))
          socket.on('close', () => done('closed'))
          socket.on('data', (d) => done(String(d).trim()))
          socket.on('connect', () => socket.write(`${text}\n`))
        })

      const first = await manager.forward(host, remote)
      // Der Port ist hier schon belegt (vom Server selbst): die Weiterleitung weicht aus.
      expect(first.port).not.toBe(remote)
      expect(await ask(first.port, '127.0.0.1', 'a')).toBe('hallo a')
      // Auch über ::1, wenn der Rechner IPv6 auf der Schleife hat.
      expect(['hallo b', 'closed']).toContain(await ask(first.port, '::1', 'b'))
      // Zweiter Nutzer desselben Ports teilt sich die Weiterleitung; sie endet erst mit dem letzten.
      const second = await manager.forward(host, remote)
      expect(second.port).toBe(first.port)
      first.close()
      const open: Socket[] = []
      expect(await ask(first.port, '127.0.0.1', 'c', open)).toBe('hallo c')
      const ended = new Promise<void>((done) => open[0].once('close', () => done()))
      second.close()
      // Offene Verbindungen enden mit, neue kommen nicht mehr an.
      await ended
      expect(await ask(first.port, '127.0.0.1', 'd')).toBe('closed')
      // Lauscht auf dem Host niemand mehr, scheitert die Verbindung dort, statt zu hängen. Direkt am Agent geprüft:
      // Host und Rechner sind in diesem Test derselbe, eine Weiterleitung nähme sonst die frei gewordene Nummer
      // und verbände sich mit sich selbst.
      await new Promise<void>((done) => server.close(() => done()))
      await expect(manager.api(host).net.open(1_000_000, remote)).rejects.toThrow()
    })

    it('serves what start profiles and the time view need', async () => {
      const api = manager.api(host)
      expect(await api.run.folder(project, '')).toBe(project)
      await expect(api.run.folder(project, 'nope')).rejects.toThrow()
      await expect(api.run.folder(project, '../home')).rejects.toThrow()
      expect(await api.run.procs()).toBeInstanceOf(Map)
      expect(await api.project.suggestRuns(project, [])).toEqual([])
      const none = await api.time.activity('3f2a1b4c-0000-4000-8000-000000000001')
      expect(none).toMatchObject({ found: false, activity: { turns: [] } })
      await expect(api.time.activity('../x')).rejects.toThrow()
      const commits = await api.time.commits(project, Date.now() - 3_600_000, Date.now() + 60_000)
      expect(commits.map((c) => c.commit.subject)).toEqual(['init'])
      expect(await api.lsp.start('g1', home, 'typescript', 'c')).toEqual({ ok: false, code: 'home' })
    })

    it('copies files from this machine into the project, asks before replacing and keeps the old ones', async () => {
      const api = manager.api(host)
      const src = join(base, 'src-files')
      mkdirSync(join(src, 'assets/deep'), { recursive: true })
      writeFileSync(join(src, 'assets/deep/a.bin'), Buffer.alloc(5 * 1024 * 1024, 7))
      writeFileSync(join(src, 'assets/empty.txt'), '')
      writeFileSync(join(src, 'note.txt'), 'eins')
      mkdirSync(join(project, 'docs'))
      const first = await uploadEntries(
        api,
        project,
        'docs',
        [join(src, 'assets'), join(src, 'note.txt')],
        null,
      )
      expect(first).toEqual({
        added: [
          { name: 'assets', isDir: true },
          { name: 'note.txt', isDir: false },
        ],
        exists: [],
      })
      expect(
        readFileSync(join(project, 'docs/assets/deep/a.bin')).equals(Buffer.alloc(5 * 1024 * 1024, 7)),
      ).toBe(true)
      expect(readFileSync(join(project, 'docs/assets/empty.txt'), 'utf8')).toBe('')
      expect(readdirSync(join(project, 'docs')).sort()).toEqual(['assets', 'note.txt'])

      writeFileSync(join(src, 'note.txt'), 'zwei')
      expect(await uploadEntries(api, project, 'docs', [join(src, 'note.txt')], null)).toEqual({
        added: [],
        exists: ['note.txt'],
      })
      expect((await uploadEntries(api, project, 'docs', [join(src, 'note.txt')], 'both')).added[0].name).toBe(
        'note 2.txt',
      )
      await uploadEntries(api, project, 'docs', [join(src, 'note.txt')], 'replace')
      expect(readFileSync(join(project, 'docs/note.txt'), 'utf8')).toBe('zwei')
      await expect(uploadEntries(api, project, '../home', [join(src, 'note.txt')], null)).rejects.toThrow()
      const token = await api.files.uploadBegin(project, 'docs')
      await expect(
        api.files.uploadPut(project, 'docs', token, '../../escape.txt', Buffer.from('x')),
      ).rejects.toThrow()
      await api.files.uploadAbort(project, 'docs', token)
      expect(readdirSync(join(project, 'docs')).filter((n) => n.startsWith('.stellwerk'))).toEqual([])
    })

    it('keeps a terminal running on the host across a dropped line', async () => {
      let api = manager.api(host)
      if (!(await api.pty.available())) return
      const out = (): string =>
        events.flatMap((e) => (e.type === 'pty-data' && e.id === 'tab-keep' ? [e.data] : [])).join('')
      const opened = await api.pty.open('tab-keep', project, 100, 30)
      expect(opened).toEqual({ fresh: true, replay: '' })
      await api.pty.write('tab-keep', 'stty size; echo "id=$STELLWERK_TAB_ID"; pwd\n')
      await until(() => out().includes('id=tab-keep') && out().includes('30 100'))
      expect(out()).toContain(project)
      await api.pty.resize('tab-keep', 90, 20)
      await api.pty.write('tab-keep', 'stty size; sleep 300 &\n')
      await until(() => out().includes('20 90'))

      // Leitung weg: neuer Agent, dasselbe Terminal mit seiner bisherigen Ausgabe, das Programm darin läuft noch.
      manager.closeAll()
      manager = new HostManager(deps())
      api = manager.api(host)
      events.length = 0
      const again = await api.pty.open('tab-keep', project, 90, 20)
      expect(again.fresh).toBe(false)
      expect(again.replay).toContain('id=tab-keep')
      await api.pty.write('tab-keep', 'jobs; echo "noch da"\n')
      await until(() => out().includes('noch da') && /sleep 300/.test(out()))
      await api.pty.write('tab-keep', 'kill %1; exit 7\n')
      await until(() => events.some((e) => e.type === 'pty-exit' && e.id === 'tab-keep'))
      expect(events.find((e) => e.type === 'pty-exit')).toMatchObject({ code: 7 })
      // Geschlossen von außen: das Programm bekommt SIGHUP.
      await api.pty.open('tab-kill', project, 80, 24)
      await api.pty.kill('tab-kill')
      await until(() => events.some((e) => e.type === 'pty-exit' && e.id === 'tab-kill'))
    })

    it('does not reinstall an agent that is already there and reconnects after the line drops', async () => {
      manager.closeAll()
      states.length = 0
      manager = new HostManager(deps())
      const api = manager.api(host)
      await api.sys.info()
      expect(states.flat().map((s) => s.status)).not.toContain('installing')
      // Agent von außen beenden: der nächste Aufruf baut die Verbindung neu auf.
      const pid = (manager as unknown as { conns: Map<string, { child: { pid: number } }> }).conns.get(
        'ssh:test',
      )!.child.pid
      process.kill(pid)
      await until(() => manager.ready(host) === null)
      expect((await api.sys.info()).home).toBe(home)
    })

    it('reports a host without node and one that refuses the login', async () => {
      const seen: HostState[][] = []
      const none = new HostManager(
        deps({
          onState: (s) => seen.push(s),
          wrap: (_h, script) => ({
            file: 'sh',
            args: [
              '-c',
              script.includes('STELLWERK:node=')
                ? `printf 'STELLWERK:node=\\nSTELLWERK:have=0\\nSTELLWERK:os=Linux\\nSTELLWERK:arch=riscv64\\nSTELLWERK:libc=glibc\\n'`
                : script,
            ],
          }),
        }),
      )
      await expect(none.api(host).sys.info()).rejects.toThrow()
      expect(seen.at(-1)![0].status).toBe('no-node')
      // Gleich danach kein neuer Versuch: erst nach der Wartezeit.
      const count = seen.length
      await expect(none.api(host).sys.info()).rejects.toThrow()
      expect(seen.length).toBe(count)
      none.closeAll()

      const denied = new HostManager(
        deps({
          onState: (s) => seen.push(s),
          wrap: () => ({
            file: 'sh',
            args: ['-c', 'echo "me@rot: Permission denied (publickey)." >&2; exit 255'],
          }),
        }),
      )
      await expect(denied.api(host).sys.info()).rejects.toThrow('Permission denied')
      expect(seen.at(-1)![0].status).toBe('auth')
      denied.closeAll()
    })
  })
})
