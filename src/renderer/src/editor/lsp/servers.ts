// Was je Language Server anders ist: welche Monaco-Sprachen er bedient, welche LSP-Sprach-ID er erwartet,
// Einstellungen, ob er beim Öffnen des Projekts gleich startet. Startbefehle und Installation liegen in Main
// (`src/main/lsp/servers.ts`).
import type { LspLang } from '@shared/types'
import { JAVA_SETTINGS, javaInitOptions } from './protocol'
import { ESLINT_CONFIG, eslintWorkingDirectory } from './eslint'
import { baseName } from '@shared/paths'
import { fileUri } from './paths'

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
  /** Einstellungen (`workspace/configuration`); `scope` = Datei, für die der Server fragt (ESLint: je Datei). */
  settings(root: string, files: readonly string[], scope?: string): unknown
  /**
   * Zusatzserver neben dem Hauptserver der Sprache (ESLint, Tailwind): liefert nur, was er kann, und erscheint nicht
   * in der Statuszeile.
   */
  secondary?: boolean
  /** Nur starten, wenn das Projekt ihn nutzt (ESLint-Konfiguration, Tailwind in package.json …). */
  requires?(
    files: readonly string[],
    read: (rel: string) => Promise<string | null>,
  ): boolean | Promise<boolean>
  /** Nur diese Dateien der Sprachen bekommt der Server (Spring: Java und application*.yml/.properties). */
  accepts?(path: string): boolean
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

/** LSP-Sprach-ID für JS/TS-Dateien (auch von ESLint und Tailwind gebraucht). */
function jsLanguageId(p: string): string {
  const e = ext(p)
  return e === 'tsx'
    ? 'typescriptreact'
    : e === 'jsx'
      ? 'javascriptreact'
      : ['ts', 'mts', 'cts'].includes(e)
        ? 'typescript'
        : 'javascript'
}

/** Nutzt das Projekt Tailwind? (Konfigurationsdatei oder `tailwindcss` in einer package.json.) */
async function usesTailwind(
  files: readonly string[],
  read: (rel: string) => Promise<string | null>,
): Promise<boolean> {
  if (files.some((f) => /(^|\/)tailwind\.config\.[cm]?[jt]s$/.test(f))) return true
  const pkgs = files
    .filter((f) => /(^|\/)package\.json$/.test(f) && !f.includes('node_modules/'))
    .slice(0, 30)
  for (const p of pkgs) if ((await read(p))?.includes('"tailwindcss"')) return true
  return false
}

/** Spring-Konfigurationsdateien (auch Profile: application-dev.yml, bootstrap.properties …). */
export const SPRING_CONFIG = /(^|\/)(application|bootstrap)(-[^/]*)?\.(ya?ml|properties)$/

/** Nutzt das Projekt Spring Boot? (Maven- oder Gradle-Datei mit Spring Boot.) */
async function usesSpringBoot(
  files: readonly string[],
  read: (rel: string) => Promise<string | null>,
): Promise<boolean> {
  const builds = files
    .filter((f) => /(^|\/)(pom\.xml|build\.gradle(\.kts)?|libs\.versions\.toml)$/.test(f))
    .filter((f) => !f.includes('node_modules/') && f.split('/').length <= 3)
    .slice(0, 20)
  for (const f of builds)
    if (/spring-boot|org\.springframework\.boot/.test((await read(f)) ?? '')) return true
  return false
}

/** Einstellungen der Spring Tools (`boot-java`, `spring-boot`): Vorgaben der Erweiterung, ohne Live-Daten. */
const SPRING_SETTINGS = {
  'boot-java': {
    'live-information': { 'automatic-connection': { on: false } },
    'highlight-codelens': { on: false },
    'change-detection': { on: false },
    validation: { java: { reconcilers: true }, spel: { on: true } },
    'java-code-actions': { on: true },
  },
  'spring-boot': { ls: { problem: {} } },
}

/** LemMinX: Schemata (XSD der pom.xml) laden und prüfen, nicht formatieren, keine Code Lenses. */
const XML_SETTINGS = {
  format: { enabled: false },
  validation: {
    enabled: true,
    schema: { enabled: 'always' },
    noGrammar: 'ignore',
    resolveExternalEntities: false,
  },
  downloadExternalResources: { enabled: true },
  completion: { autoCloseTags: true, autoCloseRemovesContent: true },
  symbols: { enabled: true, maxItemsComputed: 5000 },
  codeLens: { enabled: false },
  preferences: { showSchemaDocumentationType: 'all', quoteStyle: 'double' },
  telemetry: { enabled: false },
}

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

/** Code Lenses für TypeScript: Verwendungen und Implementierungen (wie in VS Code abschaltbar). */
const TS_LENS = {
  referencesCodeLens: { enabled: true, showOnAllFunctions: false },
  implementationsCodeLens: { enabled: true },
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
    initOptions: (_root, rootUri, _files, paths) =>
      javaInitOptions(rootUri, paths.bundles ? paths.bundles.split('\n') : []),
  },
  {
    // Spring Boot Tools: application*.yml/.properties (Schlüssel aus den Metadaten der Abhängigkeiten) und Spring in
    // Java (@Value, Beans, Request-Mappings in ⌘O). Typen und Classpath fragt er über uns bei jdtls an.
    id: 'spring',
    name: 'Spring Boot',
    monacoLangs: ['java', 'yaml', 'ini'],
    accepts: (p) => p.endsWith('.java') || SPRING_CONFIG.test(p),
    languageId: (p) =>
      p.endsWith('.java')
        ? 'java'
        : /\.ya?ml$/.test(p)
          ? 'spring-boot-properties-yaml'
          : 'spring-boot-properties',
    secondary: true,
    requires: usesSpringBoot,
    triggerCharacters: ['.', '@', '$', '{', ':', '=', '"', '/', ' '],
    settings: () => SPRING_SETTINGS,
    initOptions: (_root, rootUri) => ({ workspaceFolders: [rootUri], enableJdtClasspath: false }),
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
    // .vue nur mit dem Vue-Plugin im tsserver (Projekt nutzt Vue, Vue-Server installiert) – siehe `accepts`.
    monacoLangs: ['typescript', 'javascript', 'vue'],
    languageId: (p) => (p.endsWith('.vue') ? 'vue' : jsLanguageId(p)),
    proactive: /(^|\/)(tsconfig|jsconfig)\.json$/,
    triggerCharacters: ['.', '"', "'", '`', '/', '@', '<', '#', ' '],
    signatureTriggers: ['(', ',', '<'],
    settings: () => ({
      typescript: { inlayHints: TS_INLAY, ...TS_LENS },
      javascript: { inlayHints: TS_INLAY, ...TS_LENS },
    }),
    initOptions: (_root, _uri, _files, paths) => ({
      hostInfo: 'stellwerk',
      plugins: paths.vuePlugin
        ? [
            {
              name: '@vue/typescript-plugin',
              location: paths.vuePlugin,
              languages: ['vue'],
              configNamespace: 'typescript',
            },
          ]
        : [],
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
    id: 'astro',
    name: 'Astro',
    monacoLangs: ['astro'],
    languageId: () => 'astro',
    proactive: /(^|\/)astro\.config\.[cm]?[jt]s$/,
    triggerCharacters: ['.', '<', ':', '"', "'", '/', '@', ' '],
    signatureTriggers: ['(', ','],
    settings: () => ({}),
    // Astros Server (Volar) braucht ein TypeScript: das des Projekts, sonst das mitinstallierte.
    initOptions: (_root, _uri, _files, paths) => ({ typescript: { tsdk: paths.tsdk } }),
  },
  {
    id: 'eslint',
    name: 'ESLint',
    monacoLangs: ['typescript', 'javascript'],
    languageId: jsLanguageId,
    secondary: true,
    requires: (files) => files.some((f) => ESLINT_CONFIG.test(f) && !f.includes('node_modules/')),
    triggerCharacters: [],
    // Je Datei: ESLint des Projekts, Flat Config, Arbeitsordner = Ordner der nächsten Konfiguration.
    settings: (root, files, scope) => ({
      validate: 'on',
      packageManager: 'npm',
      useESLintClass: false,
      // Flat Config erkennt der Server selbst. `experimental.useFlatConfig` lädt `eslint/use-at-your-own-risk` – das
      // gibt es ab ESLint 10 so nicht mehr (dann prüft er still gar nichts).
      useFlatConfig: true,
      experimental: { useFlatConfig: false },
      codeAction: {
        disableRuleComment: { enable: true, location: 'separateLine', commentStyle: 'line' },
        showDocumentation: { enable: false },
      },
      codeActionOnSave: { enable: false, mode: 'all' },
      format: false,
      quiet: false,
      onIgnoredFiles: 'off',
      options: {},
      rulesCustomizations: [],
      run: 'onType',
      problems: { shortenToSingleLine: false },
      nodePath: null,
      workingDirectory: { directory: eslintWorkingDirectory(root, files, scope ?? root), '!cwd': false },
      workspaceFolder: { uri: fileUri(root), name: baseName(root) },
    }),
  },
  {
    id: 'tailwind',
    name: 'Tailwind CSS',
    monacoLangs: ['html', 'css', 'scss', 'less', 'typescript', 'javascript', 'astro'],
    languageId: (p) => {
      const e = ext(p)
      return ['html', 'css', 'scss', 'less', 'astro'].includes(e) ? e : jsLanguageId(p)
    },
    secondary: true,
    requires: usesTailwind,
    triggerCharacters: ['"', "'", '`', ' ', '.', '(', '[', ']', '!', '/', '-', ':'],
    settings: () => ({
      editor: { tabSize: 2 },
      tailwindCSS: {
        emmetCompletions: false,
        validate: true,
        classAttributes: ['class', 'className', 'ngClass', 'class:list'],
        includeLanguages: { astro: 'html' },
        lint: {
          cssConflict: 'warning',
          invalidApply: 'error',
          invalidScreen: 'error',
          invalidVariant: 'error',
          invalidConfigPath: 'error',
          invalidTailwindDirective: 'error',
          recommendedVariantOrder: 'warning',
        },
        experimental: { classRegex: [] },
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
          // Auch geschlossene Dateien: Claude ändert meist mehr, als offen ist.
          diagnosticMode: 'workspace',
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
    // LemMinX mit Maven-Erweiterung: pom.xml (Abhängigkeiten, Versionen, Plugins, Properties, Parent-POM) und jedes
    // XML mit Schema. Formatieren nie (das macht der Formatierer des Projekts).
    id: 'xml',
    name: 'XML',
    monacoLangs: ['xml'],
    languageId: () => 'xml',
    triggerCharacters: ['<', '/', ' ', '"', "'", ':', '.', '$', '{', '-'],
    settings: () => ({ xml: XML_SETTINGS }),
    initOptions: () => ({
      settings: { xml: XML_SETTINGS },
      extendedClientCapabilities: {
        actionableNotificationSupport: false,
        openSettingsCommandSupport: false,
        bindingWizardSupport: false,
        shouldLanguageServerExitOnShutdown: true,
      },
    }),
  },
  {
    id: 'rust',
    name: 'Rust',
    monacoLangs: ['rust'],
    languageId: () => 'rust',
    proactive: /(^|\/)Cargo\.toml$/,
    triggerCharacters: ['.', ':', '<', "'", '"'],
    signatureTriggers: ['(', ','],
    settings: () => ({
      'rust-analyzer': {
        checkOnSave: true,
        inlayHints: {
          parameterHints: { enable: true },
          typeHints: { enable: false },
          chainingHints: { enable: false },
          closingBraceHints: { enable: false },
        },
      },
    }),
  },
  {
    id: 'go',
    name: 'Go',
    monacoLangs: ['go'],
    languageId: () => 'go',
    proactive: /(^|\/)go\.(mod|work)$/,
    triggerCharacters: ['.'],
    signatureTriggers: ['(', ','],
    settings: () => ({ gopls: { hints: { parameterNames: true }, semanticTokens: true } }),
  },
  {
    id: 'cpp',
    name: 'C/C++',
    monacoLangs: ['c', 'cpp', 'objective-c'],
    languageId: (p) => {
      const e = ext(p)
      return e === 'c' ? 'c' : e === 'm' ? 'objective-c' : e === 'mm' ? 'objective-cpp' : 'cpp'
    },
    proactive: /(^|\/)(compile_commands\.json|CMakeLists\.txt|\.clangd)$/,
    triggerCharacters: ['.', '>', ':', '"', '<', '/'],
    signatureTriggers: ['(', ','],
    settings: () => ({}),
  },
  {
    id: 'swift',
    name: 'Swift',
    monacoLangs: ['swift'],
    languageId: () => 'swift',
    proactive: /(^|\/)Package\.swift$/,
    triggerCharacters: ['.'],
    signatureTriggers: ['(', ','],
    settings: () => ({}),
  },
  {
    // marksman: Links und Überschriften-Verweise vervollständigen, kaputte Links finden, Gliederung.
    id: 'markdown',
    name: 'Markdown',
    monacoLangs: ['markdown'],
    languageId: () => 'markdown',
    triggerCharacters: ['[', '(', '#', '/'],
    settings: () => ({}),
  },
  {
    id: 'svelte',
    name: 'Svelte',
    monacoLangs: ['svelte'],
    languageId: () => 'svelte',
    proactive: /(^|\/)svelte\.config\.[cm]?[jt]s$/,
    triggerCharacters: ['.', '"', "'", '`', '/', '@', '<', '#', ':', ' '],
    signatureTriggers: ['(', ','],
    settings: () => ({ svelte: { plugin: { svelte: { format: { enable: false } } } } }),
    initOptions: () => ({ configuration: { svelte: { plugin: { svelte: { format: { enable: false } } } } } }),
  },
  {
    // Vue 3 (Volar): Vorlagen und Komponenten; TypeScript in .vue liefert der TypeScript-Server mit dem Vue-Plugin –
    // Anfragen dafür (`tsserver/request`) reicht der Renderer an ihn weiter.
    id: 'vue',
    name: 'Vue',
    monacoLangs: ['vue'],
    languageId: () => 'vue',
    triggerCharacters: ['.', '"', "'", '`', '/', '@', '<', '#', ':', ' ', '-'],
    signatureTriggers: ['(', ','],
    settings: () => ({}),
    initOptions: (_root, _uri, _files, paths) => ({ typescript: { tsdk: paths.tsdk } }),
  },
  {
    // Phpactor: Vervollständigung, Navigation, Umbenennen, Imports; braucht `php`.

    id: 'php',
    name: 'PHP',
    monacoLangs: ['php'],
    languageId: () => 'php',
    proactive: /(^|\/)composer\.json$/,
    triggerCharacters: ['$', '>', ':', '\\', '(', "'", '"', '@'],
    signatureTriggers: ['(', ','],
    settings: () => ({}),
  },
  {
    id: 'ruby',
    name: 'Ruby',
    monacoLangs: ['ruby'],
    languageId: () => 'ruby',
    proactive: /(^|\/)Gemfile$/,
    triggerCharacters: ['.', ':', '@'],
    signatureTriggers: ['(', ','],
    settings: () => ({}),
  },
  {
    id: 'csharp',
    name: 'C#',
    monacoLangs: ['csharp'],
    languageId: () => 'csharp',
    proactive: /\.(sln|csproj)$/,
    triggerCharacters: ['.', ' ', '(', '<'],
    signatureTriggers: ['(', ','],
    settings: () => ({}),
  },
  {
    id: 'dart',
    name: 'Dart',
    monacoLangs: ['dart'],
    languageId: () => 'dart',
    proactive: /(^|\/)pubspec\.yaml$/,
    triggerCharacters: ['.', '(', '$', "'"],
    signatureTriggers: ['(', ','],
    settings: () => ({}),
  },
  {
    id: 'zig',
    name: 'Zig',
    monacoLangs: ['zig'],
    languageId: () => 'zig',
    proactive: /(^|\/)build\.zig$/,
    triggerCharacters: ['.', ':', '@'],
    signatureTriggers: ['(', ','],
    settings: () => ({}),
  },
  {
    id: 'lua',
    name: 'Lua',
    monacoLangs: ['lua'],
    languageId: () => 'lua',
    triggerCharacters: ['.', ':', '"', "'"],
    signatureTriggers: ['(', ','],
    settings: () => ({}),
  },
  {
    id: 'elixir',
    name: 'Elixir',
    monacoLangs: ['elixir'],
    languageId: () => 'elixir',
    proactive: /(^|\/)mix\.exs$/,
    triggerCharacters: ['.', '@', ':'],
    signatureTriggers: ['(', ','],
    settings: () => ({}),
  },
  {
    id: 'haskell',
    name: 'Haskell',
    monacoLangs: ['haskell'],
    languageId: () => 'haskell',
    proactive: /(^|\/)(stack\.yaml|[^/]+\.cabal)$/,
    triggerCharacters: ['.'],
    signatureTriggers: ['(', ','],
    settings: () => ({}),
  },
  {
    id: 'scala',
    name: 'Scala',
    monacoLangs: ['scala'],
    languageId: () => 'scala',
    proactive: /(^|\/)build\.sbt$/,
    triggerCharacters: ['.'],
    signatureTriggers: ['(', ','],
    settings: () => ({}),
  },
  {
    id: 'terraform',
    name: 'Terraform',
    monacoLangs: ['hcl'],
    languageId: () => 'terraform',
    triggerCharacters: ['.', '"', '='],
    signatureTriggers: ['(', ','],
    settings: () => ({}),
  },
  {
    id: 'ocaml',
    name: 'OCaml',
    monacoLangs: ['ocaml'],
    languageId: () => 'ocaml',
    proactive: /(^|\/)dune-project$/,
    triggerCharacters: ['.', '#'],
    signatureTriggers: ['(', ','],
    settings: () => ({}),
  },
  {
    id: 'clojure',
    name: 'Clojure',
    monacoLangs: ['clojure'],
    languageId: () => 'clojure',
    triggerCharacters: ['(', ':', '/'],
    signatureTriggers: ['(', ','],
    settings: () => ({}),
  },
  {
    // Ruff (Lint, Quick Fixes) neben Pyright – nur wenn installiert und konfiguriert.
    id: 'ruff',
    name: 'Ruff',
    monacoLangs: ['python'],
    languageId: () => 'python',
    secondary: true,
    requires: async (files, read) =>
      files.some((f) => /(^|\/)(ruff|\.ruff)\.toml$/.test(f)) ||
      /\[tool\.ruff/.test((await read('pyproject.toml')) ?? ''),
    triggerCharacters: [],
    settings: () => ({}),
    initOptions: () => ({ settings: { lint: { enable: true }, format: { preview: false } } }),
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

/** Hauptserver einer Sprache (Statuszeile, Imports ordnen) – ohne Zusatzserver wie ESLint. */
export function serverForLanguage(languageId: string): ServerConfig | null {
  const main = SERVERS.filter((s) => !s.secondary && s.monacoLangs.includes(languageId))
  // Eigene Sprache zuerst (.vue → Vue, nicht der TypeScript-Server, der dort nur mithilft).
  return main.find((s) => s.monacoLangs[0] === languageId) ?? main[0] ?? null
}

/** Alle Server für eine Sprache, Hauptserver zuerst (TypeScript, dann ESLint und Tailwind). */
export function serversForLanguage(languageId: string): ServerConfig[] {
  const main = serverForLanguage(languageId)
  return SERVERS.filter((s) => s.monacoLangs.includes(languageId)).sort(
    (a, b) => Number(a !== main) - Number(b !== main) || Number(!!a.secondary) - Number(!!b.secondary),
  )
}

/** Server, die beim Öffnen des Projekts gleich starten sollen. */
export const projectServers = (files: readonly string[]): ServerConfig[] =>
  SERVERS.filter((s) => s.proactive && files.some((f) => s.proactive!.test(f)))
