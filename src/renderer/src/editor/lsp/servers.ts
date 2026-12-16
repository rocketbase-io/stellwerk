// Was je Language Server anders ist: welche Monaco-Sprachen er bedient, welche LSP-Sprach-ID er erwartet,
// Einstellungen, ob er beim Öffnen des Projekts gleich startet. Startbefehle und Installation liegen in Main
// (`src/main/lsp/servers.ts`).
import type { LspLang } from '@shared/types'
import { JAVA_SETTINGS, javaInitOptions } from './protocol'

export interface ServerConfig {
  id: LspLang
  /** Anzeigename (Statuszeile). */
  name: string
  /** Monaco-Sprachen, für die der Server zuständig ist. */
  monacoLangs: string[]
  /** LSP-`languageId` einer Datei. */
  languageId(path: string): string
  /** Dateien, an denen das Projekt erkannt wird: dann startet der Server beim Öffnen im Editor. */
  proactive?: RegExp
  triggerCharacters: string[]
  signatureTriggers?: string[]
  settings(root: string, files: readonly string[]): unknown
  /** Großer Download: erst nach Rückfrage installieren (Größe für die Statuszeile, z. B. „~365 MB“). */
  askBeforeInstall?: string
  initOptions?(
    root: string,
    rootUri: string,
    files: readonly string[],
    paths: Record<string, string>,
  ): unknown
}

const ext = (p: string): string => p.slice(p.lastIndexOf('.') + 1).toLowerCase()

/** Bekannte JSON-Schemata (SchemaStore) – lädt der JSON-Server selbst. */
const JSON_SCHEMAS: [string[], string][] = [
  [['package.json'], 'package.json'],
  [['tsconfig*.json', 'tsconfig.*.json'], 'tsconfig.json'],
  [['jsconfig*.json'], 'jsconfig.json'],
  [['.eslintrc', '.eslintrc.json'], 'eslintrc.json'],
  [['.prettierrc', '.prettierrc.json'], 'prettierrc.json'],
  [['.babelrc', '.babelrc.json', 'babel.config.json'], 'babelrc.json'],
  [['turbo.json'], 'turbo.json'],
  [['lerna.json'], 'lerna.json'],
  [['renovate.json', '.renovaterc', '.renovaterc.json'], 'renovate.json'],
  [['composer.json'], 'composer.json'],
  [['deno.json', 'deno.jsonc'], 'deno.json'],
  [['biome.json', 'biome.jsonc'], 'biome.json'],
  [['.swcrc'], 'swcrc.json'],
  [['vercel.json'], 'vercel.json'],
  [['nest-cli.json'], 'nest-cli.json'],
  [['angular.json'], 'angular.json'],
  [['.vscode/settings.json'], 'vscode-settings.json'],
  [['.devcontainer/devcontainer.json', '.devcontainer.json'], 'devcontainer.json'],
]

/** Inlay Hints für TypeScript/JavaScript: nur Parameternamen bei Literalen (wie IntelliJ), keine Typen überall. */
const TS_INLAY = {
  includeInlayParameterNameHints: 'literals',
  includeInlayParameterNameHintsWhenArgumentMatchesName: false,
  includeInlayFunctionParameterTypeHints: false,
  includeInlayVariableTypeHints: false,
  includeInlayPropertyDeclarationTypeHints: false,
  includeInlayFunctionLikeReturnTypeHints: false,
  includeInlayEnumMemberValueHints: true,
}

/** Inlay Hints für Kotlin wie die Vorgaben von IntelliJ: Parameternamen ja, Typen überall nein. */
const KOTLIN_HINTS = {
  parameters: true,
  type: { property: false, variable: false, function: { return: false, parameter: false } },
  lambda: { return: true, receivers: { parameters: true } },
  value: { ranges: true },
  call: { chains: false },
}

export const SERVERS: ServerConfig[] = [
  {
    id: 'java',
    name: 'Java',
    monacoLangs: ['java'],
    languageId: () => 'java',
    proactive: /(^|\/)(pom\.xml|build\.gradle(\.kts)?|settings\.gradle(\.kts)?)$/,
    triggerCharacters: ['.', '@', '#', '*', ':'],
    signatureTriggers: ['(', ','],
    settings: () => JAVA_SETTINGS,
    initOptions: (_root, rootUri) => javaInitOptions(rootUri),
  },
  {
    id: 'kotlin',
    name: 'Kotlin',
    monacoLangs: ['kotlin'],
    languageId: () => 'kotlin',
    // Nur bei echten Kotlin-Quellen gleich starten (der Server braucht bis zu 2 GB). Viele Projekte haben Kotlin nur
    // in `build.gradle.kts` – deshalb vor dem ersten Download fragen.
    proactive: /\.kt$/,
    askBeforeInstall: '~365 MB',
    triggerCharacters: ['.', ':', '@'],
    signatureTriggers: ['(', ','],
    // kotlin-lsp fragt `jetbrains.kotlin` ab; ohne Antwort zeigt er keine Inlay Hints.
    settings: () => ({ jetbrains: { kotlin: { hints: KOTLIN_HINTS } } }),
  },
  {
    id: 'typescript',
    name: 'TypeScript',
    monacoLangs: ['typescript', 'javascript'],
    languageId: (p) => {
      const e = ext(p)
      return e === 'tsx'
        ? 'typescriptreact'
        : e === 'jsx'
          ? 'javascriptreact'
          : ['ts', 'mts', 'cts'].includes(e)
            ? 'typescript'
            : 'javascript'
    },
    proactive: /(^|\/)(tsconfig|jsconfig)\.json$/,
    triggerCharacters: ['.', '"', "'", '`', '/', '@', '<', '#', ' '],
    signatureTriggers: ['(', ',', '<'],
    settings: () => ({ typescript: { inlayHints: TS_INLAY }, javascript: { inlayHints: TS_INLAY } }),
    initOptions: (_root, _uri, _files, paths) => ({
      hostInfo: 'stellwerk',
      tsserver: { fallbackPath: paths.tsFallback, logVerbosity: 'off' },
      preferences: {
        includeCompletionsForModuleExports: true,
        includeCompletionsForImportStatements: true,
        includeCompletionsWithInsertText: true,
        includeCompletionsWithSnippetText: true,
        includeAutomaticOptionalChainCompletions: true,
        importModuleSpecifierPreference: 'shortest',
        quotePreference: 'auto',
      },
    }),
  },
  {
    id: 'python',
    name: 'Python',
    monacoLangs: ['python'],
    languageId: () => 'python',
    triggerCharacters: ['.', '[', '"', "'"],
    signatureTriggers: ['(', ','],
    // Die virtuelle Umgebung (.venv) findet Pyright über den PATH, den Main ihm setzt.
    settings: () => ({
      python: {
        analysis: {
          autoSearchPaths: true,
          useLibraryCodeForTypes: true,
          diagnosticMode: 'openFilesOnly',
          typeCheckingMode: 'standard',
        },
      },
    }),
  },
  {
    id: 'yaml',
    name: 'YAML',
    monacoLangs: ['yaml'],
    languageId: () => 'yaml',
    triggerCharacters: [':', ' ', '-'],
    settings: () => ({
      yaml: {
        // Schemata für GitHub Actions, docker-compose, Kubernetes, OpenAPI … aus dem SchemaStore-Katalog.
        schemaStore: { enable: true, url: 'https://www.schemastore.org/api/json/catalog.json' },
        validate: true,
        hover: true,
        completion: true,
        format: { enable: false },
        keyOrdering: false,
      },
      redhat: { telemetry: { enabled: false } },
    }),
  },
  {
    id: 'shell',
    name: 'Shell',
    monacoLangs: ['shell'],
    languageId: () => 'shellscript',
    triggerCharacters: ['$', '{', '-'],
    settings: () => ({ bashIde: { globPattern: '**/*@(.sh|.inc|.bash|.command|.zsh)' } }),
  },
  {
    id: 'docker',
    name: 'Dockerfile',
    monacoLangs: ['dockerfile'],
    languageId: () => 'dockerfile',
    triggerCharacters: [' ', '$', '-'],
    settings: () => ({}),
  },
  {
    id: 'json',
    name: 'JSON',
    monacoLangs: ['json'],
    languageId: (p) => (/(tsconfig|jsconfig)[^/]*\.json$|\.jsonc$|\/\.vscode\//.test(p) ? 'jsonc' : 'json'),
    triggerCharacters: ['"', ':'],
    settings: () => ({
      json: {
        validate: { enable: true },
        format: { enable: true },
        schemas: JSON_SCHEMAS.map(([fileMatch, name]) => ({
          fileMatch,
          url: `https://json.schemastore.org/${name}`,
        })),
      },
    }),
    initOptions: () => ({ provideFormatter: false, handledSchemaProtocols: ['file', 'http', 'https'] }),
  },
  {
    id: 'sql',
    name: 'SQL',
    monacoLangs: ['sql', 'pgsql'],
    languageId: () => 'sql',
    triggerCharacters: ['.', ' ', '('],
    settings: () => ({}),
  },
]

export const serverById = (id: LspLang): ServerConfig => SERVERS.find((s) => s.id === id)!

export function serverForLanguage(languageId: string): ServerConfig | null {
  return SERVERS.find((s) => s.monacoLangs.includes(languageId)) ?? null
}

/** Server, die beim Öffnen des Projekts gleich starten sollen. */
export const projectServers = (files: readonly string[]): ServerConfig[] =>
  SERVERS.filter((s) => s.proactive && files.some((f) => s.proactive!.test(f)))
