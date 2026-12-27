import { homedir } from 'node:os'
import { describe, expect, it } from 'vitest'
import { readBuilders } from '../src/main/files/builders'
import { isBroadRoot, isProtectedDir } from '../src/main/files/guard'
import { listFiles } from '../src/main/files/list'
import { isSpringProject } from '../src/main/lsp/spring'

const home = '/Users/someone'

describe('Home und geschützte Ordner', () => {
  it('Home und Ordner darüber gelten als zu breit', () => {
    expect(isBroadRoot(home, home)).toBe(true)
    expect(isBroadRoot(`${home}/`, home)).toBe(true)
    expect(isBroadRoot('/Users', home)).toBe(true)
    expect(isBroadRoot('/', home)).toBe(true)
  })

  it('Projektordner im Home sind erlaubt', () => {
    expect(isBroadRoot(`${home}/Development/app`, home)).toBe(false)
    expect(isBroadRoot(`${home}/Documents/app`, home)).toBe(false)
    expect(isBroadRoot('/Users/other', home)).toBe(false)
  })

  it('erkennt die geschützten Ordner direkt im Home', () => {
    // Die Regel stammt von macOS; mit Plattform geprüft, damit der Test auf jedem System dasselbe rechnet.
    for (const platform of ['darwin', 'linux']) {
      for (const n of ['Desktop', 'Documents', 'Downloads', 'Library', 'Movies', 'Music', 'Pictures'])
        expect(isProtectedDir(`${home}/${n}`, home, platform)).toBe(true)
      expect(isProtectedDir(`${home}/Development`, home, platform)).toBe(false)
      expect(isProtectedDir(`${home}/Documents/app`, home, platform)).toBe(false)
    }
  })

  it('Windows schützt keinen Ordner im Home', () => {
    const winHome = 'C:\\Users\\someone'
    for (const n of ['Desktop', 'Documents', 'Downloads'])
      expect(isProtectedDir(`${winHome}\\${n}`, winHome, 'win32')).toBe(false)
  })

  it('durchsucht das echte Home nicht', async () => {
    expect(await listFiles(homedir())).toEqual({ files: [], ignored: [] })
    expect(readBuilders(homedir())).toEqual([])
    expect(isSpringProject(homedir())).toBe(false)
  })
})
