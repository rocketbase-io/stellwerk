import { describe, expect, it } from 'vitest'
import { folderName, tabName, winBuildNumber } from '../src/shared/names'
import { isShell, platformOf, shortPath } from '../src/renderer/src/format'
import {
  asDirQuery,
  isPathQuery,
  parentQuery,
  splitQuery,
  systemPickerKey,
  tilde,
} from '../src/renderer/src/dialogs/paths'
import { findFileLinks, normalizePath, resolveLinkPath } from '../src/renderer/src/terminal/fileLinks'
import { isMenuKey, winClipboardKey, type KeyInfo } from '../src/shared/termKeys'

const key = (k: string, mods: Partial<KeyInfo> = {}): KeyInfo => ({
  key: k,
  ctrlKey: false,
  shiftKey: false,
  altKey: false,
  metaKey: false,
  ...mods,
})

describe('System und Shell', () => {
  it('erkennt das System aus der Kennung des Browsers', () => {
    expect(platformOf('Mozilla/5.0 (Windows NT 10.0; Win64; x64) Electron/33')).toBe('win32')
    expect(platformOf('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Electron/33')).toBe('darwin')
    expect(platformOf('Mozilla/5.0 (X11; Linux x86_64) Electron/33')).toBe('linux')
    expect(platformOf('', 'Windows')).toBe('win32')
  })
  it('liest die Build-Nummer von Windows', () => {
    expect(winBuildNumber('10.0.22631')).toBe(22631)
    expect(winBuildNumber('10.0')).toBe(0)
    expect(winBuildNumber('')).toBe(0)
  })
  it('hält PowerShell und cmd für eine ruhige Shell', () => {
    for (const p of ['powershell', 'pwsh', 'cmd', 'powershell.exe', 'PWSH.EXE', 'Cmd.exe', 'zsh', '-zsh', ''])
      expect(isShell(p), p).toBe(true)
    for (const p of ['node', 'node.exe', 'claude', 'git']) expect(isShell(p), p).toBe(false)
  })
})

describe('Namen und Kurzpfade', () => {
  it('nimmt den letzten Ordner als Namen, auch unter Windows', () => {
    expect(folderName('C:\\Users\\x\\dev\\projekt', 'C:\\Users\\x')).toBe('projekt')
    expect(folderName('c:\\users\\X\\', 'C:\\Users\\x')).toBe('~')
    expect(folderName('C:\\', 'C:\\Users\\x')).toBe('C:')
    expect(folderName('/Users/x/projekt', '/Users/x')).toBe('projekt')
    expect(folderName('/Users/x', '/Users/x')).toBe('~')
    expect(tabName({ customName: null, claude: null, cwd: 'D:\\work\\app' }, 'C:\\Users\\x')).toBe('app')
  })
  it('kürzt Pfade im Home und außerhalb', () => {
    expect(shortPath('C:\\Users\\x\\workspace\\rocketbase\\app', 'C:\\Users\\x')).toBe('~\\w\\r\\app')
    expect(shortPath('C:\\Users\\x\\code', 'C:\\Users\\x')).toBe('~\\code')
    expect(shortPath('C:\\Users\\x', 'C:\\Users\\x')).toBe('~')
    expect(shortPath('D:\\dev\\projekte\\.cache\\name', 'C:\\Users\\x')).toBe('D:\\d\\p\\.c\\name')
    expect(shortPath('D:\\dev\\name', 'C:\\Users\\x')).toBe('D:\\dev\\name')
    expect(shortPath('\\\\server\\share\\team\\name', 'C:\\Users\\x')).toBe('\\\\server\\s\\t\\name')
    // Unverändert auf macOS und Linux.
    expect(shortPath('/Users/x/workspace/r/name', '/Users/x')).toBe('~/w/r/name')
    expect(shortPath('/opt/tools/.cfg/name', '/Users/x')).toBe('/o/t/.c/name')
    expect(shortPath('/opt/name', '/Users/x')).toBe('/opt/name')
    expect(shortPath('/Users/xy/a/b/c', '/Users/x')).toBe('/U/x/a/b/c')
  })
})

describe('Ordnerauswahl', () => {
  it('hält Laufwerke nur unter Windows für einen Pfad', () => {
    for (const q of ['C:\\', 'C:\\Users', 'c:/dev', '~\\', '~/', '/', '\\\\server\\share'])
      expect(isPathQuery(q, 'win32'), q).toBe(true)
    expect(isPathQuery('projekt', 'win32')).toBe(false)
    expect(isPathQuery('C:\\Users', 'darwin')).toBe(false)
    expect(isPathQuery('~\\', 'linux')).toBe(false)
    expect(isPathQuery('~/a', 'darwin')).toBe(true)
  })
  it('trennt Ordner und Filter an beiden Trennern', () => {
    expect(splitQuery('C:\\Users\\ma', 'win32')).toEqual({ dir: 'C:\\Users\\', filter: 'ma' })
    expect(splitQuery('~\\dev/ne', 'win32')).toEqual({ dir: '~\\dev/', filter: 'ne' })
    expect(splitQuery('~/a\\b', 'darwin')).toEqual({ dir: '~/', filter: 'a\\b' })
  })
  it('geht eine Ebene hoch und bleibt an der Wurzel stehen', () => {
    expect(parentQuery('C:\\Users\\x\\', 'win32')).toBe('C:\\Users\\')
    expect(parentQuery('C:\\Users\\ma', 'win32')).toBe('C:\\Users\\')
    expect(parentQuery('C:\\', 'win32')).toBe('C:\\')
    expect(parentQuery('~\\a\\', 'win32')).toBe('~\\')
    expect(parentQuery('~\\', 'win32')).toBe('~\\')
    expect(parentQuery('~/a/b/', 'darwin')).toBe('~/a/')
    expect(parentQuery('/', 'darwin')).toBe('/')
  })
  it('zeigt das Home als ~ mit dem Trenner des Pfads', () => {
    expect(tilde('C:\\Users\\x\\dev\\app', 'C:\\Users\\x')).toBe('~\\dev\\app')
    expect(tilde('c:\\users\\x', 'C:\\Users\\x')).toBe('~')
    expect(tilde('D:\\dev', 'C:\\Users\\x')).toBe('D:\\dev')
    expect(tilde('/Users/x/a', '/Users/x')).toBe('~/a')
    expect(tilde('/Users/xy', '/Users/x')).toBe('/Users/xy')
    expect(tilde('/a', '')).toBe('/a')
  })
  it('hängt den Trenner des Pfads an', () => {
    expect(asDirQuery('C:\\Users\\x')).toBe('C:\\Users\\x\\')
    expect(asDirQuery('C:\\')).toBe('C:\\')
    expect(asDirQuery('~', '\\')).toBe('~\\')
    expect(asDirQuery('/Users/x')).toBe('/Users/x/')
    expect(asDirQuery('/')).toBe('/')
  })
  it('nennt den Dateimanager des Systems', () => {
    expect(systemPickerKey('darwin')).toBe('folder.system')
    expect(systemPickerKey('win32')).toBe('folder.systemWin')
    expect(systemPickerKey('linux')).toBe('folder.systemOther')
  })
})

describe('Datei-Links im Terminal', () => {
  const paths = (text: string): string[] => findFileLinks(text).map((l) => l.path)
  it('erkennt Windows-Pfade mit Zeile und Spalte', () => {
    expect(findFileLinks('at C:\\proj\\src\\foo.ts:12:5')[0]).toMatchObject({
      path: 'C:\\proj\\src\\foo.ts',
      line: 12,
      col: 5,
    })
    expect(findFileLinks('.\\src\\foo.ts:12')[0]).toMatchObject({ path: '.\\src\\foo.ts', line: 12 })
    expect(paths('error in src\\foo.ts and C:/proj/src/bar.ts')).toEqual([
      'src\\foo.ts',
      'C:/proj/src/bar.ts',
    ])
    expect(paths('src\\a.ts(3,4): error')).toEqual(['src\\a.ts'])
  })
  it('hält Text mit Backslash nicht für einen Pfad', () => {
    expect(paths('DOM\\user hat sich angemeldet')).toEqual([])
    expect(paths('Zeile eins\\nZeile zwei')).toEqual([])
    expect(paths('\\\\server\\share\\ordner')).toEqual([])
  })
  it('löst gegen Arbeitsordner und Projekt auf', () => {
    const ctx = {
      cwd: 'C:\\proj\\pkg\\x',
      root: 'C:\\proj',
      home: 'C:\\Users\\x',
      files: new Set(['src/a.ts', 'pkg/x/y.ts']),
    }
    expect(resolveLinkPath('y.ts', ctx)).toBe('pkg/x/y.ts')
    expect(resolveLinkPath('.\\y.ts', ctx)).toBe('pkg/x/y.ts')
    expect(resolveLinkPath('src\\a.ts', ctx)).toBe('src/a.ts')
    expect(resolveLinkPath('..\\..\\src\\a.ts', ctx)).toBe('src/a.ts')
    expect(resolveLinkPath('C:\\proj\\src\\a.ts', ctx)).toBe('src/a.ts')
    expect(resolveLinkPath('c:/PROJ/src/a.ts', ctx)).toBe('src/a.ts')
    expect(resolveLinkPath('D:\\proj\\src\\a.ts', ctx)).toBeNull()
    expect(resolveLinkPath('\\\\server\\proj\\src\\a.ts', ctx)).toBeNull()
    expect(resolveLinkPath('fehlt.ts', ctx)).toBeNull()
    expect(normalizePath('C:\\a\\.\\b\\..\\c')).toBe('C:/a/c')
    expect(normalizePath('/a/./b/../c')).toBe('/a/c')
  })
  it('findet das Projekt im Home über ~', () => {
    const ctx = {
      cwd: 'C:\\Users\\x\\p',
      root: 'C:\\Users\\x\\p',
      home: 'C:\\Users\\x',
      files: new Set(['a.ts']),
    }
    expect(resolveLinkPath('~\\p\\a.ts', ctx)).toBe('a.ts')
    expect(resolveLinkPath('~/p/a.ts', ctx)).toBe('a.ts')
  })
})

describe('Tasten im Terminal', () => {
  it('lässt die Tab-Kürzel des Menüs durch', () => {
    expect(isMenuKey(key('F2'))).toBe(true)
    expect(isMenuKey(key('PageDown', { ctrlKey: true }))).toBe(true)
    expect(isMenuKey(key('PageUp', { ctrlKey: true }))).toBe(true)
    expect(isMenuKey(key('Tab', { ctrlKey: true }))).toBe(true)
    expect(isMenuKey(key('Tab', { ctrlKey: true, shiftKey: true }))).toBe(true)
    expect(isMenuKey(key('3', { altKey: true }))).toBe(true)
  })
  it('lässt dem Programm alles andere', () => {
    expect(isMenuKey(key('Tab'))).toBe(false)
    expect(isMenuKey(key('Tab', { shiftKey: true }))).toBe(false)
    expect(isMenuKey(key('PageUp'))).toBe(false)
    expect(isMenuKey(key('F2', { shiftKey: true }))).toBe(false)
    expect(isMenuKey(key('0', { altKey: true }))).toBe(false)
    // AltGr meldet Windows als Ctrl+Alt: damit tippt man Zeichen.
    expect(isMenuKey(key('2', { altKey: true, ctrlKey: true }))).toBe(false)
    expect(isMenuKey(key('3'))).toBe(false)
  })
  it('kopiert mit Ctrl+C nur, wenn etwas markiert ist', () => {
    expect(winClipboardKey(key('c', { ctrlKey: true }), true)).toBe('copy')
    expect(winClipboardKey(key('c', { ctrlKey: true }), false)).toBeNull()
    expect(winClipboardKey(key('V', { ctrlKey: true }), false)).toBe('paste')
    expect(winClipboardKey(key('v', { ctrlKey: true, shiftKey: true }), false)).toBeNull()
    expect(winClipboardKey(key('v', { ctrlKey: true, altKey: true }), false)).toBeNull()
    expect(winClipboardKey(key('v'), true)).toBeNull()
  })
})
