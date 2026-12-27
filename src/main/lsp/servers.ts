// Startbefehle der Language Server außer Java (das kommt aus `jdtls.ts`). Alle sind Open Source und werden beim
// ersten Bedarf mit dem npm des Nutzers nach `userData/lsp/npm` installiert (feste Versionen). JavaScript-Server
// laufen mit dem Node in Electron (`ELECTRON_RUN_AS_NODE`) – unabhängig davon, welches Node nvm gerade wählt.
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import { delimiter, join } from 'node:path'
import type { BuiltinLsp } from '@shared/types'
import { withPath, exeName, findProgram, runProgram, venvBin } from '../proc/program'
import { findDatasource, projectHasPgConfig } from './datasource'
import type { SystemLang } from './system'

export type NpmLang = Exclude<BuiltinLsp, 'java' | 'kotlin' | 'spring' | 'xml' | SystemLang>

/** npm-Pakete je Server (fest, damit ein Update bewusst passiert). */
export const NPM_PACKAGES: Record<NpmLang, Record<string, string>> = {
  // Wie VS Code: tsserver aus dem Projekt (dessen TypeScript-Version), sonst dieses TypeScript 5.9. Der native
  // Server von TypeScript 7 (`tsc --lsp`) kennt u. a. `baseUrl` nicht mehr – für bestehende Projekte zu früh.
  typescript: { 'typescript-language-server': '6.1.0', typescript: '5.9.3' },
  // ESLint des Projekts über den Server aus VS Code (dasselbe Paket wie JSON).
  eslint: { 'vscode-langservers-extracted': '4.10.0' },
  tailwind: { '@tailwindcss/language-server': '0.16.0' },
  astro: { '@astrojs/language-server': '2.17.4', typescript: '5.9.3' },
  python: { pyright: '1.1.414' },
  yaml: { 'yaml-language-server': '2.0.0' },
  shell: { 'bash-language-server': '5.8.1' },
  docker: { 'dockerfile-language-server-nodejs': '0.15.0' },
  json: { 'vscode-langservers-extracted': '4.10.0' },
  sql: { '@postgres-language-server/cli': '0.28.2' },
  svelte: { 'svelte-language-server': '0.19.1', typescript: '5.9.3' },
  // Vue 3: der Vue-Server braucht für TypeScript den tsserver mit dem Vue-Plugin (über typescript-language-server,
  // der Renderer reicht `tsserver/request` weiter). Das Plugin liegt deshalb neben dem TypeScript-Server.
  vue: { '@vue/language-server': '3.4.2', '@vue/typescript-plugin': '3.4.2', typescript: '5.9.3' },
}

export interface Launch {
  command: string
  args: string[]
  env: NodeJS.ProcessEnv
  /** Hinweis für die Statuszeile, z. B. die verbundene Datenbank. */
  note?: string
  /** Pfade, die der Renderer in die Startoptionen des Servers schreibt (z. B. Rückfall-TypeScript). */
  paths?: Record<string, string>
}

// Namen der Pakete mit dem Programm, wie sie `@postgres-language-server/cli` als optionalDependencies nennt
// (nur macOS trägt das volle Rust-Ziel im Namen).
const NATIVE_ARCH: Record<string, string> = {
  'darwin-arm64': 'aarch64-apple-darwin',
  'darwin-x64': 'x86_64-apple-darwin',
  'linux-arm64': 'aarch64-linux-gnu',
  'linux-x64': 'x86_64-linux-gnu',
  'win32-x64': 'x86_64-windows-msvc',
  'win32-arm64': 'aarch64-windows-msvc',
}

/** Programm des Postgres Language Servers, relativ zu `node_modules`. */
export function pgServerBinary(platform: string = process.platform, arch: string = process.arch): string {
  const target = NATIVE_ARCH[`${platform}-${arch}`] ?? 'aarch64-apple-darwin'
  return `@postgres-language-server/cli-${target}/${exeName('postgres-language-server', platform)}`
}

/** Virtuelle Umgebung des Projekts: Ordner mit `python` (`bin`, unter Windows `Scripts`), sonst null. */
export function findVenv(
  root: string,
  platform: string = process.platform,
  exists: (file: string) => boolean = existsSync,
): string | null {
  return (
    ['.venv', 'venv', 'env']
      .map((d) => venvBin(join(root, d), platform))
      .find((d) => exists(join(d, exeName('python', platform)))) ?? null
  )
}

/** Paketordner mit allen Abhängigkeiten installiert? (Version wie verlangt.) */
export function installed(npmDir: string, lang: NpmLang): boolean {
  return Object.entries(NPM_PACKAGES[lang]).every(([name, version]) => {
    try {
      const pkg = JSON.parse(readFileSync(join(npmDir, 'node_modules', name, 'package.json'), 'utf8'))
      return pkg.version === version
    } catch {
      return false
    }
  })
}

/** `npm install` in `npmDir`. Fehlt npm, kommt `no-node`. */
export async function npmInstall(npmDir: string, lang: NpmLang, path: string): Promise<void> {
  await mkdir(npmDir, { recursive: true })
  if (!existsSync(join(npmDir, 'package.json')))
    await writeFile(
      join(npmDir, 'package.json'),
      '{ "private": true, "name": "stellwerk-language-servers" }\n',
    )
  const specs = Object.entries(NPM_PACKAGES[lang]).map(([n, v]) => `${n}@${v}`)
  const env: NodeJS.ProcessEnv = { ...withPath(path) }
  for (const k of Object.keys(env)) if (/^(ELECTRON_|VITE_|npm_)/.test(k)) delete env[k]
  // Unter Windows ist npm eine `.cmd`: erst suchen, dann über `runProgram` (startet sie sicher über cmd.exe).
  const npm = findProgram('npm', { path })
  if (!npm) throw Object.assign(new Error('npm: nicht gefunden'), { code: 'no-node' })
  const r = await runProgram(
    npm,
    ['install', '--no-audit', '--no-fund', '--loglevel=error', '--save-exact', ...specs],
    { cwd: npmDir, env, timeoutMs: 10 * 60_000, maxBytes: 8 << 20 },
  )
  if (r.code === 0) return
  const e = new Error(
    r.stderr.trim().split('\n').slice(-3).join(' ') ||
      `npm install: ${r.code === null ? 'abgebrochen' : `exit ${r.code}`}`,
  ) as Error & { code?: string }
  if (/\bENOENT\b/.test(r.stderr) && r.code === null) e.code = 'no-node'
  throw e
}

/** Node aus Electron: dieselbe Binärdatei, als Node gestartet. */
function electronNode(script: string, args: string[], env: NodeJS.ProcessEnv): Launch {
  return { command: process.execPath, args: [script, ...args], env: { ...env, ELECTRON_RUN_AS_NODE: '1' } }
}

/** Startbefehl je Server. `dataDir` = `userData/lsp` (für erzeugte Konfiguration). */
export async function launch(
  lang: NpmLang,
  ctx: { npmDir: string; dataDir: string; root: string; env: NodeJS.ProcessEnv },
): Promise<Launch> {
  const mod = (p: string): string => join(ctx.npmDir, 'node_modules', p)
  switch (lang) {
    case 'typescript':
      return {
        ...electronNode(mod('typescript-language-server/lib/cli.mjs'), ['--stdio'], ctx.env),
        // Vue-Plugin für den tsserver, sobald der Vue-Server installiert ist (`location` = Ordner mit node_modules).
        paths: {
          tsFallback: mod('typescript/lib'),
          ...(existsSync(mod('@vue/typescript-plugin/package.json')) ? { vuePlugin: ctx.npmDir } : {}),
        },
      }
    case 'eslint':
      return electronNode(
        mod('vscode-langservers-extracted/bin/vscode-eslint-language-server'),
        ['--stdio'],
        ctx.env,
      )
    case 'tailwind':
      return electronNode(
        mod('@tailwindcss/language-server/bin/tailwindcss-language-server'),
        ['--stdio'],
        ctx.env,
      )
    case 'astro': {
      // TypeScript des Projekts (wie bei VS Code), sonst das mitinstallierte.
      const own = join(ctx.root, 'node_modules', 'typescript', 'lib')
      return {
        ...electronNode(mod('@astrojs/language-server/bin/nodeServer.js'), ['--stdio'], ctx.env),
        paths: { tsdk: existsSync(own) ? own : mod('typescript/lib') },
      }
    }
    case 'python': {
      // Virtuelle Umgebung des Projekts vorne in den PATH: Pyright fragt `python` nach den Suchpfaden.
      const venv = findVenv(ctx.root)
      const env = venv
        ? { ...ctx.env, PATH: `${venv}${delimiter}${ctx.env.PATH ?? ''}`, VIRTUAL_ENV: join(venv, '..') }
        : ctx.env
      return electronNode(mod('pyright/langserver.index.js'), ['--stdio'], env)
    }
    case 'yaml':
      return electronNode(mod('yaml-language-server/bin/yaml-language-server'), ['--stdio'], ctx.env)
    case 'shell':
      return electronNode(mod('bash-language-server/out/cli.js'), ['start'], ctx.env)
    case 'docker':
      return electronNode(
        mod('dockerfile-language-server-nodejs/bin/docker-langserver'),
        ['--stdio'],
        ctx.env,
      )
    case 'json':
      return electronNode(
        mod('vscode-langservers-extracted/bin/vscode-json-language-server'),
        ['--stdio'],
        ctx.env,
      )
    case 'svelte': {
      const own = join(ctx.root, 'node_modules', 'typescript', 'lib')
      return {
        ...electronNode(mod('svelte-language-server/bin/server.js'), ['--stdio'], ctx.env),
        paths: { tsdk: existsSync(own) ? own : mod('typescript/lib') },
      }
    }
    case 'vue': {
      const own = join(ctx.root, 'node_modules', 'typescript', 'lib')
      return {
        ...electronNode(mod('@vue/language-server/bin/vue-language-server.js'), ['--stdio'], ctx.env),
        paths: { tsdk: existsSync(own) ? own : mod('typescript/lib') },
      }
    }
    case 'sql': {
      const exe = mod(pgServerBinary())
      const args = ['lsp-proxy']
      let note: string | undefined
      if (!projectHasPgConfig(ctx.root)) {
        // Verbindung aus der Projektkonfiguration – die Konfiguration liegt bei uns, nicht im Projekt.
        const db = findDatasource(ctx.root, ctx.env)
        const dir = join(ctx.dataDir, 'sql', createHash('sha1').update(ctx.root).digest('hex').slice(0, 16))
        await mkdir(dir, { recursive: true })
        const config = {
          $schema: 'https://pg-language-server.com/0.28.2/schema.json',
          linter: { enabled: true, rules: { recommended: true } },
          typecheck: { enabled: !!db },
          plpgsqlCheck: { enabled: !!db },
          db: db
            ? {
                host: db.host,
                port: db.port,
                username: db.username,
                password: db.password,
                database: db.database,
                connTimeoutSecs: 5,
              }
            : { disableConnection: true },
        }
        await writeFile(join(dir, 'postgres-language-server.jsonc'), JSON.stringify(config, null, 2), {
          mode: 0o600,
        })
        args.push(`--config-path=${dir}`)
        note = db ? `${db.host}:${db.port}/${db.database} (${db.source})` : undefined
      }
      return { command: exe, args, env: ctx.env, note }
    }
  }
}
