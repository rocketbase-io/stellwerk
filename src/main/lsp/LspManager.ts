// Language Server je Gruppe (bisher nur Java/jdtls). Main reicht JSON-RPC nur durch; das Protokoll
// (initialize, didOpen …) spricht der Renderer (`editor/lsp/`).
import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { LspLang, LspStartResult, LspStatus } from '@shared/types'
import { loginPath } from '../git/run'
import { userShell } from '../pty/env'
import { encodeMessage, MessageReader } from './rpc'
import { findJava, findLombok, installJdtls, installedJdtls, jdtlsArgs } from './jdtls'

interface Server {
  groupId: string
  root: string
  lang: LspLang
  client: string
  proc: ChildProcess
}

interface Deps {
  dataDir: string
  message(groupId: string, lang: LspLang, msg: unknown): void
  status(s: LspStatus): void
}

/** Dateien, deren Änderung auf der Platte jdtls wissen muss (Claude ändert sie, ohne dass sie offen sind). */
const WATCHED = /\.(java|kt|gradle|kts)$|(^|\/)(pom\.xml|gradle\.properties|\.classpath|\.project)$/

export class LspManager {
  private servers = new Map<string, Server>()
  private installing: Promise<string> | null = null

  constructor(private readonly deps: Deps) {}

  private key = (groupId: string, lang: LspLang): string => `${groupId}:${lang}`

  /**
   * Startet den Server einer Gruppe. `client` = Kennung der Renderer-Seite: läuft schon ein Server für einen
   * anderen Client (Fenster neu geladen), wird er neu gestartet – ein zweites `initialize` wäre ungültig.
   */
  async start(groupId: string, root: string, lang: LspLang, client: string): Promise<LspStartResult> {
    const k = this.key(groupId, lang)
    const cur = this.servers.get(k)
    if (cur && cur.client === client && cur.root === root)
      return { ok: true, rootUri: pathToFileURL(root).href }
    // Neustart: kein „stopped“ melden, sonst räumt der Renderer die eben begonnene Sitzung ab.
    if (cur) this.kill(cur, true)

    const status = (state: LspStatus['state'], extra: Partial<LspStatus> = {}): void =>
      this.deps.status({ groupId, lang, state, ...extra })

    const java = await findJava(userShell())
    if (!java) {
      status('error', { code: 'no-java' })
      return { ok: false, code: 'no-java' }
    }
    const base = join(this.deps.dataDir, 'jdtls')
    let install = installedJdtls(base)
    if (!install) {
      status('installing', { progress: 0 })
      try {
        this.installing ??= installJdtls(base, (p) => status('installing', { progress: p })).finally(() => {
          this.installing = null
        })
        install = await this.installing
      } catch (e) {
        const message = e instanceof Error ? e.message : String(e)
        status('error', { code: 'download', message })
        return { ok: false, code: 'download', message }
      }
    }
    // Arbeitsbereich je Projektordner (jdtls legt dort Index, Build-Ausgaben und – mit
    // `generatesMetadataFilesAtProjectRoot: false` – auch .project/.classpath/.settings ab, nicht im Projekt).
    // v2: frühere Arbeitsbereiche hatten diese Dateien noch im Projekt und werden nicht weiterverwendet.
    const data = join(
      this.deps.dataDir,
      'jdtls-data',
      `v2-${createHash('sha1').update(root).digest('hex').slice(0, 16)}`,
    )
    await mkdir(data, { recursive: true })

    status('starting', { message: `Java ${java.version}` })
    const env: NodeJS.ProcessEnv = { ...process.env, PATH: await loginPath(), JAVA_HOME: java.home }
    for (const key of Object.keys(env)) if (/^(ELECTRON_|VITE_)/.test(key)) delete env[key]
    const arm = process.platform === 'darwin' && existsSync(join(install, 'config_mac_arm')) && isArm()
    let args: string[]
    try {
      args = jdtlsArgs({ install, data, lombok: findLombok(), arm })
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e)
      status('error', { code: 'download', message })
      return { ok: false, code: 'download', message }
    }
    const proc = spawn(join(java.home, 'bin/java'), args, { cwd: root, env, stdio: ['pipe', 'pipe', 'pipe'] })
    const server: Server = { groupId, root, lang, client, proc }
    this.servers.set(k, server)
    const reader = new MessageReader((msg) => {
      if (this.servers.get(k) === server) this.deps.message(groupId, lang, msg)
    })
    proc.stdout!.on('data', (b: Buffer) => reader.push(b))
    proc.stderr!.on('data', () => {
      // jdtls meldet über window/logMessage; stderr ist nur Rauschen der JVM.
    })
    proc.on('error', (e) => status('error', { code: 'crash', message: e.message }))
    proc.on('exit', (code) => {
      if (this.servers.get(k) !== server) return
      this.servers.delete(k)
      status(code === 0 ? 'stopped' : 'error', code === 0 ? {} : { code: 'crash', message: `exit ${code}` })
    })
    return { ok: true, rootUri: pathToFileURL(root).href }
  }

  send(groupId: string, lang: LspLang, msg: unknown): void {
    const s = this.servers.get(this.key(groupId, lang))
    if (s?.proc.stdin?.writable) s.proc.stdin.write(encodeMessage(msg))
  }

  /** Dateien auf der Platte geändert (Watcher der Gruppe): an laufende Server melden. */
  filesChanged(groupId: string, paths: string[]): void {
    for (const s of this.servers.values()) {
      if (s.groupId !== groupId) continue
      const changes = paths
        .filter((p) => WATCHED.test(p))
        .map((p) => {
          const abs = join(s.root, p)
          // 2 = geändert (auch neu angelegt: Eclipse liest die Datei dann neu ein), 3 = gelöscht
          return { uri: pathToFileURL(abs).href, type: existsSync(abs) ? 2 : 3 }
        })
      if (changes.length)
        s.proc.stdin?.write(
          encodeMessage({ jsonrpc: '2.0', method: 'workspace/didChangeWatchedFiles', params: { changes } }),
        )
    }
  }

  stop(groupId: string): void {
    for (const s of [...this.servers.values()]) if (s.groupId === groupId) this.kill(s)
  }

  stopAll(): void {
    for (const s of [...this.servers.values()]) this.kill(s)
  }

  private kill(s: Server, silent = false): void {
    this.servers.delete(this.key(s.groupId, s.lang))
    try {
      s.proc.stdin?.write(encodeMessage({ jsonrpc: '2.0', id: 'shutdown', method: 'shutdown' }))
      s.proc.stdin?.write(encodeMessage({ jsonrpc: '2.0', method: 'exit' }))
    } catch {
      // Prozess schon weg
    }
    const p = s.proc
    setTimeout(() => {
      if (p.exitCode === null) p.kill()
    }, 2000)
    if (!silent) this.deps.status({ groupId: s.groupId, lang: s.lang, state: 'stopped' })
  }
}

let arm: boolean | null = null
/** Apple Silicon – auch wenn dieser Prozess unter Rosetta läuft (Dev). */
function isArm(): boolean {
  if (arm !== null) return arm
  try {
    arm =
      process.arch === 'arm64' ||
      execFileSync('/usr/sbin/sysctl', ['-n', 'hw.optional.arm64'], { encoding: 'utf8' }).trim() === '1'
  } catch {
    arm = process.arch === 'arm64'
  }
  return arm
}
