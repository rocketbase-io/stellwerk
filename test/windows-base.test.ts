import { describe, expect, it } from 'vitest'
import {
  baseName,
  dirName,
  isAbsPath,
  isUnder,
  joinPath,
  relativeTo,
  samePath,
  uriPath,
} from '../src/shared/paths'
import { commandLine, pastePath, psQuote, shQuote } from '../src/shared/shell'
import { batchCommand, findProgram, withExt } from '../src/main/proc/program'

describe('Pfade für jedes System', () => {
  it('erkennt absolute Pfade', () => {
    for (const p of ['/x', 'C:\\x', 'c:/x', 'C:\\', '\\\\server\\share']) expect(isAbsPath(p)).toBe(true)
    for (const p of ['x', './x', '~/x', 'C:x', 'src\\a.ts']) expect(isAbsPath(p)).toBe(false)
  })

  it('liefert Namen und Elternordner', () => {
    expect(baseName('C:\\dev\\app')).toBe('app')
    expect(baseName('/dev/app/')).toBe('app')
    expect(baseName('C:\\')).toBe('C:')
    expect(dirName('C:\\dev\\app')).toBe('C:\\dev')
    expect(dirName('C:\\dev')).toBe('C:\\')
    expect(dirName('/dev')).toBe('/')
    expect(dirName('/a/b/')).toBe('/a')
  })

  it('rechnet relativ zum Projekt, immer mit /', () => {
    expect(relativeTo('C:\\proj', 'C:\\proj\\src\\a.ts')).toBe('src/a.ts')
    expect(relativeTo('C:\\proj', 'c:/proj/src/a.ts')).toBe('src/a.ts')
    expect(relativeTo('C:/Proj/', 'C:\\proj')).toBe('')
    expect(relativeTo('C:\\proj', 'C:\\project\\a.ts')).toBeNull()
    expect(relativeTo('/proj', '/proj/src/a.ts')).toBe('src/a.ts')
    expect(relativeTo('/proj', '/Proj/src/a.ts')).toBeNull()
    expect(relativeTo('/', '/a')).toBe('a')
    expect(isUnder('D:\\x', 'C:\\x\\a')).toBe(false)
    expect(samePath('C:\\Dev\\x\\', 'c:/dev/x')).toBe(true)
  })

  it('hängt mit dem Trenner des Pfads an', () => {
    expect(joinPath('C:\\proj', 'src/a.ts')).toBe('C:\\proj\\src\\a.ts')
    expect(joinPath('/proj/', 'src', 'a.ts')).toBe('/proj/src/a.ts')
  })

  it('liest Pfade aus file-Adressen', () => {
    expect(uriPath('/C:/proj/a.ts')).toBe('C:/proj/a.ts')
    expect(uriPath('/c%3A/proj/a%20b.ts')).toBe('c:/proj/a b.ts')
    expect(uriPath('/proj/a.ts')).toBe('/proj/a.ts')
    expect(relativeTo('C:\\proj', uriPath('/c%3A/proj/src/a.ts'))).toBe('src/a.ts')
  })
})

describe('Quoting für PowerShell', () => {
  it('lässt Einfaches stehen und schützt den Rest', () => {
    expect(psQuote('test')).toBe('test')
    expect(psQuote('--resume')).toBe('--resume')
    expect(psQuote('src\\a.ts')).toBe('src\\a.ts')
    expect(psQuote("It's")).toBe("'It''s'")
    expect(psQuote('@name')).toBe("'@name'")
    expect(psQuote('-Dsurefire.failIfNoSpecifiedTests=false')).toBe(
      "'-Dsurefire.failIfNoSpecifiedTests=false'",
    )
    expect(psQuote('a b')).toBe("'a b'")
    expect(psQuote("a'; calc; '")).toBe("'a''; calc; '''")
    expect(psQuote('a\u2019; calc')).toBe("'a\u2019\u2019; calc'")
    expect(psQuote('')).toBe("''")
  })

  it('setzt & vor ein Programm in Anführungszeichen', () => {
    expect(commandLine('C:\\my proj\\mvnw.cmd', ['clean'], 'win32')).toBe("& 'C:\\my proj\\mvnw.cmd' clean")
    expect(commandLine('npm', ['run', 'dev'], 'win32')).toBe('npm run dev')
    expect(commandLine('/my proj/mvnw', ['clean'], 'linux')).toBe(`${shQuote('/my proj/mvnw')} clean`)
  })

  it('fügt Dateipfade passend zum System ein', () => {
    expect(pastePath('C:\\My Dir\\a.png', 'win32')).toBe('"C:\\My Dir\\a.png"')
    expect(pastePath('C:\\dev\\a.png', 'win32')).toBe('C:\\dev\\a.png')
    expect(pastePath('/My Dir/a.png', 'darwin')).toBe('/My\\ Dir/a.png')
  })
})

describe('Programme unter Windows', () => {
  const files = new Set(['C:\\node\\npm.cmd', 'C:\\node\\npm', 'C:\\node\\node.exe', '/usr/bin/git'])
  const exists = (f: string): boolean => files.has(f)

  it('findet die ausführbare Endung, nie das Shell-Skript daneben', () => {
    expect(findProgram('npm', { path: 'C:\\x;C:\\node', platform: 'win32', exists })).toBe(
      'C:\\node\\npm.cmd',
    )
    expect(findProgram('node', { path: 'C:\\node', platform: 'win32', exists })).toBe('C:\\node\\node.exe')
    expect(findProgram('gh', { path: 'C:\\node', platform: 'win32', exists })).toBeNull()
    expect(withExt('C:\\node\\npm', { platform: 'win32', exists })).toBe('C:\\node\\npm.cmd')
    expect(findProgram('git', { path: '/bin:/usr/bin', platform: 'linux', exists })).toBe('/usr/bin/git')
  })

  it('schützt Argumente vor cmd.exe', () => {
    const [cmd, args] = batchCommand('C:\\node\\npm.cmd', ['install', 'a&calc', 'x y'])
    expect(cmd).toBe('cmd.exe')
    expect(args.slice(0, 3)).toEqual(['/d', '/s', '/c'])
    expect(args[3]).toBe('"C:\\node\\npm.cmd ^"install^" ^"a^&calc^" ^"x^ y^""')
  })
})
