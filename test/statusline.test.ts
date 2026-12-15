import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { EMPTY_ACCOUNT, mergeLiveLimits } from '../src/main/claude/account'
import {
  installStatusLine,
  parseStatusLineLimits,
  uninstallStatusLine,
  liveLimitsFile,
} from '../src/main/claude/statusline'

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

describe('install/uninstallStatusLine', () => {
  let root: string
  let dir: string
  let claude: string
  const settings = (): Record<string, unknown> =>
    JSON.parse(readFileSync(join(claude, 'settings.json'), 'utf8'))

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

  it('trägt sich ein, das Skript legt die Daten ab, Austragen entfernt den Eintrag', async () => {
    await installStatusLine(dir)
    const sl = settings().statusLine as { command: string }
    expect(sl.command).toContain('statusline.sh')
    execFileSync('/bin/sh', ['-c', sl.command], { input: JSON.stringify(input) })
    expect(parseStatusLineLimits(JSON.parse(readFileSync(liveLimitsFile(dir), 'utf8')))).not.toBeNull()

    await uninstallStatusLine(dir)
    expect(settings().statusLine).toBeUndefined()
  })

  it('ersetzt den Eintrag der alten pitstop-App, statt ihn zu verketten', async () => {
    execFileSync('mkdir', ['-p', claude])
    const old = { type: 'command', command: "/bin/sh '/x/pitstop/statusline.sh'" }
    writeFileSync(join(claude, 'settings.json'), JSON.stringify({ statusLine: old }))
    await installStatusLine(dir)
    expect((settings().statusLine as { command: string }).command).toContain('stellwerk data')
    expect(existsSync(join(dir, 'statusline-next.sh'))).toBe(false)
  })

  it('verkettet eine vorhandene Statusline und stellt sie wieder her', async () => {
    const original = { type: 'command', command: 'echo hallo', padding: 1 }
    execFileSync('mkdir', ['-p', claude])
    writeFileSync(join(claude, 'settings.json'), JSON.stringify({ model: 'opus', statusLine: original }))
    await installStatusLine(dir)
    const s = settings()
    expect(s.model).toBe('opus')
    expect(s.statusLine).toMatchObject({ padding: 1 })
    const out = execFileSync('/bin/sh', ['-c', (s.statusLine as { command: string }).command], {
      input: JSON.stringify(input),
    }).toString()
    expect(out.trim()).toBe('hallo')

    await installStatusLine(dir) // zweiter Start ändert nichts
    await uninstallStatusLine(dir)
    expect(settings().statusLine).toEqual(original)
    expect(existsSync(liveLimitsFile(dir))).toBe(false)
  })

  it('fasst eine kaputte settings.json nicht an', async () => {
    execFileSync('mkdir', ['-p', claude])
    writeFileSync(join(claude, 'settings.json'), '{ kaputt')
    await installStatusLine(dir)
    expect(readFileSync(join(claude, 'settings.json'), 'utf8')).toBe('{ kaputt')
  })
})
