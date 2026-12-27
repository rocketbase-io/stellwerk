import { realpathSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { detectTool } from '../src/main/inspect/detectTool'
import { descendants, findTool, parseProcStat, parsePs } from '../src/main/inspect/ProcessTree'
import { parseLsofCwd, readCwds } from '../src/main/inspect/cwd'

describe('detectTool', () => {
  it.each([
    ['claude', 'claude'],
    ['/Users/x/.local/bin/claude --resume abc', 'claude'],
    ['node /opt/homebrew/lib/node_modules/@anthropic-ai/claude-code/cli.js', 'claude'],
    ['node /opt/homebrew/bin/codex', 'codex'],
    ['codex exec foo', 'codex'],
    ['/usr/bin/python3 /Users/x/.local/bin/aider --model x', 'aider'],
    ['bun /x/opencode.js', 'opencode'],
    ['gemini', 'gemini'],
    // Windows: Anführungszeichen um Pfade mit Leerzeichen, `\\` als Trenner, Endung .exe
    ['C:\\Users\\x\\.local\\bin\\claude.exe --resume abc', 'claude'],
    [
      '"C:\\Program Files\\nodejs\\node.exe" "C:\\Users\\x y\\AppData\\Roaming\\npm\\node_modules\\@anthropic-ai\\claude-code\\cli.js"',
      'claude',
    ],
    ['"C:\\Program Files\\nodejs\\node.exe" C:\\tools\\codex.js', 'codex'],
    ['C:\\WINDOWS\\System32\\WindowsPowerShell\\v1.0\\powershell.exe', 'none'],
    ['-zsh', 'none'],
    ['vim claude.md', 'none'],
    ['node server.js', 'none'],
    ['node', 'none'],
    ['', 'none'],
  ])('%s → %s', (args, tool) => {
    expect(detectTool(args)).toBe(tool)
  })
})

const PS = `
    1     0 /sbin/launchd
  100     1 /Applications/stellwerk.app/Contents/MacOS/stellwerk
  200   100 -zsh
  300   200 claude --resume 123
  301   300 /bin/sh -c git status
  400   100 -zsh
  401   400 vim notes.md
  500   100 -zsh
  501   500 node /usr/local/bin/codex
  502   501 claude
`

describe('ProcessTree', () => {
  it('reads a process from /proc when ps is missing', () => {
    // Name mit Leerzeichen und Klammern: die Felder zählen ab der letzten schließenden Klammer.
    expect(parseProcStat(42, '42 (tmux: server (1)) S 7 42 42 0 -1', 'tmux\0new\0-s\0a b\0')).toEqual({
      pid: 42,
      ppid: 7,
      args: 'tmux new -s a b',
    })
    expect(parseProcStat(2, '2 (kthreadd) S 0 0 0 0 -1', '')).toEqual({ pid: 2, ppid: 0, args: '[kthreadd]' })
    expect(parseProcStat(3, 'kaputt', '')).toBeNull()
  })

  const table = parsePs(PS)

  it('parst Zeilen mit Leerzeichen in den Argumenten', () => {
    expect(table.get(301)?.args).toBe('/bin/sh -c git status')
    expect(table.size).toBe(10)
  })

  it('liest die Prozessliste von Windows im selben Format', () => {
    const win = parsePs('4 0 System\r\n812 4 "C:\\Program Files\\nodejs\\node.exe" server.js\r\n')
    expect(win.get(4)).toEqual({ pid: 4, ppid: 0, args: 'System' })
    expect(win.get(812)?.args).toBe('"C:\\Program Files\\nodejs\\node.exe" server.js')
  })

  it('findet Nachfahren in Breitensuche', () => {
    expect(descendants(table, 200).map((p) => p.pid)).toEqual([300, 301])
    expect(descendants(table, 999)).toEqual([])
  })

  it('erkennt das oberste KI-CLI', () => {
    expect(findTool(table, 200)).toEqual({ tool: 'claude', pid: 300 })
    expect(findTool(table, 400)).toEqual({ tool: 'none', pid: null })
    expect(findTool(table, 500)).toEqual({ tool: 'codex', pid: 501 })
  })
})

describe('readCwds', () => {
  it.runIf(process.platform === 'darwin' || process.platform === 'linux')(
    'liest das Arbeitsverzeichnis des eigenen Prozesses',
    async () => {
      expect((await readCwds([process.pid])).get(process.pid)).toBe(realpathSync(process.cwd()))
    },
  )
})

describe('parseLsofCwd', () => {
  it('ordnet Pfade den pids zu', () => {
    const out = 'p200\nfcwd\nn/Users/x/projekt mit leer\np400\nfcwd\nn/tmp\n'
    expect(parseLsofCwd(out)).toEqual(
      new Map([
        [200, '/Users/x/projekt mit leer'],
        [400, '/tmp'],
      ]),
    )
  })
})
