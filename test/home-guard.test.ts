import { homedir } from 'node:os'
import { join } from 'node:path'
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
    for (const n of ['Desktop', 'Documents', 'Downloads', 'Library', 'Movies', 'Music', 'Pictures'])
      expect(isProtectedDir(join(home, n), home)).toBe(true)
    expect(isProtectedDir(join(home, 'Development'), home)).toBe(false)
    expect(isProtectedDir(join(home, 'Documents', 'app'), home)).toBe(false)
  })

  it('durchsucht das echte Home nicht', async () => {
    expect(await listFiles(homedir())).toEqual({ files: [], ignored: [] })
    expect(readBuilders(homedir(), (s) => s)).toEqual([])
    expect(isSpringProject(homedir())).toBe(false)
  })
})
