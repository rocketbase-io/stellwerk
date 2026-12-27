import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { execFileSync, spawnSync } from 'node:child_process'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { EMPTY_ACCOUNT, mergeLiveLimits } from '../src/main/claude/account'
import {
  DEBUG_ENV,
  SCRIPT,
  SCRIPT_NAME,
  SCRIPT_NAME_PS,
  SCRIPT_PS,
  installStatusLine,
  parseStatusLineLimits,
  statusLineCommand,
  uninstallStatusLine,
  liveLimitsFile,
} from '../src/main/claude/statusline'
import { toPosix } from '../src/shared/paths'

const input = {
  session_id: 'x',
  rate_limits: {
    five_hour: { used_percentage: 23.5, resets_at: 1738425600 },
    seven_day: { used_percentage: 41.2, resets_at: 1738857600 },
  },
}

describe('parseStatusLineLimits', () => {
  it('liest beide Fenster und rechnet Sekunden in ms um', () => {
    expect(parseStatusLineLimits(input)).toEqual({
      fiveHour: { utilization: 23.5, resetsAt: 1738425600_000 },
      sevenDay: { utilization: 41.2, resetsAt: 1738857600_000 },
    })
  })
  it('null ohne rate_limits', () => {
    expect(parseStatusLineLimits({ session_id: 'x' })).toBeNull()
    expect(parseStatusLineLimits({ rate_limits: {} })).toBeNull()
  })
})

describe('mergeLiveLimits', () => {
  const base = {
    ...EMPTY_ACCOUNT,
    loggedIn: true,
    fetchedAt: 1000,
    fiveHour: { utilization: 1, resetsAt: 5 },
  }
  const live = { fiveHour: { utilization: 50, resetsAt: 9 }, sevenDay: null }
  it('neuere Live-Daten gewinnen', () => {
    expect(mergeLiveLimits(base, live, 2000)).toMatchObject({ fiveHour: live.fiveHour, fetchedAt: 2000 })
  })
  it('älterer Live-Stand verliert gegen den Cache', () => {
    expect(mergeLiveLimits(base, live, 500)).toBe(base)
  })
  it('ohne Anmeldung bleibt es beim Cache', () => {
    expect(mergeLiveLimits({ ...base, loggedIn: false }, live, 2000).fiveHour).toEqual(base.fiveHour)
  })
})

// Beide Formen des Eintrags lassen sich auf jedem System prüfen: die Plattform ist ein Parameter. Ausgeführt wird das
// Skript nur dort, wo es seine Shell gibt (`/bin/sh` bzw. Windows PowerShell).
const FORMS = [
  { platform: 'linux', script: SCRIPT_NAME, text: SCRIPT },
  { platform: 'win32', script: SCRIPT_NAME_PS, text: SCRIPT_PS },
] as const

describe('install/uninstallStatusLine', () => {
  let root: string
  let dir: string
  let claude: string
  const settings = (): Record<string, unknown> =>
    JSON.parse(readFileSync(join(claude, 'settings.json'), 'utf8'))
  const command = (): string => (settings().statusLine as { command: string }).command
  const preset = (data: unknown): void => {
    mkdirSync(claude, { recursive: true })
    writeFileSync(join(claude, 'settings.json'), typeof data === 'string' ? data : JSON.stringify(data))
  }

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'stellwerk-sl-'))
    dir = join(root, 'stellwerk data')
    claude = join(root, 'claude')
    process.env.CLAUDE_CONFIG_DIR = claude
  })
  afterEach(() => {
    delete process.env.CLAUDE_CONFIG_DIR
    rmSync(root, { recursive: true, force: true })
  })

  describe.each(FORMS)('Eintrag für $platform', ({ platform, script, text }) => {
    it('trägt sich ein und legt das Skript ab, Austragen entfernt den Eintrag', async () => {
      await installStatusLine(dir, platform)
      expect(command()).toContain(script)
      expect(command()).toBe(statusLineCommand(dir, platform))
      expect(readFileSync(join(dir, script), 'utf8')).toBe(text)

      await uninstallStatusLine(dir)
      expect(settings().statusLine).toBeUndefined()
    })

    it('ersetzt den Eintrag der alten pitstop-App, statt ihn zu verketten', async () => {
      preset({ statusLine: { type: 'command', command: "/bin/sh '/x/pitstop/statusline.sh'" } })
      await installStatusLine(dir, platform)
      expect(command()).toContain('stellwerk data')
      expect(existsSync(join(dir, 'statusline-next.sh'))).toBe(false)
    })

    it('verkettet eine vorhandene Statusline und stellt sie wieder her', async () => {
      const original = { type: 'command', command: 'echo hallo', padding: 1 }
      preset({ model: 'opus', statusLine: original })
      await installStatusLine(dir, platform)
      const s = settings()
      expect(s.model).toBe('opus')
      expect(s.statusLine).toEqual({ ...original, command: statusLineCommand(dir, platform) })
      expect(readFileSync(join(dir, 'statusline-next.sh'), 'utf8')).toBe('echo hallo\n')

      await installStatusLine(dir, platform) // zweiter Start ändert nichts
      expect(readFileSync(join(dir, 'statusline-next.sh'), 'utf8')).toBe('echo hallo\n')
      writeFileSync(liveLimitsFile(dir), JSON.stringify(input))
      await uninstallStatusLine(dir)
      expect(settings().statusLine).toEqual(original)
      expect(existsSync(liveLimitsFile(dir))).toBe(false)
      expect(existsSync(join(dir, 'statusline-next.sh'))).toBe(false)
    })

    it('fasst eine kaputte settings.json nicht an', async () => {
      preset('{ kaputt')
      await installStatusLine(dir, platform)
      expect(readFileSync(join(claude, 'settings.json'), 'utf8')).toBe('{ kaputt')
    })
  })

  // Unter Windows gibt es `/bin/sh` nicht; dort läuft das PowerShell-Skript (Gegenstück unten).
  describe.skipIf(!existsSync('/bin/sh'))('das sh-Skript läuft', () => {
    const run = (): string =>
      execFileSync('/bin/sh', ['-c', command()], { input: JSON.stringify(input) }).toString()

    it('legt die Daten ab', async () => {
      await installStatusLine(dir, 'linux')
      expect(run()).toBe('')
      expect(readFileSync(liveLimitsFile(dir), 'utf8')).toBe(JSON.stringify(input))
      expect(parseStatusLineLimits(JSON.parse(readFileSync(liveLimitsFile(dir), 'utf8')))).not.toBeNull()
    })

    it('ruft die fremde Statusline mit denselben Daten auf', async () => {
      preset({ statusLine: { type: 'command', command: 'echo hallo; cat' } })
      await installStatusLine(dir, 'linux')
      expect(run()).toBe(`hallo\n${JSON.stringify(input)}`)
      expect(readFileSync(liveLimitsFile(dir), 'utf8')).toBe(JSON.stringify(input))
    })
  })

  // Windows PowerShell gibt es nur unter Windows; das Skript sucht dort außerdem Git Bash.
  describe.skipIf(process.platform !== 'win32')('das PowerShell-Skript läuft', () => {
    const TIMEOUT = 120_000
    // Umlaute und ein Zeichen außerhalb von Latin-1: die Daten müssen Byte für Byte durchgehen.
    const data = (pct: number): Buffer =>
      Buffer.from(
        JSON.stringify({
          session_id: 'x',
          session_name: 'Grüße für 5 €',
          rate_limits: { five_hour: { used_percentage: pct, resets_at: 1738425600 } },
        }),
        'utf8',
      )

    /** Umgebung des Tests mit Änderungen; Namen ohne Rücksicht auf Großschreibung (`Path`/`PATH`), undefined entfernt. */
    const envWith = (over: Record<string, string | undefined>): NodeJS.ProcessEnv => {
      const drop = new Set(Object.keys(over).map((k) => k.toUpperCase()))
      const env: NodeJS.ProcessEnv = {}
      for (const [k, v] of Object.entries(process.env)) if (!drop.has(k.toUpperCase())) env[k] = v
      for (const [k, v] of Object.entries(over)) if (v !== undefined) env[k] = v
      return env
    }
    const nodeDir = dirname(process.execPath)
    const path = (...more: string[]): string => [nodeDir, ...more].join(';')

    interface Ran {
      stdout: string
      stderr: string
      /** Alles, was beim Suchen eines Fehlers hilft – gehört in jede Meldung. */
      report: string
    }
    /** Führt den Befehl aus `settings.json` aus: über cmd.exe oder, mit `bash`, über Git Bash. */
    const run = (stdin: Buffer, env: NodeJS.ProcessEnv, bash?: string): Ran => {
      const cmd = command()
      const o = { input: stdin, env, windowsHide: true, timeout: 60_000 }
      const r = bash ? spawnSync(bash, ['-c', cmd], o) : spawnSync(cmd, { ...o, shell: true })
      const stdout = r.stdout?.toString('utf8') ?? ''
      const stderr = r.stderr?.toString('utf8') ?? ''
      const report = [
        `Befehl (${bash ?? 'cmd.exe'}): ${cmd}`,
        `Exit: ${r.status}, Signal: ${r.signal}, Startfehler: ${r.error?.message ?? '–'}`,
        `stdout: ${JSON.stringify(stdout)}`,
        `stderr: ${stderr}`,
        `Ordner: ${existsSync(dir) ? readdirSync(dir).join(', ') : 'fehlt'}`,
      ].join('\n')
      expect(r.error, report).toBeUndefined()
      expect(r.status, report).toBe(0)
      // Mit `DEBUG_ENV` nennt das Skript jeden abgefangenen Fehler; die Zeile `next:` ist nur der gewählte Weg.
      const errors = stderr.split(/\r?\n/).filter((l) => l.trim() && !l.includes('next: '))
      expect(errors, report).toEqual([])
      return { stdout, stderr, report }
    }
    const stored = (): string => readFileSync(liveLimitsFile(dir), 'utf8')
    const gitBash = [
      process.env.CLAUDE_CODE_GIT_BASH_PATH,
      process.env.ProgramFiles && join(process.env.ProgramFiles, 'Git', 'bin', 'bash.exe'),
    ].find((f): f is string => !!f && existsSync(f))

    it(
      'legt die Daten unverändert und ohne BOM ab, auch über eine vorhandene Datei',
      async () => {
        await installStatusLine(dir, 'win32')
        expect(command()).toBe(statusLineCommand(dir, 'win32'))
        const env = envWith({ [DEBUG_ENV]: '1' })

        const first = run(data(23.5), env)
        expect(first.stdout, first.report).toBe('')
        expect(existsSync(liveLimitsFile(dir)), first.report).toBe(true)
        // Als Text verglichen fiele ein BOM als `\ufeff` auf, als Bytes auch eine andere Kodierung.
        expect(stored(), first.report).toBe(data(23.5).toString('utf8'))
        expect(readFileSync(liveLimitsFile(dir)).equals(data(23.5)), first.report).toBe(true)
        expect(parseStatusLineLimits(JSON.parse(stored()))).toEqual({
          fiveHour: { utilization: 23.5, resetsAt: 1738425600_000 },
          sevenDay: null,
        })

        // Zweiter Aufruf: die Datei gibt es schon (`[IO.File]::Replace`), es bleibt keine Zwischendatei liegen.
        const second = run(data(50), env)
        expect(stored(), second.report).toBe(data(50).toString('utf8'))
        expect(readdirSync(dir).sort(), second.report).toEqual([SCRIPT_NAME_PS, 'statusline.json'].sort())

        // Derselbe Befehl in Git Bash, wo Claude Code ihn ausführt, wenn es installiert ist.
        if (gitBash) {
          const third = run(data(75), env, gitBash)
          expect(third.stdout, third.report).toBe('')
          expect(stored(), third.report).toBe(data(75).toString('utf8'))
        }

        await uninstallStatusLine(dir)
        expect(settings().statusLine).toBeUndefined()
        expect(existsSync(liveLimitsFile(dir))).toBe(false)
      },
      TIMEOUT,
    )

    it(
      'ruft die fremde Statusline mit denselben Daten auf: über Git Bash und ohne es über PowerShell',
      async () => {
        // Liest stdin und antwortet mit einem Wert daraus: so zeigt die Ausgabe, dass die Daten ankamen.
        const foreign = join(root, 'foreign.mjs')
        writeFileSync(
          foreign,
          "let s = ''\nprocess.stdin.on('data', (d) => (s += d)).on('end', () => process.stdout.write('hallo ' + JSON.parse(s).session_id))\n",
        )
        // In doppelten Anführungszeichen und mit `/`: so liest es bash wie PowerShell, auch mit Leerzeichen im Pfad.
        const original = { type: 'command', command: `node "${toPosix(foreign)}"`, padding: 1 }
        preset({ statusLine: original })
        await installStatusLine(dir, 'win32')
        expect(settings().statusLine).toEqual({ ...original, command: statusLineCommand(dir, 'win32') })

        // 1. Wie auf dem Rechner: mit Git Bash, wenn das Skript eines findet, sonst mit PowerShell.
        const found = run(data(23.5), envWith({ [DEBUG_ENV]: '1', PATH: path(process.env.PATH ?? '') }))
        expect(found.stderr, found.report).toContain('next: ')
        expect(found.stdout.trim(), found.report).toBe('hallo x')
        expect(stored(), found.report).toBe(data(23.5).toString('utf8'))

        // 2. Ohne Git: weder in PATH noch an den üblichen Orten. Dann läuft `statusline-next.ps1` in PowerShell.
        const empty = join(root, 'leer')
        mkdirSync(empty)
        const sys = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32')
        const bare = envWith({
          [DEBUG_ENV]: '1',
          PATH: path(sys, join(sys, 'WindowsPowerShell', 'v1.0')),
          ProgramFiles: empty,
          LOCALAPPDATA: empty,
          CLAUDE_CODE_GIT_BASH_PATH: undefined,
        })
        const plain = run(data(50), bare)
        expect(plain.stderr, plain.report).toContain('next: powershell.exe')
        expect(plain.stdout.trim(), plain.report).toBe('hallo x')
        expect(stored(), plain.report).toBe(data(50).toString('utf8'))

        await uninstallStatusLine(dir)
        expect(settings().statusLine).toEqual(original)
        expect(existsSync(join(dir, 'statusline-next.ps1'))).toBe(false)
      },
      TIMEOUT,
    )
  })
})
