import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { winForegroundName, winProgramName, type ProcTable } from '../src/main/inspect/ProcessTree'
import {
  END_MARK,
  HELPER_SCRIPT,
  parseWinProcs,
  ReplyReader,
  WinProcs,
  type HelperProcess,
} from '../src/main/inspect/winProcs'
import { CwdScanner } from '../src/main/pty/cwdOsc'
import { pickPowerShell, PROMPT_HOOK, shellArgs, shellEnv, tabArgs } from '../src/main/pty/env'
import { findConflicts } from '../src/main/conflicts'
import { RunManager, type RunDeps } from '../src/main/run/RunManager'
import { suggestRuns } from '../src/main/run/suggest'
import { interval, parseWinPs, usageByTab, WIN_PS_ARGS, winUsage } from '../plugins/resources/src/usage'
import type { RunState } from '../src/shared/run'

const PS =
  'C:\\WINDOWS\\System32\\WindowsPowerShell\\v1.0\\powershell.exe -NoLogo -ExecutionPolicy RemoteSigned'

describe('Prozessliste von Windows', () => {
  const out = [
    '\uFEFF0 0 0 System Idle Process',
    '4 0 100 System',
    `900 700 500 ${PS}`,
    '950 900 600 "C:\\Program Files\\nodejs\\node.exe" C:\\x\\server.js --port 1',
    // Nummer 900 gehörte früher einem anderen Prozess: 30 ist älter als sein angeblicher Elternprozess.
    '30 900 200 C:\\tools\\alt.exe',
    'kaputt',
    '',
  ].join('\r\n')

  it('liest Spalten und Befehlszeile, löst Eltern mit neu vergebener Nummer', () => {
    const t = parseWinProcs(out)
    expect(t.size).toBe(5)
    expect(t.get(0)?.args).toBe('System Idle Process')
    expect(t.get(950)).toEqual({
      pid: 950,
      ppid: 900,
      start: 600,
      args: '"C:\\Program Files\\nodejs\\node.exe" C:\\x\\server.js --port 1',
    })
    expect(t.get(30)?.ppid).toBe(0)
  })

  it('setzt Antworten aus Stücken zusammen', () => {
    const r = new ReplyReader()
    expect(r.push('1 0 0 a\r\n2 1 0')).toEqual([])
    expect(r.push(` b\r\n${END_MARK} 7\r`)).toEqual([])
    expect(r.push(`\n${END_MARK} 8\r\n3 0 0 c\n`)).toEqual([
      { id: 7, body: '1 0 0 a\r\n2 1 0 b\r\n' },
      { id: 8, body: '' },
    ])
    expect(r.push(`${END_MARK} 9\n`)).toEqual([{ id: 9, body: '3 0 0 c\n' }])
  })

  it('das Skript ist eine Zeile ohne doppelte Anführungszeichen', () => {
    for (const s of [HELPER_SCRIPT, PROMPT_HOOK, WIN_PS_ARGS[WIN_PS_ARGS.length - 1]]) {
      expect(s).not.toMatch(/["\n]/)
      expect(s.endsWith('\\')).toBe(false)
    }
  })

  describe('Helfer', () => {
    interface Fake extends HelperProcess {
      lines: string[]
      data(chunk: string): void
      exit(): void
      killed: boolean
    }
    let started: Fake[]
    let now: number
    const start = (): Fake => {
      let onData: (c: string) => void = () => undefined
      let onExit: () => void = () => undefined
      const f: Fake = {
        lines: [],
        killed: false,
        write: (l) => void f.lines.push(l),
        onData: (cb) => (onData = cb),
        onExit: (cb) => (onExit = cb),
        kill: () => {
          f.killed = true
          onExit()
        },
        data: (c) => onData(c),
        exit: () => onExit(),
      }
      started.push(f)
      return f
    }
    const make = (): WinProcs => new WinProcs({ start, timeoutMs: 5000, retryMs: 5000, now: () => now })

    beforeEach(() => {
      vi.useFakeTimers()
      started = []
      now = 0
    })
    afterEach(() => vi.useRealTimers())

    it('startet einmal, antwortet je Anfrage, gleichzeitige teilen sich die Antwort', async () => {
      const w = make()
      const a = w.read()
      const b = w.read()
      expect(started).toHaveLength(1)
      expect(started[0].lines).toEqual(['1\n'])
      started[0].data(`5 1 0 x.exe\r\n${END_MARK} 1\r\n`)
      expect((await a)?.get(5)?.args).toBe('x.exe')
      expect(await b).toBe(await a)
      const c = w.read()
      expect(started[0].lines).toEqual(['1\n', '2\n'])
      // Verspätete Antwort auf eine alte Anfrage zählt nicht.
      started[0].data(`${END_MARK} 1\r\n6 1 0 y.exe\r\n${END_MARK} 2\r\n`)
      expect([...(await c)!.keys()]).toEqual([6])
      expect(started).toHaveLength(1)
    })

    it('nach einem Absturz null, später ein neuer Helfer', async () => {
      const w = make()
      const a = w.read()
      started[0].exit()
      expect(await a).toBeNull()
      expect(await w.read()).toBeNull()
      expect(started).toHaveLength(1)
      now = 6000
      const b = w.read()
      expect(started).toHaveLength(2)
      started[1].data(`${END_MARK} 2\n`)
      expect((await b)?.size).toBe(0)
    })

    it('beendet einen Helfer, der nicht antwortet, und den laufenden beim Beenden', async () => {
      const w = make()
      const a = w.read()
      await vi.advanceTimersByTimeAsync(5100)
      expect(await a).toBeNull()
      expect(started[0].killed).toBe(true)
      now = 20_000
      const b = w.read()
      w.stop()
      expect(await b).toBeNull()
      expect(started[1].killed).toBe(true)
    })

    it('Startfehler: null statt Ausnahme', async () => {
      const w = new WinProcs({
        start: () => {
          throw new Error('ENOENT')
        },
      })
      expect(await w.read()).toBeNull()
    })
  })
})

describe('Programm im Vordergrund', () => {
  it('Name ohne Ordner und Endung, klein', () => {
    expect(winProgramName(PS)).toBe('powershell')
    expect(winProgramName('"C:\\Program Files\\PowerShell\\7\\pwsh.exe" -NoLogo')).toBe('pwsh')
    expect(winProgramName('C:\\Program Files\\nodejs\\node.exe server.js')).toBe('node')
    expect(winProgramName('C:\\WINDOWS\\system32\\cmd.exe /c npm.cmd run dev')).toBe('cmd')
    expect(winProgramName('npm.CMD run dev')).toBe('npm')
    expect(winProgramName('vim notes.txt')).toBe('vim')
    expect(winProgramName('')).toBe('')
  })

  const table = (rows: [number, number, number, string][]): ProcTable =>
    new Map(rows.map(([pid, ppid, start, args]) => [pid, { pid, ppid, start, args }]))

  it('Shell im Leerlauf ist die Shell selbst, sonst der tiefste und jüngste Nachfahre', () => {
    const idle = table([
      [900, 700, 1, PS],
      [901, 900, 2, '\\??\\C:\\WINDOWS\\system32\\conhost.exe 0x4'],
    ])
    expect(winForegroundName(idle, 900)).toBe('powershell')
    const busy = table([
      [900, 700, 1, PS],
      [910, 900, 2, 'C:\\WINDOWS\\system32\\cmd.exe /c pnpm.cmd dev'],
      [920, 910, 3, '"C:\\Program Files\\nodejs\\node.exe" pnpm.cjs dev'],
      [930, 920, 4, 'C:\\x\\node_modules\\esbuild\\esbuild.exe --service'],
      [940, 920, 5, '"C:\\Program Files\\nodejs\\node.exe" vite.js'],
      [990, 1, 9, 'fremd.exe'],
    ])
    expect(winForegroundName(busy, 900)).toBe('node')
    expect(winForegroundName(busy, 930)).toBe('esbuild')
    expect(winForegroundName(busy, 5)).toBe('')
  })
})

describe('Arbeitsverzeichnis aus der Ausgabe', () => {
  it('liest OSC 9;9, auch über Stückgrenzen, und nimmt die letzte Meldung', () => {
    const s = new CwdScanner()
    expect(s.push('PS C:\\> ')).toBeNull()
    expect(s.push('\x1b]9;9;C:\\Users\\x\x07PS> cd y\r\n\x1b]9;9;"C:\\Users\\x\\y z"\x1b\\PS> ')).toBe(
      'C:\\Users\\x\\y z',
    )
    expect(s.push('abc\x1b')).toBeNull()
    expect(s.push(']9;9;D:\\pro')).toBeNull()
    expect(s.push('j\x07')).toBe('D:\\proj')
    expect(s.push('nichts')).toBeNull()
  })

  it('kennt OSC 7 und die Meldung von VS Code, übergeht andere Sequenzen', () => {
    const s = new CwdScanner()
    expect(s.push('\x1b]7;file://PC/C:/Users/x/a%20b\x07')).toBe('C:\\Users\\x\\a b')
    expect(s.push('\x1b]7;file:///home/x\x1b\\')).toBe('/home/x')
    expect(s.push('\x1b]633;P;Cwd=C:\\\\dev\\\\a\\x3bb\x07')).toBe('C:\\dev\\a;b')
    expect(s.push('\x1b]0;Titel\x07\x1b]9;4;1;50\x07\x1b]9;9;\x07')).toBeNull()
  })

  it('hebt kein endloses Stück auf', () => {
    const s = new CwdScanner()
    expect(s.push(`\x1b]9;9;${'x'.repeat(5000)}`)).toBeNull()
    expect(s.push('\x07')).toBeNull()
  })
})

describe('Shell der Tabs', () => {
  it('nimmt pwsh, wenn es installiert ist', () => {
    expect(pickPowerShell((n) => (n === 'pwsh' ? 'C:\\Program Files\\PowerShell\\7\\pwsh.exe' : null))).toBe(
      'C:\\Program Files\\PowerShell\\7\\pwsh.exe',
    )
    expect(pickPowerShell(() => null)).toBe('powershell.exe')
  })

  it('Tabs melden den Ordner nach dem Profil, andere Aufrufe bleiben ohne', () => {
    const args = tabArgs('win32')
    expect(args.slice(-3)).toEqual(['-NoExit', '-Command', PROMPT_HOOK])
    expect(args).not.toContain('-NoProfile')
    expect(PROMPT_HOOK).toContain(']9;9;')
    // Die Vorlage läuft als Erstes, sonst sieht sie `$?` nicht mehr.
    expect(PROMPT_HOOK).toMatch(/function global:prompt \{ \$__out = & \$global:__stellwerkPrompt;/)
    expect(tabArgs('darwin')).toEqual(shellArgs())
  })

  it('setzt LANG nur außerhalb von Windows', () => {
    const had = process.env.LANG
    delete process.env.LANG
    try {
      expect(shellEnv('win32').LANG).toBeUndefined()
      expect(shellEnv('linux').LANG).toBe('en_US.UTF-8')
      expect(shellEnv('win32').TERM_PROGRAM).toBe('stellwerk')
    } finally {
      if (had !== undefined) process.env.LANG = had
    }
  })
})

describe('Konflikte mit Windows-Pfaden', () => {
  it('erkennt dieselbe Datei in verschiedener Schreibweise', async () => {
    const found = await findConflicts(
      [
        { tabId: 'a', groupId: 'g', name: 'A', edited: new Map([['C:\\r\\src\\x.ts', 200]]) },
        { tabId: 'b', groupId: 'g', name: 'B', edited: new Map([['c:/r/src/x.ts', 300]]) },
        { tabId: 'c', groupId: 'g', name: 'C', edited: new Map([['C:\\r\\src\\X.ts', 50]]) },
      ],
      () => true,
      async () => 100,
    )
    expect(found.get('a')).toEqual([{ file: 'C:\\r\\src\\x.ts', peerTabIds: ['b'], peers: ['B'] }])
    expect(found.get('b')).toEqual([{ file: 'c:/r/src/x.ts', peerTabIds: ['a'], peers: ['A'] }])
    expect(found.has('c')).toBe(false)
  })

  it('unterscheidet unter POSIX weiter die Großschreibung', async () => {
    const found = await findConflicts(
      [
        { tabId: 'a', groupId: 'g', name: 'A', edited: new Map([['/r/x.ts', 200]]) },
        { tabId: 'b', groupId: 'g', name: 'B', edited: new Map([['/r/X.ts', 300]]) },
      ],
      () => true,
      async () => 0,
    )
    expect(found.size).toBe(0)
  })
})

describe('Startprofile unter Windows', () => {
  let alive: ProcTable
  let events: { onData(id: string, d: string): void; onExit(id: string, code: number): void }
  let written: string[]
  let killed: [number, string][]
  let folders: string[]
  let last: RunState[]
  const id = 'run:g:web'
  const run = { id: 'web', name: 'web', command: 'pnpm dev', dir: '', env: '', url: '' }

  const make = (over: Partial<RunDeps> = {}): RunManager =>
    new RunManager({
      pty: (e) => {
        events = e
        return {
          spawn: () => {
            alive = new Map([
              [10, { pid: 10, ppid: 1, args: 'powershell.exe' }],
              [11, { pid: 11, ppid: 10, args: 'cmd.exe /c pnpm.cmd dev' }],
              [12, { pid: 12, ppid: 11, args: 'node.exe vite.js' }],
            ])
          },
          write: (_id, d) => void written.push(d),
          resize: () => undefined,
          pid: () => (alive.has(10) ? 10 : null),
          killAll: async () => undefined,
        }
      },
      group: () => ({ cwd: 'C:\\p', runs: [run] }),
      folder: (root, dir) => {
        folders.push(dir)
        return dir ? `${root}\\${dir}` : root
      },
      procs: async () => alive,
      ports: async () => [],
      probe: async () => 'other',
      branch: async () => null,
      // Wie `taskkill /T`: der Prozess und alles darunter.
      kill: (pid, s) => {
        killed.push([pid, s])
        const gone = [pid]
        for (const p of gone) for (const c of alive.values()) if (c.ppid === p) gone.push(c.pid)
        for (const p of gone) alive.delete(p)
      },
      onData: () => undefined,
      onReset: () => undefined,
      onState: (s) => (last = s),
      platform: 'win32',
      ...over,
    })

  beforeEach(() => {
    vi.useFakeTimers()
    alive = new Map()
    written = []
    killed = []
    folders = []
    last = []
  })
  afterEach(() => vi.useRealTimers())

  it('reagiert nichts auf ⌃C, wird nur die Wurzel beendet – samt Kindern', async () => {
    const m = make()
    await m.action('g', 'web', 'start')
    void m.action('g', 'web', 'stop')
    await vi.advanceTimersByTimeAsync(4900)
    expect(written).toEqual(['\x03'])
    expect(killed).toEqual([])
    await vi.advanceTimersByTimeAsync(200)
    expect(killed).toEqual([[10, 'SIGTERM']])
    expect(alive.size).toBe(0)
  })

  it('wartet nicht auf die Rückfrage von cmd („Batchvorgang abbrechen (J/N)?“)', async () => {
    for (const ask of ['Batchvorgang abbrechen (J/N)? ', '^CTerminate batch job (Y/N)? \x1b[?25h']) {
      killed = []
      const m = make()
      await m.action('g', 'web', 'start')
      // Vor dem Stoppen ist derselbe Text nur Ausgabe.
      events.onData(id, ask)
      expect(killed).toEqual([])
      events.onData(id, '\r\nweiter\r\n')
      const done = m.action('g', 'web', 'stop')
      await vi.advanceTimersByTimeAsync(0)
      events.onData(id, ask)
      await vi.advanceTimersByTimeAsync(0)
      expect(killed).toEqual([[10, 'SIGKILL']])
      events.onExit(id, 1)
      await vi.advanceTimersByTimeAsync(0)
      await done
      expect(last[0]).toMatchObject({ status: 'stopped', exitCode: null })
    }
  })

  it('beendet nach dem Ende der Shell, was von der Familie noch lebt', async () => {
    const m = make()
    await m.action('g', 'web', 'start')
    const done = m.action('g', 'web', 'stop')
    await vi.advanceTimersByTimeAsync(0)
    // Shell und cmd sind weg, node hängt elternlos am Port.
    alive.delete(10)
    alive.delete(11)
    events.onExit(id, 0)
    await vi.advanceTimersByTimeAsync(500)
    await done
    expect(killed).toEqual([[12, 'SIGTERM']])
  })

  it('löst einen mit \\ gespeicherten Ordner auch dort auf, wo nur / trennt', async () => {
    const m = make({
      platform: 'linux',
      group: () => ({ cwd: '/p', runs: [{ ...run, dir: 'apps\\web' }] }),
      folder: (root, dir) => {
        folders.push(dir)
        if (dir.includes('\\')) throw new Error('fehlt')
        return `${root}/${dir}`
      },
    })
    await m.action('g', 'web', 'start')
    expect(folders).toEqual(['apps\\web', 'apps/web'])
    expect(last[0].status).toBe('running')
  })

  it('Vorschläge nennen Ordner immer mit /', () => {
    const tools = [
      {
        kind: 'npm',
        dir: 'apps\\web',
        file: 'apps\\web\\package.json',
        tasks: [{ name: 'dev', command: 'pnpm dev' }],
      },
    ] as unknown as Parameters<typeof suggestRuns>[1]
    expect(suggestRuns('C:\\p', tools, [])).toMatchObject([
      { name: 'web', dir: 'apps/web', command: 'pnpm dev' },
    ])
    const have = [{ ...run, dir: 'apps/web' }]
    expect(suggestRuns('C:\\p', tools, have)).toEqual([])
  })
})

describe('Ressourcen unter Windows', () => {
  const out = [
    '0 0 8192 900000000 System Idle Process',
    '900 700 104857600 20000000 powershell.exe',
    '950 900 52428800 50000000 node.exe',
    '960 900 1048576  leer.exe',
    '',
  ].join('\r\n')

  it('liest Speicher in Bytes und Rechenzeit in ms', () => {
    const { procs, sample } = parseWinPs(out, 1000)
    expect(procs.map((p) => p.name)).toEqual(['System Idle Process', 'powershell', 'node'])
    expect(procs[2]).toEqual({ pid: 950, ppid: 900, rss: 52428800, cpu: 0, name: 'node' })
    expect(sample.time.get(950)).toBe(5000)
  })

  it('rechnet die Auslastung aus zwei Messungen', () => {
    const a = parseWinPs(out, 1000)
    expect(winUsage(a.procs, a.sample, null).every((p) => p.cpu === 0)).toBe(true)
    // 15 s später: node hat 3 s gerechnet, PowerShell nichts, 970 ist neu.
    const b = parseWinPs(
      [
        '900 700 104857600 20000000 powershell.exe',
        '950 900 52428800 80000000 node.exe',
        '970 900 1 990000000 neu.exe',
      ].join('\n'),
      16_000,
    )
    const used = winUsage(b.procs, b.sample, a.sample)
    expect(used.map((p) => p.cpu)).toEqual([0, 20, 0])
    // Nummer neu vergeben: weniger Rechenzeit als zuvor.
    const c = parseWinPs('950 900 1 10000000 anderes.exe', 31_000)
    expect(winUsage(c.procs, c.sample, b.sample)[0].cpu).toBe(0)
    const tab = { id: 't', pid: 900, name: 't', folder: 'C:\\p', projectId: null, branch: null }
    expect(usageByTab([tab] as Parameters<typeof usageByTab>[0], used)).toMatchObject([
      { memory: 104857600 + 52428800 + 1, cpu: 20, processes: 3, top: { name: 'powershell' } },
    ])
  })

  it('misst unter Windows höchstens alle 15 s', () => {
    expect(interval(2, 'win32')).toBe(15)
    expect(interval(15, 'win32')).toBe(15)
    expect(interval(2, 'darwin')).toBe(2)
  })
})
