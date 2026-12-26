import { describe, expect, it } from 'vitest'
import { clipboardText, copiedFiles, parseCopiedFiles } from '../src/main/files/copied'
import { isWeakBackend } from '../src/main/keychainHint'
import { isWayland } from '../src/main/notify/wayland'
import { parsePs, psColumns } from '../plugins/resources/src/usage'

describe('Linux', () => {
  it('erkennt Wayland, außer Electron läuft über XWayland', () => {
    expect(isWayland('linux', { XDG_SESSION_TYPE: 'wayland' }, [])).toBe(true)
    expect(isWayland('linux', { WAYLAND_DISPLAY: 'wayland-0' }, [])).toBe(true)
    expect(isWayland('linux', { XDG_SESSION_TYPE: 'x11', WAYLAND_DISPLAY: 'wayland-0' }, [])).toBe(false)
    expect(isWayland('linux', { XDG_SESSION_TYPE: 'wayland' }, ['--ozone-platform=x11'])).toBe(false)
    expect(isWayland('darwin', { XDG_SESSION_TYPE: 'wayland' }, [])).toBe(false)
  })

  it('liest kopierte Dateien aus der Zwischenablage von Nautilus und Dolphin', async () => {
    expect(parseCopiedFiles('copy\nfile:///home/a/Bild%201.png\nfile:///home/a/b.txt')).toEqual([
      '/home/a/Bild 1.png',
      '/home/a/b.txt',
    ])
    expect(parseCopiedFiles('# Kommentar\r\nfile:///tmp/x\r\nhttps://example.com/y\r\n/etc/passwd')).toEqual([
      '/tmp/x',
    ])
    const raw = 'electron application/osclipboard;format="text/uri-list"'
    const items = [
      {
        getType: (type: string) =>
          type === raw ? Promise.resolve(new Blob(['file:///tmp/x'])) : Promise.reject(new Error('fehlt')),
      },
    ]
    const read = (f: string): Promise<string> => clipboardText(items, f)
    expect(await copiedFiles(read, 'linux')).toEqual(['/tmp/x'])
    expect(await copiedFiles(read, 'darwin')).toEqual([])
  })

  it('lehnt Electrons Ablage ohne Schlüsselbund-Dienst ab', () => {
    expect(isWeakBackend('basic_text')).toBe(true)
    expect(isWeakBackend('gnome_libsecret')).toBe(false)
    expect(isWeakBackend('kwallet6')).toBe(false)
  })

  it('nimmt für das Ressourcen-Plugin das Programm aus der Befehlszeile', () => {
    expect(psColumns('linux')).toBe('pid=,ppid=,rss=,pcpu=,args=')
    expect(psColumns('darwin')).toBe('pid=,ppid=,rss=,pcpu=,comm=')
    const out =
      ' 4711     1 20480  1.5 /usr/bin/node /srv/app/server.js --port 3000\n 4712  4711  1024  0,0 -bash'
    expect(parsePs(out, 'linux').map((p) => p.name)).toEqual(['node', 'bash'])
    expect(
      parsePs(' 12 1 2048 0.0 /Applications/My App.app/Contents/MacOS/My App').map((p) => p.name),
    ).toEqual(['My App'])
  })
})
