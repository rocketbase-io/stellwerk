// Sprachserver als eigenständige Programme: Rust (rust-analyzer), Go (gopls), C/C++ (clangd), Swift (sourcekit-lsp),
// Markdown (marksman). Zuerst das, was der Nutzer schon hat (PATH der Login-Shell, Xcode über xcrun, ~/go/bin) – so
// passt die Version zur eigenen Toolchain. rust-analyzer und marksman lädt stellwerk sonst selbst (feste Version,
// SHA-256); gopls lässt sich nur mit Go selbst bauen, also nur als Hinweis.
import { execFile } from 'node:child_process'
import { chmod, mkdir, rename, rm, writeFile } from 'node:fs/promises'
import { createReadStream, createWriteStream, existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, posix, win32 } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { createGunzip } from 'node:zlib'
import type { BuiltinLsp, LspLang } from '@shared/types'
import { exeName, findProgram, withExt } from '../proc/program'
import { download, unzip } from './download'

export const SYSTEM_LANGS = [
  'rust',
  'go',
  'cpp',
  'swift',
  'markdown',
  'php',
  'ruby',
  'csharp',
  'dart',
  'zig',
  'lua',
  'elixir',
  'haskell',
  'scala',
  'terraform',
  'ocaml',
  'clojure',
  'ruff',
] as const satisfies readonly BuiltinLsp[]
export type SystemLang = (typeof SYSTEM_LANGS)[number]
export const isSystemLang = (l: LspLang): l is SystemLang => (SYSTEM_LANGS as readonly string[]).includes(l)

interface Spec {
  /** Programmname im PATH. */
  bin: string
  args: string[]
  /** Über `xcrun --find` (Xcode-Toolchain). */
  xcrun?: boolean
  /** Weitere feste Orte, relativ zum Home (ohne Endung). */
  extra?: string[]
  /** Weitere feste Orte unter Windows: ganze Pfade ohne Endung. */
  win?: (env: NodeJS.ProcessEnv) => (string | undefined | false)[]
  /** Weitere Programme, falls `bin` fehlt (z. B. Ruby: ruby-lsp, sonst solargraph). */
  alternatives?: { bin: string; args: string[] }[]
  /** Download ist kein Programm, sondern ein Skript für diesen Interpreter (PHP-Phar → `php`). */
  runner?: string
  /** Hinweis, wie man ihn installiert (Statuszeile), wenn er fehlt und nicht ladbar ist. */
  hint?: string
  /** Derselbe Hinweis für Windows (winget, scoop). */
  winHint?: string
  /** Download, wenn nichts gefunden (je `${platform}-${arch}`). `zip` = Name des Programms im Zip. */
  download?: {
    version: string
    files: Record<string, { url: string; sha256: string; gz?: boolean; zip?: string }>
  }
}

const RA = '2026-12-14'
const PHPACTOR = '2026.11.22.0'
const MARKSMAN = '2026-02-08'

export const SPECS: Record<SystemLang, Spec> = {
  rust: {
    bin: 'rust-analyzer',
    args: [],
    extra: ['.cargo/bin/rust-analyzer'],
    download: {
      version: RA,
      files: {
        'darwin-arm64': {
          url: `https://github.com/rust-lang/rust-analyzer/releases/download/${RA}/rust-analyzer-aarch64-apple-darwin.gz`,
          sha256: 'ee92f8dc78d46b0e8929d18da8184f40f6e839c009a7bc1b64a3d4ad00ee9e4f',
          gz: true,
        },
        'darwin-x64': {
          url: `https://github.com/rust-lang/rust-analyzer/releases/download/${RA}/rust-analyzer-x86_64-apple-darwin.gz`,
          sha256: '558f50537c3852ca9f911c08fbc9252def05aedfa45f9c0ad641e93b4eab04db',
          gz: true,
        },
        'linux-x64': {
          url: `https://github.com/rust-lang/rust-analyzer/releases/download/${RA}/rust-analyzer-x86_64-unknown-linux-gnu.gz`,
          sha256: '44c2436c03cc11c5d937bcb6724f7af28ee82912bc8dfd40d93d552b4f683584',
          gz: true,
        },
        'linux-arm64': {
          url: `https://github.com/rust-lang/rust-analyzer/releases/download/${RA}/rust-analyzer-aarch64-unknown-linux-gnu.gz`,
          sha256: 'f09f3e77c07f928b9dc8d56589fb33104f8fe0a4c2a7ea8cf3984d33f3f34058',
          gz: true,
        },
        // Windows: Zip mit `rust-analyzer.exe` und den Debug-Symbolen (die bleiben draußen).
        'win32-x64': {
          url: `https://github.com/rust-lang/rust-analyzer/releases/download/${RA}/rust-analyzer-x86_64-pc-windows-msvc.zip`,
          sha256: '257bd90f70144fd737bd05bce8a465e4935b1dbf9765bfbc451147de65f6e7e5',
          zip: 'rust-analyzer.exe',
        },
        'win32-arm64': {
          url: `https://github.com/rust-lang/rust-analyzer/releases/download/${RA}/rust-analyzer-aarch64-pc-windows-msvc.zip`,
          sha256: 'b87d35b9e6cce9c338673197e4908aa675b36fb61f642734f74f34785ab04ba8',
          zip: 'rust-analyzer.exe',
        },
      },
    },
  },
  go: {
    bin: 'gopls',
    args: [],
    extra: ['go/bin/gopls'],
    hint: 'go install golang.org/x/tools/gopls@latest',
  },
  cpp: {
    bin: 'clangd',
    args: ['--background-index', '--header-insertion=never'],
    xcrun: true,
    win: (env) => [env.ProgramFiles && win32.join(env.ProgramFiles, 'LLVM', 'bin', 'clangd')],
    hint: 'xcode-select --install · brew install llvm',
    winHint: 'winget install LLVM.LLVM',
  },
  swift: {
    bin: 'sourcekit-lsp',
    args: [],
    xcrun: true,
    hint: 'xcode-select --install',
    winHint: 'winget install Swift.Toolchain',
  },
  markdown: {
    bin: 'marksman',
    args: ['server'],
    download: {
      version: MARKSMAN,
      files: {
        ...Object.fromEntries(
          ['darwin-arm64', 'darwin-x64'].map((k) => [
            k,
            {
              url: `https://github.com/artempyanykh/marksman/releases/download/${MARKSMAN}/marksman-macos`,
              sha256: '6a801c17b5ac0dba69787c5282b3b3bd416e66c96253fae098d311c6bbd1833b',
            },
          ]),
        ),
        'linux-x64': {
          url: `https://github.com/artempyanykh/marksman/releases/download/${MARKSMAN}/marksman-linux-x64`,
          sha256: 'be5098e8213219269c47fc0d916a66fa31ce0602ec967475c722260aabf26087',
        },
        'linux-arm64': {
          url: `https://github.com/artempyanykh/marksman/releases/download/${MARKSMAN}/marksman-linux-arm64`,
          sha256: 'db8e124527f7f8048e3e6c91821b9c52ef173d92c01e47d221bf1337afd962fb',
        },
        // Für Windows gibt es nur x64; auf ARM läuft es in der Emulation von Windows 11.
        ...Object.fromEntries(
          ['win32-x64', 'win32-arm64'].map((k) => [
            k,
            {
              url: `https://github.com/artempyanykh/marksman/releases/download/${MARKSMAN}/marksman.exe`,
              sha256: 'a6d05beb08ebe41b0a9f09c98a438540421436fa5531424c22e0bb1d22529705',
            },
          ]),
        ),
      },
    },
  },
  // PHP: Phpactor (MIT) – braucht PHP ≥ 8.1; das Phar lädt stellwerk, wenn `php` da ist.
  php: {
    bin: 'phpactor',
    args: ['language-server'],
    runner: 'php',
    hint: 'brew install php',
    winHint: 'scoop install php',
    download: {
      version: PHPACTOR,
      files: Object.fromEntries(
        ['darwin-arm64', 'darwin-x64', 'linux-x64', 'linux-arm64', 'win32-x64', 'win32-arm64'].map((k) => [
          k,
          {
            url: `https://github.com/phpactor/phpactor/releases/download/${PHPACTOR}/phpactor.phar`,
            sha256: '1ae84e18348754a94ad28b14d3ec341aded0d2c082be61e155bc33fc42690659',
          },
        ]),
      ),
    },
  },
  // Die übrigen nur mit der eigenen Toolchain (passende Version zum Projekt, kein Download).
  ruby: {
    bin: 'ruby-lsp',
    args: [],
    alternatives: [{ bin: 'solargraph', args: ['stdio'] }],
    extra: ['.gem/bin/ruby-lsp'],
    hint: 'gem install ruby-lsp',
  },
  csharp: {
    bin: 'csharp-ls',
    args: [],
    extra: ['.dotnet/tools/csharp-ls'],
    hint: 'dotnet tool install --global csharp-ls',
  },
  dart: {
    bin: 'dart',
    args: ['language-server', '--protocol=lsp'],
    hint: 'brew install dart-sdk',
    winHint: 'scoop install dart',
  },
  zig: { bin: 'zls', args: [], hint: 'brew install zls', winHint: 'scoop install zls' },
  lua: {
    bin: 'lua-language-server',
    args: [],
    hint: 'brew install lua-language-server',
    winHint: 'scoop install lua-language-server',
  },
  elixir: {
    bin: 'elixir-ls',
    args: [],
    alternatives: [{ bin: 'language_server.sh', args: [] }],
    hint: 'brew install elixir-ls',
  },
  haskell: {
    bin: 'haskell-language-server-wrapper',
    args: ['--lsp'],
    extra: ['.ghcup/bin/haskell-language-server-wrapper'],
    win: () => ['C:\\ghcup\\bin\\haskell-language-server-wrapper'],
    hint: 'ghcup install hls',
  },
  scala: {
    bin: 'metals',
    args: [],
    extra: ['Library/Application Support/Coursier/bin/metals'],
    win: (env) => [env.LOCALAPPDATA && win32.join(env.LOCALAPPDATA, 'Coursier', 'data', 'bin', 'metals')],
    hint: 'cs install metals',
  },
  terraform: {
    bin: 'terraform-ls',
    args: ['serve'],
    hint: 'brew install hashicorp/tap/terraform-ls',
    winHint: 'scoop install terraform-ls',
  },
  ocaml: { bin: 'ocamllsp', args: [], hint: 'opam install ocaml-lsp-server' },
  clojure: { bin: 'clojure-lsp', args: [], hint: 'brew install clojure-lsp/brew/clojure-lsp-native' },
  // Ruff: schneller Linter für Python, Zusatzserver neben Pyright – nur wenn installiert.
  ruff: { bin: 'ruff', args: ['server'], hint: 'pipx install ruff' },
}

const sh = (cmd: string, args: string[], env?: NodeJS.ProcessEnv): Promise<string> =>
  new Promise((resolve) =>
    execFile(cmd, args, { timeout: 5000, encoding: 'utf8', env, windowsHide: true }, (err, out) =>
      resolve(err ? '' : out.trim()),
    ),
  )

/** Ort des heruntergeladenen Programms (bzw. Skripts). */
const downloaded = (base: string, lang: SystemLang): string | null => {
  const d = SPECS[lang].download
  return d
    ? join(base, lang, d.version, SPECS[lang].runner ? `${SPECS[lang].bin}.phar` : exeName(SPECS[lang].bin))
    : null
}

/** Wo gesucht wird; in Tests ein anderes System als das eigene. */
export interface Where {
  platform?: string
  exists?: (file: string) => boolean
  env?: NodeJS.ProcessEnv
  home?: string
}

const inPath = (path: string, bin: string, w: Where = {}): string | null =>
  findProgram(bin, { path, platform: w.platform, exists: w.exists })

/** Ordner, in die scoop und winget Programme verlinken – im PATH erst für Programme, die danach gestartet wurden. */
const winLinks = (env: NodeJS.ProcessEnv, home: string): string[] => [
  win32.join(env.USERPROFILE || home, 'scoop', 'shims'),
  ...(env.LOCALAPPDATA ? [win32.join(env.LOCALAPPDATA, 'Microsoft', 'WinGet', 'Links')] : []),
]

/** Das Programm des Nutzers: PATH, dann feste Orte (unter Windows mit `.exe`/`.cmd`/`.bat`). */
export function ownProgram(lang: SystemLang, path: string, w: Where = {}): string | null {
  const spec = SPECS[lang]
  const platform = w.platform ?? process.platform
  const env = w.env ?? process.env
  const home = w.home ?? homedir()
  const p = platform === 'win32' ? win32 : posix
  const places = (spec.extra ?? []).map((rel) => p.join(home, rel))
  if (platform === 'win32') {
    places.push(...(spec.win?.(env) ?? []).filter((x): x is string => !!x))
    places.push(...winLinks(env, home).map((dir) => win32.join(dir, spec.bin)))
  }
  const o = { platform, exists: w.exists }
  return inPath(path, spec.bin, w) ?? places.map((file) => withExt(file, o)).find((x) => !!x) ?? null
}

/** Startbefehl: PATH der Login-Shell, feste Orte, Xcode, Alternativen, eigener Download. */
export async function findSystem(
  base: string,
  lang: SystemLang,
  path: string,
): Promise<{ command: string; args: string[] } | null> {
  const spec = SPECS[lang]
  const own = ownProgram(lang, path)
  if (own) return { command: own, args: spec.args }
  if (spec.xcrun && process.platform === 'darwin') {
    const p = await sh('/usr/bin/xcrun', ['--find', spec.bin])
    if (p && existsSync(p)) return { command: p, args: spec.args }
  }
  for (const alt of spec.alternatives ?? []) {
    const p = inPath(path, alt.bin)
    if (p) return { command: p, args: alt.args }
  }
  const dl = downloaded(base, lang)
  if (!dl || !existsSync(dl)) return null
  if (!spec.runner) return { command: dl, args: spec.args }
  const runner = inPath(path, spec.runner)
  return runner ? { command: runner, args: [dl, ...spec.args] } : null
}

/**
 * Hinweis zur Installation, wenn ein Server fehlt. Homebrew und Xcode gibt es nur unter macOS; woanders bleibt der
 * Name des Programms (Paketnamen unterscheiden sich je Distribution).
 */
export const installHint = (lang: SystemLang, platform: string = process.platform): string => {
  const { hint, winHint, bin } = SPECS[lang]
  if (platform === 'win32' && winHint) return winHint
  return hint && (platform === 'darwin' || !/^(brew|xcode-select) /.test(hint)) ? hint : bin
}

/** Fehlt der Interpreter für einen Download (PHP ohne `php`), lohnt der Download nicht. */
export const runnerMissing = (lang: SystemLang, path: string): boolean =>
  !!SPECS[lang].runner && !inPath(path, SPECS[lang].runner!)

/** Kann stellwerk den Server selbst laden (auf dieser Plattform)? */
export const canDownload = (lang: SystemLang): boolean =>
  !!SPECS[lang].download?.files[`${process.platform}-${process.arch}`]

export async function installSystem(
  base: string,
  lang: SystemLang,
  onProgress: (pct: number) => void,
): Promise<string> {
  const spec = SPECS[lang]
  const file = spec.download?.files[`${process.platform}-${process.arch}`]
  const target = downloaded(base, lang)
  if (!file || !target) throw new Error(`${spec.bin}: kein Download für ${process.platform}-${process.arch}`)
  const dir = join(base, lang, spec.download!.version)
  await rm(join(base, lang), { recursive: true, force: true })
  await mkdir(dir, { recursive: true })
  const tmp = `${target}.download`
  await download(file.url, tmp, file.sha256, onProgress)
  if (file.gz) {
    await pipeline(createReadStream(tmp), createGunzip(), createWriteStream(`${target}.tmp`))
    await rm(tmp, { force: true })
    await rename(`${target}.tmp`, target)
  } else if (file.zip) {
    // Nur das Programm aus dem Zip behalten.
    const unpack = join(dir, 'unpack')
    await mkdir(unpack, { recursive: true })
    try {
      await unzip(tmp, unpack)
      await rename(join(unpack, file.zip), target)
    } finally {
      await rm(tmp, { force: true })
      await rm(unpack, { recursive: true, force: true })
    }
  } else await rename(tmp, target)
  // Ausführbar machen; Windows kennt das Recht nicht.
  if (!spec.runner && process.platform !== 'win32') await chmod(target, 0o755)
  await writeFile(join(base, lang, 'current'), spec.download!.version)
  return target
}
