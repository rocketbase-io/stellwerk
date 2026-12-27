import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  HOOK_SCRIPT_NAME_PS,
  HOOK_SCRIPT_PS,
  hookCommand,
  installGroupHook,
  uninstallGroupHook,
} from '../src/main/claude/hooks'
import {
  SCRIPT_NAME_PS,
  SCRIPT_PS,
  installStatusLine,
  statusLineCommand,
  uninstallStatusLine,
} from '../src/main/claude/statusline'
import { psCommand } from '../src/main/claude/settings'
import { projectKey } from '../src/main/claude/sessionFiles'
import { TranscriptState } from '../src/main/claude/transcript'
import { parsePorcelainZ, parseStatusMarks } from '../src/main/inspect/git'
import { setPath } from '../src/main/git/run'
import { creatable, quietArgs } from '../src/main/git/handoff'
import { localPath, shareFolder, sharePath, tabFolder } from '../src/main/sync/doc'
import { parseMachineGuid } from '../src/main/sync/machine'
import { CLAUDE_ARGS } from '../src/main/time/summarize'
import { toPosix, winNative } from '../src/shared/paths'

// Was sich von Windows ohne Windows prüfen lässt: Befehle, Skripttexte, Pfade.

/** Offensichtliche Fehler in einem PowerShell-Skript: Klammern, Anführungszeichen, Zeichensatz. */
function checkPs(script: string): void {
  // Ohne BOM liest Windows PowerShell die Datei in der Codepage des Systems.
  // eslint-disable-next-line no-control-regex -- genau darum geht es
  expect(/^[\x09\x0a\x20-\x7e]*$/.test(script)).toBe(true)
  const depth = { '(': 0, '{': 0, '[': 0 }
  const close: Record<string, keyof typeof depth> = { ')': '(', '}': '{', ']': '[' }
  for (const line of script.split('\n')) {
    if (line.trimStart().startsWith('#')) continue
    // Texte in einfachen Anführungszeichen zählen nicht mit; jede Zeile schließt, was sie öffnet.
    expect(line.split("'").length % 2).toBe(1)
    for (const c of line.replace(/'[^']*'/g, "''")) {
      if (c in depth) depth[c as keyof typeof depth] += 1
      else if (c in close) depth[close[c]] -= 1
    }
    expect(Object.values(depth).every((n) => n >= 0)).toBe(true)
  }
  expect(depth).toEqual({ '(': 0, '{': 0, '[': 0 })
  // Automatische Variablen von PowerShell, die ein Skript nicht selbst belegen darf.
  expect(script).not.toMatch(/\$(Event|input|args|Error|Host|Matches)\s*=/i)
  // An einen Text-Parameter übergeben würde `$null` zum leeren Text.
  expect(script).not.toMatch(/Replace\([^)]*\$null/)
  expect(script.trimEnd().endsWith('exit 0')).toBe(true)
}

describe('Befehle für Claudes settings.json unter Windows', () => {
  it('schreibt den Pfad so, dass bash, PowerShell und cmd ihn gleich lesen', () => {
    expect(psCommand('C:\\Users\\Max Mustermann\\AppData\\Roaming\\stellwerk\\group-hook.ps1', 'start')).toBe(
      'powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "C:/Users/Max Mustermann/AppData/Roaming/stellwerk/group-hook.ps1" start',
    )
    expect(psCommand("C:\\Users\\O'Brien\\x.ps1")).toContain(`"C:/Users/O'Brien/x.ps1"`)
  })
  it('lehnt Pfade ab, die eine der Shells auswertet', () => {
    for (const bad of [
      'C:\\a"b\\x.ps1',
      'C:\\$HOME\\x.ps1',
      'C:\\a`b\\x.ps1',
      'C:\\%TEMP%\\x.ps1',
      'C:\\a\u201db\\x.ps1',
    ])
      expect(psCommand(bad)).toBeNull()
  })
  it('wählt je System das passende Skript', () => {
    // Den Pfad des Hooks schreibt (noch) das System, auf dem der Test läuft; verglichen wird mit `/`.
    expect(toPosix(hookCommand('/d', 'prompt', 'darwin')!)).toBe("/bin/sh '/d/group-hook.sh' prompt")
    expect(hookCommand('/d', 'prompt', 'win32')).toContain(`${HOOK_SCRIPT_NAME_PS}" prompt`)
    expect(statusLineCommand('/my data', 'linux')).toBe(`/bin/sh '/my data/statusline.sh'`)
    expect(statusLineCommand('/my data', 'win32')).toContain(`-File "/my data/${SCRIPT_NAME_PS}"`)
    expect(statusLineCommand('/a$b', 'win32')).toBeNull()
  })
})

describe('PowerShell-Skripte', () => {
  it('Gruppen-Hook', () => {
    checkPs(HOOK_SCRIPT_PS)
    expect(HOOK_SCRIPT_PS).toContain('$env:STELLWERK_TAB_ID')
    expect(HOOK_SCRIPT_PS).toContain('$env:STELLWERK_DATA_DIR')
    expect(HOOK_SCRIPT_PS).toContain("'group-context'")
    // Als Bytes hinaus: unabhängig von der Kodierung der Konsole.
    expect(HOOK_SCRIPT_PS).toContain('OpenStandardOutput')
    expect(HOOK_SCRIPT_PS).not.toMatch(/Write-(Host|Output)|Out-File|Set-Content/)
  })
  it('Statusline', () => {
    checkPs(SCRIPT_PS)
    expect(SCRIPT_PS).toContain('stellwerk-statusline')
    expect(SCRIPT_PS).toContain("'statusline.json'")
    expect(SCRIPT_PS).toContain("'statusline-next.sh'")
    expect(SCRIPT_PS).toContain("'statusline-next.ps1'")
    expect(SCRIPT_PS).toContain("'bin\\bash.exe'")
    expect(SCRIPT_PS).toContain('[NullString]::Value')
    // Nichts, was ein BOM oder UTF-16 in die Datei schriebe.
    expect(SCRIPT_PS).not.toMatch(/Out-File|Set-Content|Add-Content|>\s*\$/)
    // Keine Befehle aus Modulen: Windows PowerShell lädt sie nicht sicher, wenn es `PSModulePath` von PowerShell 7 erbt.
    expect(SCRIPT_PS).not.toMatch(/\b(Join-Path|Split-Path|New-Object|Select-Object|Test-Path|Get-Content)\b/)
  })
})

describe('Eintragen unter Windows', () => {
  let root: string
  let dir: string
  let claude: string
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- Testzugriff auf verschachteltes JSON
  const settings = (): Record<string, any> => JSON.parse(readFileSync(join(claude, 'settings.json'), 'utf8'))

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'stellwerk-win-'))
    dir = join(root, 'stellwerk data')
    claude = join(root, 'claude')
    process.env.CLAUDE_CONFIG_DIR = claude
  })
  afterEach(() => {
    delete process.env.CLAUDE_CONFIG_DIR
    rmSync(root, { recursive: true, force: true })
  })

  it('der Hook ersetzt einen Eintrag der anderen Form und geht wieder weg', async () => {
    await installGroupHook(dir, 'darwin')
    await installGroupHook(dir, 'win32')
    await installGroupHook(dir, 'win32')
    const s = settings()
    for (const [event, arg] of [
      ['SessionStart', 'start'],
      ['UserPromptSubmit', 'prompt'],
    ]) {
      expect(s.hooks[event]).toHaveLength(1)
      expect(s.hooks[event][0].hooks[0].command).toBe(hookCommand(dir, arg, 'win32'))
    }
    expect(readFileSync(join(dir, HOOK_SCRIPT_NAME_PS), 'utf8')).toBe(HOOK_SCRIPT_PS)
    await installGroupHook(dir, 'darwin')
    expect(settings().hooks.SessionStart).toHaveLength(1)
    expect(settings().hooks.SessionStart[0].hooks[0].command).toContain('/bin/sh')
    await installGroupHook(dir, 'win32')
    await uninstallGroupHook()
    expect(settings().hooks).toBeUndefined()
  })

  it('ein Pfad, der sich nicht schreiben lässt, trägt nichts ein und räumt Altes weg', async () => {
    await installGroupHook(dir, 'win32')
    await installGroupHook(join(root, 'a$b'), 'win32')
    expect(settings().hooks).toBeUndefined()
    await installStatusLine(join(root, 'a$b'), 'win32')
    expect(settings().statusLine).toBeUndefined()
  })

  it('die Statusline verkettet eine fremde in beiden Formen und stellt sie wieder her', async () => {
    mkdirSync(claude, { recursive: true })
    const foreign = { type: 'command', command: 'node C:/Users/ä/sl.mjs', padding: 1 }
    writeFileSync(join(claude, 'settings.json'), JSON.stringify({ statusLine: foreign }))
    await installStatusLine(dir, 'win32')
    expect(settings().statusLine).toEqual({ ...foreign, command: statusLineCommand(dir, 'win32') })
    expect(readFileSync(join(dir, SCRIPT_NAME_PS), 'utf8')).toBe(SCRIPT_PS)
    // Für Git Bash ohne, für Windows PowerShell mit BOM.
    expect(readFileSync(join(dir, 'statusline-next.sh'), 'utf8')).toBe(`${foreign.command}\n`)
    expect([...readFileSync(join(dir, 'statusline-next.ps1')).subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf])
    // Der Wechsel der Form gilt nicht als fremde Statusline.
    await installStatusLine(dir, 'darwin')
    expect(settings().statusLine.command).toBe(statusLineCommand(dir, 'darwin'))
    await installStatusLine(dir, 'win32')
    expect(readFileSync(join(dir, 'statusline-next.sh'), 'utf8')).toBe(`${foreign.command}\n`)
    await uninstallStatusLine(dir)
    expect(settings().statusLine).toEqual(foreign)
    expect(existsSync(join(dir, 'statusline-next.ps1'))).toBe(false)
  })
})

describe('Pfade aus Transcripts und git', () => {
  const edit = (file: string): string =>
    JSON.stringify({
      type: 'assistant',
      timestamp: '2026-01-01T10:00:00Z',
      message: { content: [{ type: 'tool_use', name: 'Edit', input: { file_path: file } }] },
    })

  it('nimmt Windows-Pfade als geänderte Dateien, in einer Form', () => {
    const s = new TranscriptState()
    s.feedLine(edit('c:/Users/x/proj/src/a.ts'))
    s.feedLine(edit('C:\\Users\\x\\proj\\src\\a.ts'))
    s.feedLine(edit('/Users/x/proj/b.ts'))
    s.feedLine(edit('relativ/c.ts'))
    expect([...s.edited.keys()]).toEqual(['C:\\Users\\x\\proj\\src\\a.ts', '/Users/x/proj/b.ts'])
    expect(winNative('\\\\server\\share/x')).toBe('\\\\server\\share\\x')
  })

  it('git status: absolute Pfade wie im Transcript, Markierungen mit /', () => {
    const out = ' M src/a.ts\0?? neu/b c.ts\0R  nach.ts\0von.ts\0'
    expect([...parsePorcelainZ('c:/Users/x/proj', out, 'win32')]).toEqual([
      'C:\\Users\\x\\proj\\src\\a.ts',
      'C:\\Users\\x\\proj\\neu\\b c.ts',
      'C:\\Users\\x\\proj\\nach.ts',
      'C:\\Users\\x\\proj\\von.ts',
    ])
    expect([...parsePorcelainZ('/r', ' M src/a.ts\0', 'linux')]).toEqual(['/r/src/a.ts'])
    // Projektordner ist ein Unterordner des Repos, von Node mit `\`, von git mit `/` genannt.
    expect(
      parseStatusMarks(
        'C:/Users/x/repo',
        'C:\\Users\\x\\repo\\app',
        ' M app/src/a.ts\0?? oben.ts\0',
        'win32',
      ),
    ).toEqual({ 'src/a.ts': 'M' })
    expect(parseStatusMarks('/r', '/r', ' M src/a.ts\0', 'darwin')).toEqual({ 'src/a.ts': 'M' })
  })

  it('Projektordner-Schlüssel wie bei Claude Code: alles außer Buchstaben und Ziffern wird -', () => {
    expect(projectKey('C:\\Users\\x\\proj')).toBe('C--Users-x-proj')
    expect(projectKey('D:\\Arbeit\\mein.projekt')).toBe('D--Arbeit-mein-projekt')
  })

  it('PATH steht nach dem Setzen nur einmal in der Umgebung', () => {
    const env: NodeJS.ProcessEnv = { Path: 'C:\\alt', OTHER: '1' }
    setPath(env, 'C:\\neu', 'win32')
    expect(env).toEqual({ PATH: 'C:\\neu', OTHER: '1' })
    const unix: NodeJS.ProcessEnv = { Path: 'x', PATH: '/alt' }
    setPath(unix, '/neu', 'linux')
    expect(unix).toEqual({ Path: 'x', PATH: '/neu' })
  })
})

describe('Übernehmen', () => {
  it('schaltet Hooks unter Windows über einen leeren Ordner ab', () => {
    expect(quietArgs('C:\\Users\\x\\AppData\\Local\\Temp\\h\\hooks', 'win32')).toEqual([
      '-c',
      'core.hooksPath=C:/Users/x/AppData/Local/Temp/h/hooks',
    ])
    expect(quietArgs('/tmp/h/hooks', 'darwin')).toEqual(['-c', 'core.hooksPath=/dev/null'])
  })
  it('legt unter Windows nur an, was dort ein eigener Name ist', () => {
    for (const ok of ['src/a.ts', '.env.local', 'docs/Über uns.md', 'console.log', 'a/com.ts'])
      expect(creatable(ok, 'win32')).toBe(true)
    for (const bad of ['a:b', 'README.md::$DATA', 'x/NUL', 'com1.txt', 'ordner./a', 'a ', 'was?.txt', 'a|b'])
      expect(creatable(bad, 'win32')).toBe(false)
    expect(creatable('a:b', 'darwin')).toBe(true)
  })
})

describe('Zusammenfassung', () => {
  it('ruft claude ohne Tools auf: das leere Argument bleibt eines', () => {
    expect(CLAUDE_ARGS.slice(-2)).toEqual(['--tools', ''])
    expect(CLAUDE_ARGS).toContain('-p')
  })
})

describe('Sync zwischen Mac und Windows', () => {
  const mac = '/Users/a'
  const win = 'C:\\Users\\b'

  it('Windows teilt Ordner unter dem Home mit /', () => {
    expect(sharePath('C:\\Users\\b\\dev\\x', win, 'win32')).toBe('~/dev/x')
    expect(sharePath('c:\\users\\B\\dev\\x', win, 'win32')).toBe('~/dev/x')
    expect(sharePath(win, win, 'win32')).toBe('~')
    expect(sharePath('D:\\x', win, 'win32')).toBe('D:\\x')
    expect(sharePath('C:\\Users\\bb', win, 'win32')).toBe('C:\\Users\\bb')
    expect(sharePath('/Users/a/..x', mac, 'darwin')).toBe('~/..x')
  })
  it('Mac → Windows', () => {
    expect(localPath('~/dev/x', win, 'win32')).toBe('C:\\Users\\b\\dev\\x')
    expect(localPath('~', win, 'win32')).toBe(win)
    expect(localPath('/Users/a/dev/x', win, 'win32')).toBeNull()
    expect(localPath('/opt/x', win, 'win32')).toBeNull()
  })
  it('Windows → Mac', () => {
    expect(localPath('~/dev/x', mac, 'darwin')).toBe('/Users/a/dev/x')
    expect(localPath('D:\\x', mac, 'darwin')).toBeNull()
    expect(localPath('D:/x', mac, 'linux')).toBeNull()
    expect(localPath('\\\\server\\share\\x', mac, 'darwin')).toBeNull()
  })
  it('Windows → Windows: absolut bleibt, hinaus geht nichts', () => {
    expect(localPath('D:\\x\\y', win, 'win32')).toBe('D:\\x\\y')
    expect(localPath('D:/x/y', win, 'win32')).toBe('D:\\x\\y')
    expect(localPath('~/..\\..\\Windows', win, 'win32')).toBeNull()
    expect(localPath('D:\\x\\..\\y', win, 'win32')).toBeNull()
    expect(localPath('~/a/../../b', mac, 'darwin')).toBeNull()
    // Netzwerkpfad: schon nachzusehen meldete den Rechner dort an.
    expect(localPath('\\\\server\\share\\x', win, 'win32')).toBeNull()
    expect(localPath('//server/share/x', win, 'win32')).toBeNull()
    expect(localPath('D:x', win, 'win32')).toBeNull()
  })
  it('Ordner eines Tabs im Projekt', () => {
    expect(shareFolder('C:\\p\\web\\app', 'C:\\p', win, 'win32')).toEqual({ cwd: 'web/app', inProject: true })
    expect(shareFolder('C:\\p', 'C:\\p', win, 'win32')).toEqual({ cwd: '', inProject: true })
    expect(shareFolder('D:\\q', 'C:\\p', win, 'win32')).toEqual({ cwd: 'D:\\q', inProject: false })
    expect(shareFolder('C:\\Users\\b\\y', 'C:\\p', win, 'win32')).toEqual({ cwd: '~/y', inProject: false })
    const tab = (cwd: string, inProject = true): never => ({ inProject, cwd }) as never
    expect(tabFolder(tab('web/app'), 'C:\\p', win, 'win32')).toBe('C:\\p\\web\\app')
    expect(tabFolder(tab(''), 'C:\\p', win, 'win32')).toBe('C:\\p')
    expect(tabFolder(tab('..\\x'), 'C:\\p', win, 'win32')).toBeNull()
    expect(tabFolder(tab('D:\\x'), 'C:\\p', win, 'win32')).toBeNull()
    expect(tabFolder(tab('\\\\server\\x'), 'C:\\p', win, 'win32')).toBeNull()
    expect(tabFolder(tab('C:\\x'), '/p', mac, 'darwin')).toBeNull()
    expect(tabFolder(tab('web/app'), '/p', mac, 'darwin')).toBe('/p/web/app')
    expect(tabFolder(tab('D:\\x', false), 'C:\\p', mac, 'darwin')).toBeNull()
  })
  it('liest die MachineGuid aus der Ausgabe von reg', () => {
    const out =
      '\r\nHKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\Cryptography\r\n    MachineGuid    REG_SZ    1A2B3C4D-aaaa-bbbb-cccc-0123456789ab\r\n\r\n'
    expect(parseMachineGuid(out)).toBe('1a2b3c4d-aaaa-bbbb-cccc-0123456789ab')
    expect(
      parseMachineGuid('ERROR: The system was unable to find the specified registry key or value.'),
    ).toBeNull()
  })
})
