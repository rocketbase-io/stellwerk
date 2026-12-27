import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { APP_ID, appUserModelId, isBareAlt, OTHER_KEYS } from '../src/main/desktop'
import { TOAST_WIDTH, toastBounds } from '../src/main/notify/place'
import { systemInfo, windowsMajor } from '../src/shared/stats'
import { installArgs } from '../src/shared/update'

const root = join(__dirname, '..')
// Unter Windows checkt git die Dateien mit CRLF aus; die Muster unten rechnen mit `\n`.
const read = (file: string): string => readFileSync(join(root, file), 'utf8').replace(/\r\n/g, '\n')

describe('Windows: Taskleiste', () => {
  it('Kennung wie die appId, mit der NSIS die Verknüpfung anlegt; Dev getrennt', () => {
    expect(/^appId: (\S+)$/m.exec(read('electron-builder.yml'))?.[1]).toBe(APP_ID)
    expect(appUserModelId(true)).toBe(APP_ID)
    expect(appUserModelId(false)).not.toBe(APP_ID)
  })
})

describe('Windows: Tastatur', () => {
  it('nur die Alt-Taste allein wird abgefangen, AltGr und Alt+Taste nicht', () => {
    expect(isBareAlt({ key: 'Alt' })).toBe(true)
    expect(isBareAlt({ key: 'AltGraph' })).toBe(false)
    expect(isBareAlt({ key: 'b' })).toBe(false)
  })

  /** Kürzel des Menüs, wie sie außerhalb von macOS gelten – aus dem Quelltext, das Menü selbst braucht Electron. */
  function otherAccelerators(): string[] {
    const out: string[] = []
    const keys: Record<string, string> = OTHER_KEYS
    for (const m of read('src/main/index.ts').matchAll(/accelerator: ([^\n]+?),?\n/g)) {
      const expr = m[1].replace(/^isMac \? [^:]+ : /, '')
      const named = /^OTHER_KEYS\.(\w+)$/.exec(expr)
      const viaKey = /^key\('(.+)'\)$/.exec(expr)
      const literal = /^'([^']+)'$/.exec(expr)
      if (named) out.push(keys[named[1]])
      else if (viaKey) out.push(`Ctrl+Shift+${viaKey[1]}`)
      else if (literal && !/^Cmd\+/.test(literal[1])) out.push(literal[1].replace('CmdOrCtrl', 'Ctrl'))
    }
    return out
  }

  it('kein Kürzel ist doppelt belegt', () => {
    const all = otherAccelerators()
    expect(all.length).toBeGreaterThan(30)
    expect(all).not.toContain(undefined)
    // Tab schließen steht im Menü und als Hinweis im Kontextmenü des Tabs.
    const twice = all.filter((a, i) => all.indexOf(a) !== i).filter((a) => a !== 'Ctrl+Shift+W')
    expect(twice).toEqual([])
  })

  it('kein Kürzel liegt auf AltGr+Buchstabe (Ctrl+Alt)', () => {
    const altGr = otherAccelerators().filter((a) => /^Ctrl\+Alt\+[A-Z]$/.test(a))
    expect(altGr).toEqual([])
    for (const a of Object.values(OTHER_KEYS)) expect(a).toMatch(/^Ctrl\+Shift\+[A-Z]$/)
  })

  it('Tasten der Shell ohne Umschalttaste meldet das Menü nicht an', () => {
    const src = read('src/main/index.ts')
    for (const a of ["'CmdOrCtrl+Z'", "isMac ? 'Cmd+Shift+Z' : 'Ctrl+Y'", "'CmdOrCtrl+X'", "'Ctrl+G'"]) {
      const at = src.indexOf(`accelerator: ${a},`)
      expect(at, a).toBeGreaterThan(0)
      expect(src.slice(at, at + 120), a).toContain('...shownOnly')
    }
  })
})

describe('Windows: Benachrichtigungen', () => {
  const area = { x: 0, y: 0, width: 1920, height: 1040 }

  it('unten rechts über der Taskleiste, sonst oben rechts', () => {
    const win = toastBounds(area, 2, 'win32')
    expect(win.x + win.width).toBe(1920 - 14)
    expect(win.y + win.height).toBe(1040 - 14)
    expect(win.width).toBe(TOAST_WIDTH)
    for (const p of ['darwin', 'linux']) expect(toastBounds(area, 2, p)).toEqual({ ...win, y: 14 })
  })

  it('zweiter Bildschirm links oder über dem ersten; nie über den oberen Rand hinaus', () => {
    const left = toastBounds({ x: -1280, y: 200, width: 1280, height: 720 }, 1, 'win32')
    expect(left.x + left.width).toBe(-14)
    expect(left.y + left.height).toBe(200 + 720 - 14)
    expect(toastBounds({ x: 0, y: 0, width: 800, height: 100 }, 4, 'win32').y).toBe(14)
  })
})

describe('Windows: Updates und Statistik', () => {
  it('auf Klick still installieren und neu starten, sonst wie bisher', () => {
    expect(installArgs('win32')).toEqual([true, true])
    expect(installArgs('darwin')).toEqual([])
    expect(installArgs('linux')).toEqual([])
  })

  it('Windows 11 an der Build-Nummer, Paketart nsis', () => {
    expect(windowsMajor('10.0.19045')).toBe('10')
    expect(windowsMajor('10.0.22000')).toBe('11')
    expect(windowsMajor('10.0.26100')).toBe('11')
    expect(windowsMajor('')).toBe('')
    const input = { platform: 'win32', osRelease: '', wayland: false, appImage: false }
    expect(systemInfo({ ...input, systemVersion: '10.0.26100' })).toEqual({
      platform: 'windows',
      os: 'windows-11',
      pkg: 'nsis',
    })
    expect(systemInfo({ ...input, systemVersion: '' }).os).toBe('windows')
  })

  it('der Dienst nimmt die Angaben von Windows an', () => {
    const server = read('services/sync/server.ts')
    const form = (name: string): RegExp =>
      new RegExp(new RegExp(`^  ${name}: /(.+)/,$`, 'm').exec(server)![1])
    const info = systemInfo({
      platform: 'win32',
      systemVersion: '10.0.19045',
      osRelease: '',
      wayland: false,
      appImage: false,
    })
    for (const [name, value] of Object.entries(info)) expect(value, name).toMatch(form(name))
  })
})
