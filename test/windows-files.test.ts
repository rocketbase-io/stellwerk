import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { browseCreate, expandPath, listDrives } from '../src/main/files/browse'
import { readBuilders, wrapperProgram } from '../src/main/files/builders'
import { parseTsc } from '../src/main/files/check'
import { buildProgram, localBin } from '../src/main/files/format'
import { isBroadRoot, isInside, isProtectedDir } from '../src/main/files/guard'
import { cmdSafe, winNameProblem } from '../src/main/files/names'
import { isBusyError, replaceFile, replaceFileSync } from '../src/main/files/replace'
import { parseRgJson } from '../src/main/files/search'
import { testCommand } from '../src/main/files/tests'
import { terminalCommand } from '../src/main/plugins/api'
import { badEntryPath } from '../src/main/plugins/install'
import { shQuote } from '../src/shared/shell'

// Regeln für Windows, geprüft auf dem System, auf dem die Tests laufen: die Plattform ist überall ein Parameter.

let root: string
beforeEach(() => void (root = mkdtempSync(join(tmpdir(), 'winfiles-'))))
afterEach(() => rmSync(root, { recursive: true, force: true }))

const touch = (rel: string, text = ''): void => {
  mkdirSync(join(root, rel, '..'), { recursive: true })
  writeFileSync(join(root, rel), text)
}

describe('Schutz vor zu breiten Ordnern', () => {
  const home = 'C:\\Users\\mia'

  it('jede Laufwerkswurzel und das Home gelten als zu breit', () => {
    for (const p of ['C:\\', 'D:\\', 'd:/', 'C:\\Users', home, 'c:\\users\\MIA\\', '\\\\server\\share'])
      expect(isBroadRoot(p, home, 'win32'), p).toBe(true)
    for (const p of ['D:\\code', `${home}\\Documents\\app`, 'C:\\Users\\other'])
      expect(isBroadRoot(p, home, 'win32'), p).toBe(false)
  })

  it('unter Windows ist kein Ordner im Home geschützt, sonst bleibt es dabei', () => {
    expect(isProtectedDir(`${home}\\Documents`, home, 'win32')).toBe(false)
    expect(isProtectedDir('/Users/mia/Documents', '/Users/mia', 'darwin')).toBe(true)
    expect(isProtectedDir('/home/mia/Documents', '/home/mia', 'linux')).toBe(true)
  })

  it('vergleicht Pfade unter Windows ohne Großschreibung', () => {
    expect(isInside('C:\\Code\\App', 'c:\\code\\app\\src\\a.ts', 'win32')).toBe(true)
    expect(isInside('C:\\Code\\App', 'C:\\Code\\App2\\a.ts', 'win32')).toBe(false)
    expect(isInside('C:\\Code\\App', 'D:\\Code\\App\\a.ts', 'win32')).toBe(false)
    expect(isInside('/code/App', '/code/app/a.ts', 'linux')).toBe(false)
  })

  it('ein fehlender Ordner direkt unter der Wurzel verliert kein Zeichen', () => {
    // Früher wurde aus `/gibt-es-nicht-x` der Rest `ibt-es-nicht-x` – und der lag dann scheinbar woanders.
    expect(isBroadRoot('/gibt-es-nicht-stellwerk/app', '/gibt-es-nicht-stellwerk', 'linux')).toBe(false)
    expect(isBroadRoot('/gibt-es-nicht-stellwerk', '/gibt-es-nicht-stellwerk/app', 'linux')).toBe(true)
  })
})

describe('Namen unter Windows', () => {
  it('lehnt verbotene Zeichen, Gerätenamen und Punkt/Leerzeichen am Ende ab', () => {
    for (const n of [
      'a\\b',
      'a:b',
      'a*',
      'a?',
      '"a"',
      '<a>',
      'a|b',
      'CON',
      'nul',
      'NUL.txt',
      'com1',
      'LPT9.log',
      'neu.',
      'neu ',
    ])
      expect(winNameProblem(n), n).toBe(true)
    for (const n of ['neu', 'Neuer Ordner', '.config', 'console', 'com10', 'a.b.c', 'nulpe'])
      expect(winNameProblem(n), n).toBe(false)
  })

  it('erkennt, was cmd.exe auswerten würde', () => {
    for (const a of ['a&calc', 'a|b', 'a>b', '%PATH%', 'a^b', 'a"b', 'a!b']) expect(cmdSafe(a), a).toBe(false)
    for (const a of ['src/a.test.ts', 'addiert \\(x\\)', "it's", 'a;b', '$x'])
      expect(cmdSafe(a), a).toBe(true)
  })
})

describe('Ordnerwahl', () => {
  it('nimmt Laufwerke, UNC und `~` mit beiden Trennern', () => {
    const home = 'C:\\Users\\mia'
    expect(expandPath('C:\\code\\app', home, 'win32')).toBe('C:\\code\\app')
    expect(expandPath('c:/code/app/', home, 'win32')).toBe('c:\\code\\app')
    expect(expandPath('D:', home, 'win32')).toBe('D:\\')
    expect(expandPath('D:\\', home, 'win32')).toBe('D:\\')
    expect(expandPath('\\\\nas\\daten\\x', home, 'win32')).toBe('\\\\nas\\daten\\x')
    expect(expandPath('~', home, 'win32')).toBe(home)
    expect(expandPath('~\\dev', home, 'win32')).toBe(`${home}\\dev`)
    expect(expandPath('~/dev', home, 'win32')).toBe(`${home}\\dev`)
    // Ohne Laufwerk hinge das Ergebnis am Arbeitsordner des Prozesses.
    expect(expandPath('\\code', home, 'win32')).toBeNull()
    expect(expandPath('/code', home, 'win32')).toBeNull()
    expect(expandPath('code', home, 'win32')).toBeNull()
    // Unix bleibt, wie es war.
    expect(expandPath('C:\\code', '/h', 'linux')).toBeNull()
    expect(expandPath('~\\dev', '/h', 'linux')).toBeNull()
    expect(expandPath('/a/b', '/h', 'linux')).toBe('/a/b')
  })

  it('legt unter Windows keine Ordner mit verbotenen Namen an', async () => {
    // Der Elternordner ist absichtlich kein Windows-Pfad: geprüft wird nur der Name, angelegt wird nichts.
    for (const name of ['a\\b', 'NUL', 'neu.', 'a:b', 'a*b'])
      await expect(
        browseCreate('C:\\gibt-es-nicht-stellwerk', name, 'C:\\Users\\mia', 'win32'),
        name,
      ).rejects.toThrow('invalid name')
  })

  it('listet nur Laufwerke, die rechtzeitig antworten', async () => {
    const drives = await listDrives(30, (r) =>
      r === 'C:\\' || r === 'E:\\'
        ? Promise.resolve(true)
        : r === 'Z:\\'
          ? new Promise((done) => setTimeout(() => done(true), 300)) // getrenntes Netzlaufwerk
          : r === 'Y:\\'
            ? Promise.reject(new Error('EIO'))
            : Promise.resolve(false),
    )
    expect(drives).toEqual(['C:\\', 'E:\\'])
  })
})

describe('Ersetzen einer Datei, die ein anderes Programm kurz offen hat', () => {
  const busy = (code: string): NodeJS.ErrnoException => Object.assign(new Error(code), { code })

  it('wiederholt nur unter Windows und nur bei EPERM/EBUSY/EACCES', async () => {
    expect(isBusyError(busy('EPERM'), 'win32')).toBe(true)
    expect(isBusyError(busy('EBUSY'), 'win32')).toBe(true)
    expect(isBusyError(busy('ENOENT'), 'win32')).toBe(false)
    expect(isBusyError(busy('EPERM'), 'linux')).toBe(false)

    let calls = 0
    const flaky = async (): Promise<void> => {
      if (++calls < 3) throw busy('EBUSY')
    }
    await replaceFile('a', 'b', { platform: 'win32', pauses: [1, 1, 1], rename: flaky })
    expect(calls).toBe(3)

    calls = 0
    await expect(
      replaceFile('a', 'b', { platform: 'darwin', pauses: [1, 1], rename: flaky }),
    ).rejects.toThrow('EBUSY')
    expect(calls).toBe(1)

    calls = 0
    const never = async (): Promise<void> => {
      calls++
      throw busy('EPERM')
    }
    await expect(replaceFile('a', 'b', { platform: 'win32', pauses: [1, 1], rename: never })).rejects.toThrow(
      'EPERM',
    )
    expect(calls).toBe(3)

    calls = 0
    const gone = async (): Promise<void> => {
      calls++
      throw busy('ENOENT')
    }
    await expect(replaceFile('a', 'b', { platform: 'win32', pauses: [1, 1], rename: gone })).rejects.toThrow(
      'ENOENT',
    )
    expect(calls).toBe(1)
  })

  it('auch blockierend (Store)', () => {
    let calls = 0
    replaceFileSync('a', 'b', {
      platform: 'win32',
      pauses: [1, 1],
      rename: () => {
        if (++calls < 2) throw busy('EACCES')
      },
    })
    expect(calls).toBe(2)
    writeFileSync(join(root, 'x.tmp'), 'neu')
    writeFileSync(join(root, 'x'), 'alt')
    replaceFileSync(join(root, 'x.tmp'), join(root, 'x'))
    expect(() =>
      replaceFileSync(join(root, 'fehlt'), join(root, 'x'), { platform: 'win32', pauses: [1] }),
    ).toThrow()
  })
})

describe('Projektweite Prüfung und Suche liefern Pfade mit /', () => {
  it('tsc-Zeilen relativ, mit Laufwerk und in anderer Schreibweise', () => {
    const out = [
      'src/a.ts(1,2): error TS2322: x',
      'C:/Code/App/web/src/b.ts(3,4): error TS1005: y',
      'c:\\code\\app\\web\\src\\c.ts(5,6): warning TS6133: z',
      'D:/anderswo/d.ts(1,1): error TS1: draußen',
      '../../draussen.ts(1,1): error TS1: draußen',
    ].join('\r\n')
    const list = parseTsc(out, 'C:\\Code\\App\\web', 'C:\\Code\\App', 'win32')
    expect(list.map((p) => [p.path, p.line, p.col, p.severity])).toEqual([
      ['web/src/a.ts', 1, 2, 'error'],
      ['web/src/b.ts', 3, 4, 'error'],
      ['web/src/c.ts', 5, 6, 'warning'],
    ])
    expect(parseTsc('src/a.ts(1,2): error TS1: x', '/p/web', '/p', 'linux')[0].path).toBe('web/src/a.ts')
  })

  it('rg unter Windows: `.\\src\\a.ts` → `src/a.ts`', () => {
    const row = (path: string): string =>
      JSON.stringify({
        type: 'match',
        data: {
          path: { text: path },
          lines: { text: 'foo\n' },
          line_number: 1,
          submatches: [{ start: 0, end: 3 }],
        },
      })
    expect(parseRgJson(row('.\\src\\a.ts'), 'win32')[0].file).toBe('src/a.ts')
    expect(parseRgJson(row('./src/a.ts'), 'win32')[0].file).toBe('src/a.ts')
    expect(parseRgJson(row('./src/a.ts'), 'linux')[0].file).toBe('src/a.ts')
    // Unter Unix ist `\` ein gewöhnliches Zeichen im Namen.
    expect(parseRgJson(row('./a\\b.ts'), 'linux')[0].file).toBe('a\\b.ts')
  })
})

describe('Formatierer finden', () => {
  it('nimmt unter Windows `.cmd`, nie das Shell-Skript ohne Endung', () => {
    const bin = join('p', 'node_modules', '.bin', 'prettier')
    const both = (f: string): boolean => f === bin || f === `${bin}.cmd`
    expect(localBin('p', 'prettier', { platform: 'win32', exists: both })).toBe(`${bin}.cmd`)
    expect(localBin('p', 'prettier', { platform: 'win32', exists: (f) => f === bin })).toBeNull()
    expect(localBin('p', 'prettier', { platform: 'linux', exists: both })).toBe(bin)
  })

  it('Spotless: Wrapper des Systems, sonst das Programm aus PATH', () => {
    const has =
      (...files: string[]) =>
      (f: string): boolean =>
        files.includes(f)
    const w = { platform: 'win32' }
    expect(buildProgram('p', true, '', { ...w, exists: has(join('p', 'mvnw'), join('p', 'mvnw.cmd')) })).toBe(
      join('p', 'mvnw.cmd'),
    )
    expect(buildProgram('p', false, '', { ...w, exists: has(join('p', 'gradlew.bat')) })).toBe(
      join('p', 'gradlew.bat'),
    )
    // Nur das Unix-Skript im Projekt: Maven aus PATH.
    expect(
      buildProgram('p', true, 'C:\\tools\\maven\\bin', {
        ...w,
        exists: has(join('p', 'mvnw'), 'C:\\tools\\maven\\bin\\mvn.cmd'),
      }),
    ).toBe('C:\\tools\\maven\\bin\\mvn.cmd')
    expect(buildProgram('p', false, '', { ...w, exists: () => false })).toBe('gradle')
    expect(buildProgram('p', true, '', { platform: 'linux', exists: has(join('p', 'mvnw')) })).toBe(
      join('p', 'mvnw'),
    )
  })
})

describe('Scripts-Panel für PowerShell', () => {
  it('Wrapper: nur `.cmd`/`.bat`, im selben Ordner mit `.\\`, als Aufruf mit `&`', () => {
    touch('mvnw')
    touch('mvnw.cmd')
    touch('pom.xml')
    touch('apps/backend/pom.xml', '<artifactId>spring-boot-starter-web</artifactId>')
    touch('gradle/build.gradle')
    touch('gradle/gradlew')
    expect(wrapperProgram(root, root, 'mvnw', 'win32')).toBe('.\\mvnw.cmd')
    expect(wrapperProgram(root, join(root, 'apps/backend'), 'mvnw', 'win32')).toBe('..\\..\\mvnw.cmd')
    expect(wrapperProgram(root, root, 'mvnw', 'linux')).toBe('./mvnw')
    expect(wrapperProgram(root, join(root, 'apps/backend'), 'mvnw', 'linux')).toBe('../../mvnw')

    const win = readBuilders(root, 'win32')
    const task = (id: string, name: string): string | undefined =>
      win.find((b) => b.id === id)?.tasks.find((t) => t.name === name)?.command
    expect(task('maven:.', 'clean')).toBe("& '.\\mvnw.cmd' clean")
    expect(task('maven:apps/backend', 'spring-boot:run')).toBe("& '..\\..\\mvnw.cmd' spring-boot:run")
    // Nur `gradlew` (Unix-Skript) im Ordner: unter Windows das Programm aus PATH.
    expect(task('gradle:gradle', 'build')).toBe('gradle build')
    expect(win.find((b) => b.id === 'gradle:gradle')?.label).toBe('Gradle')
    expect(readBuilders(root, 'linux').find((b) => b.id === 'gradle:gradle')?.tasks[0].command).toBe(
      './gradlew build',
    )
    // Ordner immer mit `/` (landen in Startprofilen, die der Sync an andere Geräte gibt).
    expect(win.map((b) => b.dir)).toEqual(['', 'apps/backend', 'gradle'])
  })

  it('übrige Werkzeuge: Namen aus dem Projekt bleiben ein Argument', () => {
    touch('package.json', JSON.stringify({ scripts: { 'dev:web': 'vite', "x'; calc; '": 'x' } }))
    touch('go.mod', 'module x')
    touch('Makefile', 'all:\n\techo\n')
    const win = readBuilders(root, 'win32', 0)
    const cmds = win.flatMap((b) => b.tasks.map((t) => t.command))
    expect(cmds).toContain('npm run dev:web')
    expect(cmds).toContain("npm run 'x''; calc; '''")
    expect(cmds).toContain("go build './...'")
    expect(cmds).toContain("go run '.'")
    expect(cmds).toContain('make all')
    expect(readBuilders(root, 'linux', 0).flatMap((b) => b.tasks.map((t) => t.command))).toContain(
      'go build ./...',
    )
  })
})

describe('Tests aus dem Editor unter PowerShell', () => {
  it('Maven: Wrapper als absoluter Aufruf mit `&`, -D-Argumente gequotet', () => {
    touch('mvnw')
    touch('mvnw.cmd')
    touch('pom.xml')
    const file = join(root, 'src/test/java/FooTest.java')
    const c = testCommand(root, file, { className: 'io.x.Outer$FooTest', method: 'addsUp' }, 'win32')!
    expect(c.command).toBe(
      `& '${join(root, 'mvnw.cmd')}' test '-Dtest=Outer$FooTest#addsUp' '-Dsurefire.failIfNoSpecifiedTests=false'`,
    )
    expect(c.name).toBe('Test addsUp')
    for (const className of ["x'; calc; '", 'a`b', 'a;b', 'a|b', 'a&b', 'a(b', 'a{b', '@a', 'a b'])
      expect(testCommand(root, file, { className }, 'win32'), className).toBeNull()
    expect(testCommand(root, file, { className: 'FooTest', method: 'a;calc' }, 'win32')).toBeNull()
  })

  it('Maven ohne `mvnw.cmd`, Gradle mit `gradlew.bat`', () => {
    touch('mvnw')
    touch('pom.xml')
    const java = join(root, 'src/test/java/FooTest.java')
    expect(testCommand(root, java, { className: 'FooTest' }, 'win32')!.command).toBe(
      "mvn test -Dtest=FooTest '-Dsurefire.failIfNoSpecifiedTests=false'",
    )
    touch('g/gradlew.bat')
    touch('g/settings.gradle')
    touch('g/app/build.gradle')
    const kt = join(root, 'g/app/src/test/kotlin/BarTest.kt')
    const c = testCommand(root, kt, { className: 'io.x.BarTest', method: 'runs' }, 'win32')!
    expect(c.cwd).toBe(join(root, 'g'))
    expect(c.command).toBe("& '.\\gradlew.bat' -p app test --tests io.x.BarTest.runs")
  })

  it('Vitest: Pfad mit `/`, Testname als ein Argument; was cmd auswerten würde, fällt weg', () => {
    touch('web/package.json', '{"devDependencies":{"vitest":"4"}}')
    touch('pnpm-lock.yaml')
    const file = join(root, 'web/src/a.test.ts')
    const cmd = (test: string, f = file): string | undefined =>
      testCommand(root, f, { test }, 'win32')?.command
    expect(cmd('addiert (x)')).toBe("pnpm exec vitest run src/a.test.ts -t 'addiert \\(x\\)'")
    expect(cmd("it's; calc")).toBe("pnpm exec vitest run src/a.test.ts -t 'it''s; calc'")
    expect(cmd('$(calc) `x` @a')).toBe("pnpm exec vitest run src/a.test.ts -t '\\$\\(calc\\) `x` @a'")
    // `pnpm` ist eine `.cmd`: `a&calc` wäre dort ein zweiter Befehl – dann läuft die ganze Datei.
    expect(cmd('a&calc')).toBe('pnpm exec vitest run src/a.test.ts')
    expect(cmd('100%')).toBe('pnpm exec vitest run src/a.test.ts')
    expect(cmd('x', join(root, 'web/src/a&calc.test.ts'))).toBeUndefined()
    // Unix bleibt: dort darf der Name alles enthalten. Den Pfad schreibt das System, auf dem der Test läuft – unter
    // Windows mit `\\` und deshalb in Anführungszeichen.
    expect(testCommand(root, file, { test: 'a&calc' }, 'linux')!.command).toBe(
      `pnpm exec vitest run ${shQuote(join('src', 'a.test.ts'))} -t 'a&calc'`,
    )
  })

  it('pytest aus `.venv\\Scripts\\pytest.exe`', () => {
    touch('pyproject.toml')
    touch('.venv/Scripts/pytest.exe')
    touch('.venv/bin/pytest')
    const file = join(root, 'tests/test_a.py')
    const exe = join(root, '.venv', 'Scripts', 'pytest.exe')
    expect(testCommand(root, file, { className: 'TestA', method: 'test_x' }, 'win32')!.command).toBe(
      `& '${exe}' tests/test_a.py::TestA::test_x`,
    )
    expect(testCommand(root, file, { test: 'test_x' }, 'linux')!.command).toBe(
      `${shQuote(join(root, '.venv', 'bin', 'pytest'))} ${shQuote(`${join('tests', 'test_a.py')}::test_x`)}`,
    )
    rmSync(join(root, '.venv'), { recursive: true })
    expect(testCommand(root, file, { test: 'test_x' }, 'win32')!.command).toBe(
      'python -m pytest tests/test_a.py::test_x',
    )
  })
})

describe('Terminal-Befehl eines Plugins', () => {
  const exe = (): string => 'C:\\tools\\gh.exe'
  const cmd = (): string => 'C:\\tools\\npm.cmd'

  it('POSIX-Quoting bricht unter PowerShell aus – der Befehl für Windows nicht', () => {
    const evil = "a'; calc; '"
    // So sähe die Zeile mit dem Quoting für Unix aus: PowerShell kennt `\'` nicht, `calc` stünde frei in der Zeile.
    expect(terminalCommand(['gh', evil], 'linux')).toBe("gh 'a'\\''; calc; '\\'''")
    const line = terminalCommand(['gh', evil], 'win32', exe)
    expect(line).toBe("gh 'a''; calc; '''")
    // Ohne die Texte in Anführungszeichen bleibt nichts übrig, das PowerShell als Befehl läse.
    expect(line.replace(/'(?:[^']|'')*'/g, '')).toBe('gh ')
  })

  it('schützt auch `$( )`, Backtick, `;`, `|`, `@` und typografische Anführungszeichen', () => {
    for (const a of [
      '$(calc)',
      '`calc`',
      'a;calc',
      'a|calc',
      '@args',
      '\u2019; calc; \u2019',
      '-x.y',
      'a,b',
    ]) {
      const line = terminalCommand(['gh', a], 'win32', exe)
      expect(line.replace(/'(?:[^'\u2018\u2019\u201a\u201b]|['\u2018\u2019\u201a\u201b]{2})*'/g, ''), a).toBe(
        'gh ',
      )
    }
    expect(terminalCommand(['my tool', 'x'], 'win32', exe)).toBe("& 'my tool' x")
    expect(terminalCommand(['gh', 'a\r\nb'], 'win32', exe)).toBe("gh 'a  b'")
  })

  it('lehnt bei `.cmd`-Programmen ab, was cmd.exe auswerten würde', () => {
    expect(terminalCommand(['npm', 'run', 'dev'], 'win32', cmd)).toBe('npm run dev')
    for (const a of ['a&calc', 'a|b', '%PATH%', 'a^b', 'a"b'])
      expect(() => terminalCommand(['npm', 'run', a], 'win32', cmd), a).toThrow()
    // Unbekanntes Programm: vorsichtig wie bei `.cmd`.
    expect(() => terminalCommand(['fehlt', 'a&calc'], 'win32', () => null)).toThrow()
    // Eine `.exe` bekommt das Argument unverändert.
    expect(terminalCommand(['gh', 'a&calc'], 'win32', exe)).toBe("gh 'a&calc'")
    expect(() => terminalCommand(['gh', ''], 'win32', exe)).toThrow()
    expect(() => terminalCommand([], 'win32', exe)).toThrow()
    expect(terminalCommand(['gh', 'a&calc'], 'linux')).toBe("gh 'a&calc'")
  })
})

describe('Plugin-Archive', () => {
  it('weist Pfade nach außen auf jedem System ab', () => {
    for (const p of [
      '/etc/x',
      '../x',
      'a/../../x',
      '..\\x',
      'a\\..\\x',
      'C:\\x',
      'c:/x',
      'C:x',
      '\\\\server\\x',
    ])
      for (const platform of ['win32', 'linux', 'darwin']) expect(badEntryPath(p, platform), p).toBe(true)
  })

  it('unter Windows auch Gerätenamen, Datenströme und Punkt/Leerzeichen am Ende', () => {
    for (const p of [
      'package/NUL',
      'package/con.js',
      'package/a.js:evil',
      'package/.. /x',
      'package/dir./x',
      'package/x ',
    ])
      expect(badEntryPath(p, 'win32'), p).toBe(true)
    for (const p of ['package/', './package/stellwerk.plugin.json', 'package/ui/app.js', 'package/.hidden'])
      expect(badEntryPath(p, 'win32'), p).toBe(false)
    // Auf anderen Systemen sind das gewöhnliche Namen.
    expect(badEntryPath('package/con.js', 'linux')).toBe(false)
  })
})
