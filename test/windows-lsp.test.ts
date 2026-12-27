import { describe, expect, it } from 'vitest'
import { unzipCommand } from '../src/main/lsp/download'
import { javaBin, jdtlsConfig, winJavaCandidates } from '../src/main/lsp/jdtls'
import { kotlinArchive, kotlinStarter } from '../src/main/lsp/kotlin'
import { findVenv, pgServerBinary } from '../src/main/lsp/servers'
import { installHint, ownProgram, SPECS } from '../src/main/lsp/system'

describe('Sprachserver unter Windows', () => {
  it('nennt die Pakete des Postgres Language Servers wie die Registry', () => {
    expect(pgServerBinary('win32', 'x64')).toBe(
      '@postgres-language-server/cli-x86_64-windows-msvc/postgres-language-server.exe',
    )
    expect(pgServerBinary('win32', 'arm64')).toBe(
      '@postgres-language-server/cli-aarch64-windows-msvc/postgres-language-server.exe',
    )
    expect(pgServerBinary('linux', 'x64')).toBe(
      '@postgres-language-server/cli-x86_64-linux-gnu/postgres-language-server',
    )
    expect(pgServerBinary('linux', 'arm64')).toBe(
      '@postgres-language-server/cli-aarch64-linux-gnu/postgres-language-server',
    )
    expect(pgServerBinary('darwin', 'arm64')).toBe(
      '@postgres-language-server/cli-aarch64-apple-darwin/postgres-language-server',
    )
  })

  it('findet die virtuelle Umgebung von Python in Scripts', () => {
    const has = (hit: string) => (file: string) => file.replace(/\\/g, '/').endsWith(hit)
    expect(findVenv('/p', 'win32', has('/p/venv/Scripts/python.exe'))?.replace(/\\/g, '/')).toBe(
      '/p/venv/Scripts',
    )
    expect(findVenv('/p', 'win32', has('/p/.venv/bin/python'))).toBeNull()
    expect(findVenv('/p', 'linux', has('/p/.venv/bin/python'))?.replace(/\\/g, '/')).toBe('/p/.venv/bin')
  })

  it('entpackt Zips mit dem tar.exe des Systems', () => {
    expect(unzipCommand('C:\\t\\a.zip', 'C:\\t\\out', 'win32', { SystemRoot: 'C:\\Windows' })).toEqual([
      'C:\\Windows\\System32\\tar.exe',
      ['-xf', 'C:\\t\\a.zip', '-C', 'C:\\t\\out'],
    ])
    expect(unzipCommand('a.zip', 'out', 'win32', {})[0]).toBe('C:\\Windows\\System32\\tar.exe')
    expect(unzipCommand('/t/a.zip', '/t/out', 'darwin')[0]).toBe('/usr/bin/ditto')
    expect(unzipCommand('/t/a.zip', '/t/out', 'linux')).toEqual([
      'unzip',
      ['-q', '-o', '/t/a.zip', '-d', '/t/out'],
    ])
  })

  it('wählt java.exe und die Konfiguration von jdtls je System', () => {
    expect(javaBin('C:\\jdk', 'win32')).toBe('C:\\jdk\\bin\\java.exe')
    expect(javaBin('/jdk', 'linux').replace(/\\/g, '/')).toBe('/jdk/bin/java')
    expect(jdtlsConfig('win32', false)).toBe('config_win')
    expect(jdtlsConfig('win32', true)).toBe('config_win')
    expect(jdtlsConfig('darwin', true)).toBe('config_mac_arm')
    expect(jdtlsConfig('darwin', false)).toBe('config_mac')
    expect(jdtlsConfig('linux', false)).toBe('config_linux')
    expect(jdtlsConfig('linux', true)).toBe('config_linux_arm')
  })

  it('sucht JDKs an den üblichen Orten', () => {
    const dirs: Record<string, string[]> = {
      'C:\\Program Files\\Eclipse Adoptium': ['jdk-21.0.4.7-hotspot'],
      'C:\\Program Files\\Microsoft': ['jdk-21.0.3.9-hotspot', 'Edge'],
      'C:\\Users\\u\\.jdks': ['temurin-25'],
      'C:\\Users\\u\\scoop\\apps': ['temurin21-jdk', 'git'],
    }
    const list = (dir: string): string[] => (dirs[dir] ?? []).map((n) => `${dir}\\${n}`)
    const env = {
      JAVA_HOME: 'D:\\jdk',
      PATH: 'C:\\x;C:\\jdk25\\bin',
      ProgramFiles: 'C:\\Program Files',
      ProgramW6432: 'C:\\Program Files',
      USERPROFILE: 'C:\\Users\\u',
    }
    const find = (name: string, path: string): string | null =>
      name === 'java' && path.includes('C:\\jdk25\\bin') ? 'C:\\jdk25\\bin\\java.exe' : null
    expect(winJavaCandidates(env, 'C:\\Users\\u', list, find)).toEqual([
      'D:\\jdk',
      'C:\\jdk25',
      'C:\\Program Files\\Eclipse Adoptium\\jdk-21.0.4.7-hotspot',
      'C:\\Program Files\\Microsoft\\jdk-21.0.3.9-hotspot',
      'C:\\Users\\u\\.jdks\\temurin-25',
      'C:\\Users\\u\\scoop\\apps\\temurin21-jdk\\current',
    ])
    expect(
      winJavaCandidates(
        {},
        'C:\\Users\\u',
        () => [],
        () => null,
      ),
    ).toEqual([])
  })

  it('kennt Archiv und Starter von Kotlin', () => {
    expect(kotlinArchive('271.6135.0', 'win32', 'x64')).toBe('kotlin-server-271.6135.0.win.zip')
    expect(kotlinArchive('271.6135.0', 'win32', 'arm64')).toBe('kotlin-server-271.6135.0-aarch64.win.zip')
    expect(kotlinStarter('C:\\k\\271.6135.0', '271.6135.0', 'win32')).toBe(
      'C:\\k\\271.6135.0\\bin\\intellij-server.exe',
    )
    expect(kotlinStarter('/k/1.2', '1.2', 'linux').replace(/\\/g, '/')).toBe(
      '/k/1.2/kotlin-server-1.2/bin/intellij-server',
    )
  })

  it('findet eigenständige Server mit Endung, in PATH und an festen Orten', () => {
    const where = (files: string[]) => ({
      platform: 'win32',
      exists: (f: string) => files.includes(f),
      env: {
        USERPROFILE: 'C:\\Users\\u',
        LOCALAPPDATA: 'C:\\Users\\u\\AppData\\Local',
        ProgramFiles: 'C:\\PF',
      },
      home: 'C:\\Users\\u',
    })
    expect(ownProgram('go', 'C:\\a;C:\\b', where(['C:\\b\\gopls.exe']))).toBe('C:\\b\\gopls.exe')
    // Ein Shell-Skript ohne Endung zählt nicht, der Starter daneben schon.
    expect(ownProgram('ruby', 'C:\\r', where(['C:\\r\\ruby-lsp', 'C:\\r\\ruby-lsp.bat']))).toBe(
      'C:\\r\\ruby-lsp.bat',
    )
    expect(ownProgram('rust', '', where(['C:\\Users\\u\\.cargo\\bin\\rust-analyzer.exe']))).toBe(
      'C:\\Users\\u\\.cargo\\bin\\rust-analyzer.exe',
    )
    expect(ownProgram('cpp', '', where(['C:\\PF\\LLVM\\bin\\clangd.exe']))).toBe(
      'C:\\PF\\LLVM\\bin\\clangd.exe',
    )
    expect(ownProgram('zig', '', where(['C:\\Users\\u\\scoop\\shims\\zls.exe']))).toBe(
      'C:\\Users\\u\\scoop\\shims\\zls.exe',
    )
    expect(
      ownProgram('scala', '', where(['C:\\Users\\u\\AppData\\Local\\Coursier\\data\\bin\\metals.bat'])),
    ).toBe('C:\\Users\\u\\AppData\\Local\\Coursier\\data\\bin\\metals.bat')
    expect(ownProgram('go', 'C:\\a', where([]))).toBeNull()
    // Sonst wie bisher: PATH, dann der Ort im Home.
    const posix = (files: string[]) => ({
      platform: 'linux',
      exists: (f: string) => files.includes(f),
      home: '/h',
    })
    expect(ownProgram('go', '/a:/b', posix(['/b/gopls']))).toBe('/b/gopls')
    expect(ownProgram('go', '/a', posix(['/h/go/bin/gopls']))).toBe('/h/go/bin/gopls')
    expect(ownProgram('zig', '/a', posix(['/h/scoop/shims/zls']))).toBeNull()
  })

  it('lädt rust-analyzer und marksman auch für Windows und nennt dort winget oder scoop', () => {
    for (const lang of ['rust', 'markdown', 'php'] as const)
      for (const key of ['win32-x64', 'win32-arm64'])
        expect(SPECS[lang].download?.files[key]?.sha256).toMatch(/^[0-9a-f]{64}$/)
    expect(SPECS.rust.download?.files['win32-x64']?.zip).toBe('rust-analyzer.exe')
    expect(installHint('cpp', 'win32')).toBe('winget install LLVM.LLVM')
    expect(installHint('lua', 'win32')).toBe('scoop install lua-language-server')
    expect(installHint('elixir', 'win32')).toBe('elixir-ls')
    expect(installHint('go', 'win32')).toBe('go install golang.org/x/tools/gopls@latest')
    expect(installHint('cpp', 'darwin')).toBe('xcode-select --install · brew install llvm')
  })
})
