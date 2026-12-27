import { describe, expect, it } from 'vitest'
import { latestMilestone, parseJavaRelease, pickJava } from '../src/main/lsp/jdtls'
import { encodeMessage, MessageReader } from '../src/main/lsp/rpc'

describe('jdtls', () => {
  it('liest die Java-Version aus release', () => {
    expect(parseJavaRelease('IMPLEMENTOR="x"\nJAVA_VERSION="25.0.1"\n')).toBe(25)
    expect(parseJavaRelease('JAVA_VERSION="1.8.0_402"')).toBe(8)
    expect(parseJavaRelease('nix')).toBeNull()
  })

  it('nimmt das neueste JDK ab 21', () => {
    expect(pickJava([{ home: 'a', version: 17 }])).toBeNull()
    expect(
      pickJava([
        { home: 'a', version: 21 },
        { home: 'b', version: 25 },
        { home: 'c', version: 25 },
      ])?.home,
    ).toBe('b')
  })

  it('findet den höchsten Meilenstein', () => {
    const html =
      '<a href="milestones/1.9.0/">1.9.0</a><a href="milestones/1.64.0/">x</a><a href="milestones/1.63.0">'
    expect(latestMilestone(html)).toBe('1.64.0')
    expect(latestMilestone('')).toBeNull()
  })
})

describe('JSON-RPC', () => {
  it('setzt Nachrichten aus Bruchstücken zusammen (auch mit Umlauten)', () => {
    const got: unknown[] = []
    const r = new MessageReader((m) => got.push(m))
    const a = encodeMessage({ id: 1, result: 'Grüße' })
    const b = encodeMessage({ method: 'x' })
    const all = Buffer.concat([a, b])
    r.push(all.subarray(0, 10))
    r.push(all.subarray(10, a.length + 3))
    expect(got).toEqual([{ id: 1, result: 'Grüße' }])
    r.push(all.subarray(a.length + 3))
    expect(got).toEqual([{ id: 1, result: 'Grüße' }, { method: 'x' }])
  })
})

describe('Git-Änderungen als Baum', () => {
  it('gruppiert nach Ordnern, fasst Ketten zusammen und zählt Dateien', async () => {
    const { changeRows } = await import('../src/renderer/src/git/util')
    const paths = ['apps/backend/sql/a.sql', 'apps/backend/sql/b.sql', 'apps/backend/docs/x.md', '.sdkmanrc']
    const rows = changeRows(paths, 'tree', new Set())
    expect(
      rows.map((r) => `${r.depth}:${r.kind === 'dir' ? `${r.name}(${r.files.length})` : r.path}`),
    ).toEqual([
      '0:apps/backend(3)',
      '1:docs(1)',
      '2:apps/backend/docs/x.md',
      '1:sql(2)',
      '2:apps/backend/sql/a.sql',
      '2:apps/backend/sql/b.sql',
      '0:.sdkmanrc',
    ])
    expect(changeRows(paths, 'tree', new Set(['apps/backend'])).map((r) => r.path)).toEqual([
      'apps/backend',
      '.sdkmanrc',
    ])
    expect(changeRows(paths, 'flat', new Set()).map((r) => r.path)[0]).toBe('.sdkmanrc')
  })
})

describe('Datenbank für SQL erkennen', () => {
  it('liest Spring-YAML samt Platzhaltern und nimmt das local-Profil zuerst', async () => {
    const { mkdtempSync, mkdirSync, writeFileSync, rmSync } = await import('node:fs')
    const { tmpdir } = await import('node:os')
    const { join } = await import('node:path')
    const { findDatasource, parseSpringDatasource, parsePgUrl, parseDotEnv } =
      await import('../src/main/lsp/datasource')
    expect(parsePgUrl('jdbc:postgresql://localhost:5444/nova?ssl=false')).toEqual({
      host: 'localhost',
      port: 5444,
      database: 'nova',
    })
    expect(parseDotEnv('DATABASE_URL="postgres://u:p%40ss@db:5433/app"\n')).toMatchObject({
      username: 'u',
      password: 'p@ss',
      host: 'db',
      port: 5433,
      database: 'app',
    })
    const yaml = [
      'spring:',
      '  datasource:',
      '    url: ${DB_URL:jdbc:postgresql://localhost:5444/nova}',
      '    username: postgres',
      "    password: '${DB_PASS:geheim}'",
      '  jpa:',
      '    password: falsch',
    ].join('\n')
    expect(parseSpringDatasource(yaml)).toMatchObject({
      database: 'nova',
      username: 'postgres',
      password: 'geheim',
    })
    expect(
      parseSpringDatasource('spring.datasource.url=jdbc:postgresql://h/db\nspring.datasource.username=x'),
    ).toMatchObject({
      host: 'h',
      port: 5432,
      database: 'db',
      username: 'x',
    })

    const root = mkdtempSync(join(tmpdir(), 'stellwerk-ds-'))
    const res = join(root, 'apps/backend/src/main/resources')
    mkdirSync(res, { recursive: true })
    writeFileSync(join(res, 'application.yaml'), yaml)
    writeFileSync(
      join(res, 'application-local.yaml'),
      'spring:\n  datasource:\n    url: jdbc:postgresql://localhost:6000/lokal\n',
    )
    const db = findDatasource(root, {})
    // local-Profil gewinnt; Benutzer und Passwort kommen aus der Grundkonfiguration.
    expect(db).toMatchObject({ port: 6000, database: 'lokal', username: 'postgres', password: 'geheim' })
    expect(db?.source).toBe('apps/backend/src/main/resources/application-local.yaml')
    rmSync(root, { recursive: true, force: true })
  })
})

describe('Formatierer des Projekts erkennen', () => {
  it('nimmt Spotless für Java, Biome und Prettier für Web-Dateien, sonst keinen', async () => {
    const { mkdtempSync, mkdirSync, writeFileSync, rmSync, realpathSync } = await import('node:fs')
    const { tmpdir } = await import('node:os')
    const { join } = await import('node:path')
    const { detectFormatter } = await import('../src/main/files/format')
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'stellwerk-fmt-')))
    const java = join(root, 'apps/backend/src/main/java/A.java')
    mkdirSync(join(root, 'apps/backend/src/main/java'), { recursive: true })
    writeFileSync(java, 'class A {}')
    expect(await detectFormatter(root, java)).toBeNull()
    writeFileSync(
      join(root, 'apps/backend/pom.xml'),
      '<plugin><artifactId>spotless-maven-plugin</artifactId></plugin>',
    )
    expect((await detectFormatter(root, java))?.name).toBe('Spotless')

    const ts = join(root, 'web/src/a.ts')
    mkdirSync(join(root, 'web/src'), { recursive: true })
    writeFileSync(ts, 'export {}')
    expect(await detectFormatter(root, ts)).toBeNull()
    mkdirSync(join(root, 'web/node_modules/.bin'), { recursive: true })
    // Wie npm & Co. es anlegen: ein Shell-Skript ohne Endung und daneben der Starter für Windows. Dort zählt nur
    // die `.cmd` (das Skript ohne Endung lässt sich nicht starten), sonst nur die Datei ohne Endung.
    writeFileSync(join(root, 'web/node_modules/.bin/prettier'), '')
    writeFileSync(join(root, 'web/node_modules/.bin/prettier.cmd'), '')
    expect((await detectFormatter(root, ts))?.name).toBe('Prettier')
    writeFileSync(join(root, 'web/biome.json'), '{}')
    writeFileSync(join(root, 'web/node_modules/.bin/biome'), '')
    writeFileSync(join(root, 'web/node_modules/.bin/biome.cmd'), '')
    expect((await detectFormatter(root, ts))?.name).toBe('Biome')
    rmSync(root, { recursive: true, force: true })
  })
})

describe('Kotlin Language Server', () => {
  it('liest die Version aus dem Release-Tag und wählt das Archiv je Plattform', async () => {
    const { versionFromTag, kotlinArchive } = await import('../src/main/lsp/kotlin')
    expect(versionFromTag('kotlin-lsp/v271.3588.0')).toBe('271.3588.0')
    expect(versionFromTag('nix')).toBeNull()
    expect(kotlinArchive('271.3588.0', 'darwin', 'arm64')).toBe('kotlin-server-271.3588.0-aarch64.sit')
    expect(kotlinArchive('271.3588.0', 'darwin', 'x64')).toBe('kotlin-server-271.3588.0.sit')
    expect(kotlinArchive('271.3588.0', 'linux', 'x64')).toBe('kotlin-server-271.3588.0.tar.gz')
    expect(kotlinArchive('271.3588.0', 'win32', 'x64')).toBe('kotlin-server-271.3588.0.win.zip')
    expect(kotlinArchive('271.3588.0', 'freebsd', 'x64')).toBeNull()
  })
})

describe('Eigenständige Server', () => {
  it('Hinweise mit Homebrew oder Xcode nur unter macOS, Downloads auch für Linux', async () => {
    const { installHint, SPECS } = await import('../src/main/lsp/system')
    expect(installHint('lua', 'darwin')).toBe('brew install lua-language-server')
    expect(installHint('lua', 'linux')).toBe('lua-language-server')
    expect(installHint('cpp', 'linux')).toBe('clangd')
    expect(installHint('go', 'linux')).toBe('go install golang.org/x/tools/gopls@latest')
    for (const lang of ['rust', 'markdown'] as const)
      for (const key of ['darwin-arm64', 'darwin-x64', 'linux-x64', 'linux-arm64'])
        expect(SPECS[lang].download?.files[key]?.sha256).toMatch(/^[0-9a-f]{64}$/)
  })
})

describe('ESLint im Monorepo', () => {
  it('nimmt den Ordner der nächsten ESLint-Konfiguration als Arbeitsordner', async () => {
    const { eslintWorkingDirectory } = await import('../src/renderer/src/editor/lsp/eslint')
    const files = ['eslint.config.js', 'apps/web/eslint.config.js', 'packages/a/.eslintrc.json']
    expect(eslintWorkingDirectory('/r', files, '/r/apps/web/src/x.ts')).toBe('/r/apps/web')
    expect(eslintWorkingDirectory('/r', files, '/r/packages/a/src/y.ts')).toBe('/r/packages/a')
    expect(eslintWorkingDirectory('/r', files, '/r/apps/server/z.ts')).toBe('/r')
    expect(eslintWorkingDirectory('/r', [], '/r/z.ts')).toBe('/r')
  })
})

describe('Spring Boot Tools', () => {
  it('erkennt Spring-Boot-Projekte auch im Monorepo, aber nicht in node_modules oder versteckten Ordnern', async () => {
    const { mkdtempSync, mkdirSync, writeFileSync, rmSync } = await import('node:fs')
    const { tmpdir } = await import('node:os')
    const { join } = await import('node:path')
    const { isSpringProject, springArgs } = await import('../src/main/lsp/spring')
    const root = mkdtempSync(join(tmpdir(), 'spring-'))
    try {
      writeFileSync(
        join(root, 'pom.xml'),
        '<project><modules><module>apps/backend</module></modules></project>',
      )
      expect(isSpringProject(root)).toBe(false)
      mkdirSync(join(root, '.claude/worktrees/x'), { recursive: true })
      writeFileSync(join(root, '.claude/worktrees/x/pom.xml'), 'spring-boot-starter')
      mkdirSync(join(root, 'node_modules/y'), { recursive: true })
      writeFileSync(join(root, 'node_modules/y/pom.xml'), 'spring-boot-starter')
      expect(isSpringProject(root)).toBe(false)
      mkdirSync(join(root, 'apps/backend'), { recursive: true })
      writeFileSync(join(root, 'apps/backend/pom.xml'), '<artifactId>spring-boot-starter-parent</artifactId>')
      expect(isSpringProject(root)).toBe(true)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
    expect(springArgs('/x/ls.jar').slice(-2)).toEqual(['-jar', '/x/ls.jar'])
    expect(springArgs('/x/ls.jar')).toContain('-Dspring.main.web-application-type=NONE')
  })
})

describe('XML (LemMinX)', () => {
  it('startet LemMinX mit den Maven-Jars auf dem Classpath', async () => {
    const { xmlArgs } = await import('../src/main/lsp/xml')
    const args = xmlArgs('/d', 'linux')
    expect(args.at(-1)).toBe('org.eclipse.lemminx.XMLServerLauncher')
    expect(args[args.indexOf('-cp') + 1]).toBe('/d/lemminx.jar:/d/maven/*')
    // Windows: Java trennt den Classpath dort mit `;`.
    const win = xmlArgs('C:\\d', 'win32')
    expect(win[win.indexOf('-cp') + 1]).toBe('C:\\d\\lemminx.jar;C:\\d\\maven\\*')
    expect(xmlArgs('/d')).toEqual(xmlArgs('/d', process.platform))
  })
})
