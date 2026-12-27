// Language Server je Gruppe und Sprache (Java über jdtls, die übrigen aus `servers.ts`). Main reicht JSON-RPC nur
// durch; das Protokoll (initialize, didOpen …) spricht der Renderer (`editor/lsp/`).
import { execFileSync, type ChildProcess } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { BuiltinLsp, LspLang, LspStartResult, LspStatus } from '@shared/types'
import { isPluginLspKey } from '@shared/plugins'
import { loginPath } from '../git/run'
import { userShell } from '../pty/env'
import { withPath, findProgram, killTree, spawnProgram } from '../proc/program'
import { encodeMessage, MessageReader } from './rpc'
import { findJava, findLombok, installJdtls, installedJdtls, javaBin, jdtlsArgs, jdtlsConfig } from './jdtls'
import { installed, launch, npmInstall, type NpmLang } from './servers'
import { installKotlin, installedKotlin } from './kotlin'
import { installJavaDebug, installedJavaDebug } from './javaDebug'
import { installXml, installedXml, xmlArgs } from './xml'
import {
  canDownload,
  findSystem,
  installHint,
  installSystem,
  isSystemLang,
  runnerMissing,
  type SystemLang,
} from './system'
import {
  installSpring,
  installedSpring,
  isSpringProject,
  springArgs,
  springBundles,
  springJar,
} from './spring'

interface Server {
  groupId: string
  root: string
  lang: LspLang
  client: string
  proc: ChildProcess
}

interface Deps {
  dataDir: string
  /** Startbefehl eines Plugin-Sprachservers (null: Plugin aus oder ohne Zustimmung). */
  pluginServer?(key: string): { command: string; args: string[]; extensions: string[] } | null
  message(groupId: string, lang: LspLang, msg: unknown): void
  status(s: LspStatus): void
}

/** Dateien, deren Änderung auf der Platte ein Server wissen muss (Claude ändert sie, ohne dass sie offen sind). */
const WATCHED: Record<BuiltinLsp, RegExp> = {
  java: /\.(java|kt|gradle|kts)$|(^|\/)(pom\.xml|gradle\.properties)$/,
  kotlin: /\.(kt|kts|gradle|java)$|(^|\/)(pom\.xml|gradle\.properties|libs\.versions\.toml)$/,
  eslint: /\.(m|c)?[jt]sx?$|(^|\/)(eslint\.config\.[a-z]+|\.eslintrc[^/]*|package\.json)$/,
  tailwind: /\.(css|scss|less|html|astro|[jt]sx?)$|(^|\/)(tailwind\.config\.[a-z]+|package\.json)$/,
  astro: /\.(astro|[jt]sx?)$|(^|\/)(astro\.config\.[a-z]+|tsconfig[^/]*\.json|package\.json)$/,
  typescript: /\.(m|c)?[jt]sx?$|(^|\/)(package\.json|[jt]sconfig[^/]*\.json)$/,
  python: /\.pyi?$|(^|\/)(pyproject\.toml|pyrightconfig\.json|requirements[^/]*\.txt)$/,
  yaml: /\.ya?ml$/,
  shell: /\.(sh|bash|zsh)$/,
  docker: /Dockerfile[^/]*$/,
  json: /\.jsonc?$/,
  sql: /\.sql$/,
  xml: /\.(xml|xsd|dtd)$/,
  rust: /\.rs$|(^|\/)Cargo\.(toml|lock)$/,
  go: /\.go$|(^|\/)go\.(mod|sum|work)$/,
  cpp: /\.(c|cc|cpp|cxx|h|hh|hpp|hxx|m|mm)$|(^|\/)(compile_commands\.json|CMakeLists\.txt|\.clangd)$/,
  swift: /\.swift$|(^|\/)Package\.swift$/,
  markdown: /\.(md|markdown)$/,
  php: /\.php$|(^|\/)composer\.(json|lock)$/,
  ruby: /\.(rb|rake|gemspec)$|(^|\/)Gemfile(\.lock)?$/,
  csharp: /\.(cs|csproj|sln)$/,
  dart: /\.dart$|(^|\/)pubspec\.yaml$/,
  zig: /\.(zig|zon)$/,
  lua: /\.lua$|(^|\/)\.luarc\.json$/,
  elixir: /\.(ex|exs)$|(^|\/)mix\.lock$/,
  haskell: /\.(hs|lhs|cabal)$|(^|\/)stack\.yaml$/,
  scala: /\.(scala|sbt|sc)$/,
  terraform: /\.(tf|tfvars)$/,
  ocaml: /\.(ml|mli)$|(^|\/)dune(-project)?$/,
  clojure: /\.(clj|cljs|cljc|edn)$/,
  ruff: /\.pyi?$|(^|\/)(pyproject\.toml|ruff\.toml)$/,
  svelte: /\.(svelte|[jt]s)$|(^|\/)(svelte\.config\.[a-z]+|package\.json|tsconfig[^/]*\.json)$/,
  vue: /\.(vue|[jt]sx?)$|(^|\/)(package\.json|tsconfig[^/]*\.json)$/,
  spring: /\.(java|properties|ya?ml)$|(^|\/)(pom\.xml|build\.gradle(\.kts)?)$/,
}

export class LspManager {
  private servers = new Map<string, Server>()
  private installing: Promise<string> | null = null
  /** npm-Installationen nacheinander (gleicher Ordner). */
  private npmQueue: Promise<unknown> = Promise.resolve()

  constructor(private readonly deps: Deps) {}

  private key = (groupId: string, lang: LspLang): string => `${groupId}:${lang}`

  /**
   * Startet den Server einer Gruppe. `client` = Kennung der Renderer-Seite: läuft schon ein Server für einen
   * anderen Client (Fenster neu geladen), wird er neu gestartet – ein zweites `initialize` wäre ungültig.
   */
  /** Laufende Starts je Server: ein zweiter Aufruf wartet, sonst liefen zwei Prozesse und einer verwaiste. */
  private starting = new Map<string, Promise<LspStartResult>>()

  start(groupId: string, root: string, lang: LspLang, client: string): Promise<LspStartResult> {
    const k = this.key(groupId, lang)
    const job = (this.starting.get(k) ?? Promise.resolve(null))
      .catch(() => null)
      .then(() => this.doStart(groupId, root, lang, client))
    this.starting.set(k, job)
    void job.finally(() => {
      if (this.starting.get(k) === job) this.starting.delete(k)
    })
    return job
  }

  private async doStart(
    groupId: string,
    root: string,
    lang: LspLang,
    client: string,
  ): Promise<LspStartResult> {
    const k = this.key(groupId, lang)
    const cur = this.servers.get(k)
    if (cur && cur.client === client && cur.root === root)
      return { ok: true, rootUri: pathToFileURL(root).href, pid: process.pid }
    // Neustart: kein „stopped“ melden, sonst räumt der Renderer die eben begonnene Sitzung ab.
    if (cur) this.kill(cur, true)

    const status = (state: LspStatus['state'], extra: Partial<LspStatus> = {}): void =>
      this.deps.status({ groupId, lang, state, ...extra })
    if (isPluginLspKey(lang)) return this.startPlugin(groupId, root, lang, client, status)
    if (lang === 'kotlin') return this.startKotlin(groupId, root, client, status)
    if (lang === 'spring') return this.startSpring(groupId, root, client, status)
    if (lang === 'xml') return this.startXml(groupId, root, client, status)
    if (isSystemLang(lang)) return this.startSystem(groupId, root, lang, client, status)
    if (lang !== 'java') return this.startNpm(groupId, root, lang, client, status)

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
    // Spring-Boot-Projekt: jdtls lädt die Erweiterungen der Spring Tools (Typen und Classpath für deren Server) –
    // die müssen schon beim Start da sein, also vorher installieren.
    let bundles: string[] = []
    // Debugger (java-debug, ~3 MB) für jedes Java-Projekt – auch er muss beim Start von jdtls schon da sein.
    const debugBase = join(this.deps.dataDir, 'java-debug')
    const debugJar =
      installedJavaDebug(debugBase) ??
      (await (this.installingDebug ??= installJavaDebug(debugBase, () => {}).finally(() => {
        this.installingDebug = null
      })).catch(() => null))
    if (debugJar) bundles.push(debugJar)
    if (isSpringProject(root)) {
      const spring = await this.ensureSpring(status).catch(() => null)
      if (spring) bundles = [...bundles, ...springBundles(spring)]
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
    const env: NodeJS.ProcessEnv = { ...withPath(await loginPath()), JAVA_HOME: java.home }
    for (const key of Object.keys(env)) if (/^(ELECTRON_|VITE_)/.test(key)) delete env[key]
    // ARM-Konfiguration nur, wenn das installierte jdtls sie mitbringt (ältere Stände hatten sie nicht).
    const arm =
      existsSync(join(install, jdtlsConfig(process.platform, true))) &&
      (process.platform === 'darwin' ? isArm() : process.arch === 'arm64')
    let args: string[]
    try {
      args = jdtlsArgs({ install, data, lombok: findLombok(), arm })
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e)
      status('error', { code: 'download', message })
      return { ok: false, code: 'download', message }
    }
    this.run(groupId, root, lang, client, javaBin(java.home), args, env, status)
    return {
      ok: true,
      rootUri: pathToFileURL(root).href,
      pid: process.pid,
      paths: bundles.length ? { bundles: bundles.join('\n') } : undefined,
    }
  }

  private installingSpring: Promise<string> | null = null
  private installingDebug: Promise<string> | null = null

  /** Spring Tools installiert? Sonst laden (~85 MB, nur für Spring-Boot-Projekte). */
  private async ensureSpring(
    status: (state: LspStatus['state'], extra?: Partial<LspStatus>) => void,
  ): Promise<string> {
    const base = join(this.deps.dataDir, 'spring')
    const dir = installedSpring(base)
    if (dir) return dir
    status('installing', { progress: 0 })
    this.installingSpring ??= installSpring(base, (p) => status('installing', { progress: p })).finally(
      () => {
        this.installingSpring = null
      },
    )
    return this.installingSpring
  }

  /** Sprachserver aus einem Plugin: Programm aus dem PATH der Login-Shell, Rechte prüft der PluginService. */
  private async startPlugin(
    groupId: string,
    root: string,
    lang: LspLang,
    client: string,
    status: (state: LspStatus['state'], extra?: Partial<LspStatus>) => void,
  ): Promise<LspStartResult> {
    const spec = this.deps.pluginServer?.(lang)
    if (!spec) {
      status('error', { code: 'missing' })
      return { ok: false, code: 'missing' }
    }
    const path = await loginPath()
    // Nur ein Name aus PATH (das Manifest lässt nichts anderes zu); unter Windows auch `.cmd`/`.bat`.
    const bin = /[\\/]/.test(spec.command) ? null : findProgram(spec.command, { path })
    if (!bin) {
      status('error', { code: 'missing', message: spec.command })
      return { ok: false, code: 'missing', message: spec.command }
    }
    const env: NodeJS.ProcessEnv = { ...withPath(path) }
    for (const key of Object.keys(env)) if (/^(ELECTRON_|VITE_)/.test(key)) delete env[key]
    status('starting')
    this.run(groupId, root, lang, client, bin, spec.args, env, status)
    return { ok: true, rootUri: pathToFileURL(root).href, pid: process.pid }
  }

  private installingSystem = new Map<SystemLang, Promise<string>>()

  /** Eigenständige Programme (rust-analyzer, gopls, clangd, sourcekit-lsp, marksman): vorhandenes, sonst laden. */
  private async startSystem(
    groupId: string,
    root: string,
    lang: SystemLang,
    client: string,
    status: (state: LspStatus['state'], extra?: Partial<LspStatus>) => void,
  ): Promise<LspStartResult> {
    const base = join(this.deps.dataDir, 'bin')
    const path = await loginPath()
    let found = await findSystem(base, lang, path)
    if (!found && canDownload(lang) && !runnerMissing(lang, path)) {
      status('installing', { progress: 0 })
      try {
        let job = this.installingSystem.get(lang)
        if (!job) {
          job = installSystem(base, lang, (p) => status('installing', { progress: p })).finally(() =>
            this.installingSystem.delete(lang),
          )
          this.installingSystem.set(lang, job)
        }
        await job
        found = await findSystem(base, lang, path)
      } catch (e) {
        const message = e instanceof Error ? e.message : String(e)
        status('error', { code: 'download', message })
        return { ok: false, code: 'download', message }
      }
    }
    if (!found) {
      const message = installHint(lang)
      status('error', { code: 'missing', message })
      return { ok: false, code: 'missing', message }
    }
    const env: NodeJS.ProcessEnv = { ...withPath(path) }
    for (const key of Object.keys(env)) if (/^(ELECTRON_|VITE_)/.test(key)) delete env[key]
    status('starting')
    this.run(groupId, root, lang, client, found.command, found.args, env, status)
    return { ok: true, rootUri: pathToFileURL(root).href, pid: process.pid }
  }

  private installingXml: Promise<string> | null = null

  /** XML (LemMinX mit Maven-Erweiterung): beim ersten Mal ~20 MB laden, dann mit dem JDK starten. */
  private async startXml(
    groupId: string,
    root: string,
    client: string,
    status: (state: LspStatus['state'], extra?: Partial<LspStatus>) => void,
  ): Promise<LspStartResult> {
    const java = await findJava(userShell())
    if (!java) {
      status('error', { code: 'no-java' })
      return { ok: false, code: 'no-java' }
    }
    const base = join(this.deps.dataDir, 'xml')
    let dir = installedXml(base)
    if (!dir) {
      status('installing', { progress: 0 })
      try {
        this.installingXml ??= installXml(base, (p) =>
          status('installing', { progress: Math.round(p) }),
        ).finally(() => {
          this.installingXml = null
        })
        dir = await this.installingXml
      } catch (e) {
        const message = e instanceof Error ? e.message : String(e)
        status('error', { code: 'download', message })
        return { ok: false, code: 'download', message }
      }
    }
    const env: NodeJS.ProcessEnv = { ...withPath(await loginPath()), JAVA_HOME: java.home }
    for (const key of Object.keys(env)) if (/^(ELECTRON_|VITE_)/.test(key)) delete env[key]
    status('starting')
    this.run(groupId, root, 'xml', client, javaBin(java.home), xmlArgs(dir), env, status)
    return { ok: true, rootUri: pathToFileURL(root).href, pid: process.pid }
  }

  /** Spring Boot Language Server (eigener Java-Prozess; spricht über den Renderer mit jdtls). */
  private async startSpring(
    groupId: string,
    root: string,
    client: string,
    status: (state: LspStatus['state'], extra?: Partial<LspStatus>) => void,
  ): Promise<LspStartResult> {
    const java = await findJava(userShell())
    if (!java) {
      status('error', { code: 'no-java' })
      return { ok: false, code: 'no-java' }
    }
    let dir: string
    try {
      dir = await this.ensureSpring(status)
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e)
      status('error', { code: 'download', message })
      return { ok: false, code: 'download', message }
    }
    const jar = springJar(dir)
    if (!jar) {
      status('error', { code: 'download', message: 'spring-boot-language-server.jar fehlt' })
      return { ok: false, code: 'download' }
    }
    const env: NodeJS.ProcessEnv = { ...withPath(await loginPath()), JAVA_HOME: java.home }
    for (const key of Object.keys(env)) if (/^(ELECTRON_|VITE_)/.test(key)) delete env[key]
    status('starting')
    this.run(groupId, root, 'spring', client, javaBin(java.home), springArgs(jar), env, status)
    return { ok: true, rootUri: pathToFileURL(root).href, pid: process.pid }
  }

  private installingKotlin: Promise<string> | null = null

  /** Kotlin (JetBrains kotlin-lsp, eigenes JDK im Archiv): beim ersten Mal laden, dann starten. */
  private async startKotlin(
    groupId: string,
    root: string,
    client: string,
    status: (state: LspStatus['state'], extra?: Partial<LspStatus>) => void,
  ): Promise<LspStartResult> {
    const base = join(this.deps.dataDir, 'kotlin')
    let bin = installedKotlin(base)
    if (!bin) {
      status('installing', { progress: 0 })
      try {
        this.installingKotlin ??= installKotlin(base, (p) => status('installing', { progress: p })).finally(
          () => {
            this.installingKotlin = null
          },
        )
        bin = await this.installingKotlin
      } catch (e) {
        const message = e instanceof Error ? e.message : String(e)
        status('error', { code: 'download', message })
        return { ok: false, code: 'download', message }
      }
    }
    // Eigener Systemordner je Projekt: „ein Server besitzt ihn“ (Index, Konfiguration, Sperre).
    const system = join(
      this.deps.dataDir,
      'kotlin-data',
      createHash('sha1').update(root).digest('hex').slice(0, 16),
    )
    await mkdir(system, { recursive: true })
    const env: NodeJS.ProcessEnv = { ...withPath(await loginPath()) }
    for (const key of Object.keys(env)) if (/^(ELECTRON_|VITE_)/.test(key)) delete env[key]
    status('starting')
    this.run(groupId, root, 'kotlin', client, bin, ['--stdio', `--system-path=${system}`], env, status)
    return { ok: true, rootUri: pathToFileURL(root).href, pid: process.pid }
  }

  /** Server aus npm (TypeScript, Python, YAML …): beim ersten Mal installieren, dann starten. */
  private async startNpm(
    groupId: string,
    root: string,
    lang: NpmLang,
    client: string,
    status: (state: LspStatus['state'], extra?: Partial<LspStatus>) => void,
  ): Promise<LspStartResult> {
    const npmDir = join(this.deps.dataDir, 'npm')
    const path = await loginPath()
    if (!installed(npmDir, lang)) {
      status('installing')
      const job = this.npmQueue.then(() =>
        installed(npmDir, lang) ? undefined : npmInstall(npmDir, lang, path),
      )
      this.npmQueue = job.catch(() => {})
      try {
        await job
      } catch (e) {
        const code = (e as { code?: string }).code === 'no-node' ? 'no-node' : 'install'
        const message = e instanceof Error ? e.message : String(e)
        status('error', { code, message })
        return { ok: false, code, message }
      }
    }
    const env: NodeJS.ProcessEnv = { ...withPath(path) }
    for (const key of Object.keys(env)) if (/^(ELECTRON_|VITE_)/.test(key)) delete env[key]
    // Ein Neustart kann zwischen Installation und Start passiert sein.
    if (this.servers.get(this.key(groupId, lang))?.client === client)
      return { ok: true, rootUri: pathToFileURL(root).href, pid: process.pid }
    status('starting')
    const l = await launch(lang, { npmDir, dataDir: this.deps.dataDir, root, env })
    this.run(groupId, root, lang, client, l.command, l.args, l.env, status)
    return { ok: true, rootUri: pathToFileURL(root).href, note: l.note, paths: l.paths, pid: process.pid }
  }

  private run(
    groupId: string,
    root: string,
    lang: LspLang,
    client: string,
    command: string,
    args: string[],
    env: NodeJS.ProcessEnv,
    status: (state: LspStatus['state'], extra?: Partial<LspStatus>) => void,
  ): void {
    const k = this.key(groupId, lang)
    // Ohne Konsolenfenster; `.cmd`/`.bat` (Starter aus Paketmanagern) laufen unter Windows über cmd.exe.
    const proc = spawnProgram(command, args, { cwd: root, env, stdio: ['pipe', 'pipe', 'pipe'] })
    const server: Server = { groupId, root, lang, client, proc }
    this.servers.set(k, server)
    const reader = new MessageReader((msg) => {
      if (this.servers.get(k) === server) this.deps.message(groupId, lang, msg)
    })
    proc.stdout!.on('data', (b: Buffer) => reader.push(b))
    let stderr = ''
    proc.stderr!.on('data', (b: Buffer) => {
      // Server melden über window/logMessage; stderr nur für die Fehlermeldung beim Absturz merken.
      stderr = (stderr + b.toString()).slice(-2000)
    })
    proc.on('error', (e) => status('error', { code: 'crash', message: e.message }))
    proc.on('exit', (code) => {
      if (this.servers.get(k) !== server) return
      this.servers.delete(k)
      const last = stderr.trim().split('\n').at(-1)
      status(
        code === 0 ? 'stopped' : 'error',
        code === 0 ? {} : { code: 'crash', message: `exit ${code}${last ? ` – ${last}` : ''}` },
      )
    })
  }

  /** Schon installiert? (Kotlin fragt vorher, ~365 MB.) */
  isInstalled(lang: LspLang): boolean {
    if (isPluginLspKey(lang)) return true
    if (lang === 'java') return !!installedJdtls(join(this.deps.dataDir, 'jdtls'))
    if (lang === 'kotlin') return !!installedKotlin(join(this.deps.dataDir, 'kotlin'))
    if (lang === 'xml') return !!installedXml(join(this.deps.dataDir, 'xml'))
    if (isSystemLang(lang)) return true
    if (lang === 'spring') return !!installedSpring(join(this.deps.dataDir, 'spring'))
    return installed(join(this.deps.dataDir, 'npm'), lang)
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
        .filter((p) => this.watches(s.lang, p))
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

  private watches(lang: LspLang, path: string): boolean {
    // Die Muster kennen nur `/`.
    const p = process.platform === 'win32' ? path.replace(/\\/g, '/') : path
    if (!isPluginLspKey(lang)) return WATCHED[lang].test(p)
    const ext = this.deps.pluginServer?.(lang)?.extensions ?? []
    return ext.some((e) => p.endsWith(e))
  }

  /** Server einer Gruppe beenden – nur `lang`, ohne alle der Gruppe. */
  stop(groupId: string, lang?: LspLang): void {
    for (const s of [...this.servers.values()])
      if (s.groupId === groupId && (!lang || s.lang === lang)) this.kill(s)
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
      if (p.exitCode !== null) return
      // Windows: samt Kindern – hinter cmd.exe liefe der Server sonst weiter, ebenso der tsserver unter seinem Starter.
      if (process.platform === 'win32') killTree(p)
      else p.kill()
    }, 2000)
    if (!silent) this.deps.status({ groupId: s.groupId, lang: s.lang, state: 'stopped' })
  }
}

let arm: boolean | null = null
/** Apple Silicon – auch wenn dieser Prozess unter Rosetta läuft (Dev). */
function isArm(): boolean {
  if (arm !== null) return arm
  if (process.platform !== 'darwin') return (arm = process.arch === 'arm64')
  try {
    arm =
      process.arch === 'arm64' ||
      execFileSync('/usr/sbin/sysctl', ['-n', 'hw.optional.arm64'], { encoding: 'utf8' }).trim() === '1'
  } catch {
    arm = process.arch === 'arm64'
  }
  return arm
}
