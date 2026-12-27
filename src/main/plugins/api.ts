import { homedir } from 'node:os'
import { t } from '@shared/i18n'
import type { ExecResult, ProjectInfo, TabInfo } from '@shared/plugin-api'
import type { PluginSettings } from '@shared/plugins'
import { commandLine } from '@shared/shell'
import { cmdSafe, winNameProblem } from '../files/names'
import { loginPath } from '../git/run'
import { withPath, findProgram, killTree, spawnPiped } from '../proc/program'

// Aufrufe der Plugins an stellwerk. Jeder prüft das Recht aus dem Manifest, dem der Nutzer zugestimmt hat.
// Bewusst nicht dabei: Terminal-Ein-/Ausgabe, Claudes Transcripts und Einstellungen, der Text des Gruppen-Hooks.

export interface ApiDeps {
  projects(): Promise<ProjectInfo[]>
  project(groupId: string): Promise<ProjectInfo | null>
  /** Projektordner; null = Gruppe gibt es nicht. */
  folder(groupId: string): string | null
  tabs(): TabInfo[]
  openTerminal(opts: { groupId: string | null; command: string; name: string }): void
  confirm(opts: { message: string; detail: string; ok: string }): Promise<boolean>
  openExternal(url: string): void
  /** Ordner wählen lassen, Datei ohne Überschreiben ablegen, im Finder zeigen; null = abgebrochen. */
  saveFile(opts: { name: string; data: Buffer; start: string | null }): Promise<string | null>
}

export interface PluginData {
  settings(): PluginSettings
  storageGet(key: string): unknown
  storageSet(key: string, value: unknown): void
  secretGet(key: string): Promise<string | null>
  secretSet(key: string, value: string | null): Promise<void>
}

const text = (v: unknown, name: string, max = 500): string => {
  if (typeof v !== 'string' || !v || v.length > max || v.includes('\0')) throw new Error(`invalid ${name}`)
  return v
}
const obj = (v: unknown): Record<string, unknown> =>
  typeof v === 'object' && v !== null ? (v as Record<string, unknown>) : {}

const MAX_OUTPUT = 16 * 1024 * 1024
const MAX_SAVE = 64 * 1024 * 1024

/** Dateiname ohne Ordner, nicht versteckt, ohne Steuer- und Pfadzeichen. */
export function safeFileName(v: unknown): string {
  const name = text(v, 'name', 160).trim()
  if (!name || name.startsWith('.') || /[/\\:\p{Cc}]/u.test(name)) throw new Error('invalid name')
  // Windows: `NUL`, `a?.csv` oder `bericht.` ließen sich nicht anlegen oder hießen danach anders.
  if (process.platform === 'win32' && winNameProblem(name)) throw new Error('invalid name')
  return name
}

/** Programm mit festen Argumenten, ohne Shell und ohne Rückfragen (stdin endet nach `input`). */
export async function execCommand(
  command: string,
  args: string[],
  opts: { cwd: string; timeoutMs: number; input: string },
): Promise<ExecResult> {
  const env: NodeJS.ProcessEnv = { ...withPath(await loginPath()) }
  for (const k of Object.keys(env)) if (/^(ELECTRON_|VITE_|STELLWERK_)/.test(k)) delete env[k]
  return new Promise((resolve) => {
    const out: Buffer[] = []
    const err: Buffer[] = []
    let size = 0
    let killed = false
    let done = false
    const finish = (code: number | null, extra = ''): void => {
      if (done) return
      done = true
      clearTimeout(timer)
      resolve({
        code: killed ? null : code,
        stdout: Buffer.concat(out).toString('utf8'),
        stderr: Buffer.concat(err).toString('utf8') + extra,
      })
    }
    const kill = (): void => {
      killed = true
      // Baum beenden: unter Windows läuft ein `.cmd`-Werkzeug (npm, gh-Erweiterungen) als Kind von cmd.exe.
      killTree(child, 'SIGKILL')
    }
    // `spawnPiped` startet auch `.cmd`/`.bat` (ohne Shell fände Node sie unter Windows nicht).
    const child = spawnPiped(command, args, { cwd: opts.cwd, env })
    const timer = setTimeout(kill, opts.timeoutMs)
    const collect =
      (into: Buffer[]) =>
      (d: Buffer): void => {
        size += d.length
        if (size > MAX_OUTPUT) kill()
        else into.push(d)
      }
    child.stdout.on('data', collect(out))
    child.stderr.on('data', collect(err))
    child.on('error', (e) => finish(null, e.message))
    child.on('close', (code) => finish(code))
    child.stdin.on('error', () => undefined)
    child.stdin.end(opts.input)
  })
}

/**
 * Befehlszeile für ein Terminal aus Programm und Argumenten eines Plugins. Jedes Argument wird für die Shell der Tabs
 * gequotet (POSIX bzw. PowerShell, dort mit `&` vor einem gequoteten Programm) und verliert Steuerzeichen: es kann
 * keinen zweiten Befehl einschleusen. Windows: ist das Programm keine `.exe` (also `.cmd`/`.bat` oder unbekannt),
 * liest cmd.exe die Argumente ein zweites Mal – solche mit `& | < > ^ % " !` werden abgelehnt.
 */
export function terminalCommand(
  parts: readonly unknown[],
  platform: string = process.platform,
  find: (program: string) => string | null = (program) => findProgram(program, { platform }),
): string {
  const [program, ...args] = parts.map((a) => String(a).replace(/\p{Cc}/gu, ' '))
  if (!program) throw new Error('invalid command')
  if (platform === 'win32') {
    // PowerShell 5.1 lässt leere Argumente weg; die folgenden rückten dann eins nach vorn.
    if (args.includes('')) throw new Error('invalid command')
    const plain = /\.(exe|com)$/i.test(find(program) ?? '')
    if (!plain && !args.every(cmdSafe)) throw new Error('invalid command')
  }
  return commandLine(program, args, platform)
}

export function createApi(
  granted: readonly string[],
  deps: ApiDeps,
  data: PluginData,
): (method: string, args: unknown[]) => Promise<unknown> {
  const need = (permission: string): void => {
    if (!granted.includes(permission)) throw new Error(t('plugins:errors.permission', { permission }))
  }
  const methods: Record<string, (...args: unknown[]) => unknown> = {
    'projects.get': (id) => {
      need('project:read')
      return deps.project(text(id, 'groupId'))
    },
    'projects.list': () => {
      need('project:read')
      return deps.projects()
    },
    'tabs.list': () => {
      need('tabs:read')
      return deps.tabs()
    },
    exec: (command, args, options) => {
      const cmd = text(command, 'command', 60)
      need(`exec:${cmd}`)
      if (!Array.isArray(args) || args.length > 200) throw new Error('invalid args')
      const o = obj(options)
      let cwd = homedir()
      if (o.groupId !== undefined && o.groupId !== null) {
        need('project:read')
        const folder = deps.folder(text(o.groupId, 'groupId'))
        if (!folder) throw new Error(t('app:errors.groupGone'))
        cwd = folder
      }
      const ms = typeof o.timeoutMs === 'number' ? o.timeoutMs : 20_000
      return execCommand(cmd, args.map(String), {
        cwd,
        timeoutMs: Math.min(120_000, Math.max(500, ms)),
        input: typeof o.input === 'string' ? o.input : '',
      })
    },
    'ui.openTerminal': (options) => {
      need('terminal:create')
      const o = obj(options)
      if (!Array.isArray(o.command) || !o.command.length) throw new Error('invalid command')
      const command = terminalCommand(o.command)
      const groupId = typeof o.groupId === 'string' && deps.folder(o.groupId) ? o.groupId : null
      deps.openTerminal({ groupId, command, name: typeof o.name === 'string' ? o.name.slice(0, 80) : '' })
    },
    'ui.confirm': (options) => {
      const o = obj(options)
      return deps.confirm({
        message: text(o.message, 'message'),
        detail: typeof o.detail === 'string' ? o.detail.slice(0, 1000) : '',
        ok: text(o.ok, 'ok', 60),
      })
    },
    'ui.openExternal': (url) => {
      const u = text(url, 'url', 2000)
      if (!/^https:\/\//.test(u)) throw new Error('only https links')
      deps.openExternal(u)
    },
    'ui.saveFile': (options) => {
      const o = obj(options)
      const name = safeFileName(o.name)
      if (typeof o.data !== 'string') throw new Error('invalid data')
      const bytes = o.encoding === 'base64' ? Buffer.from(o.data, 'base64') : Buffer.from(o.data, 'utf8')
      if (bytes.length > MAX_SAVE) throw new Error('file too large')
      const start =
        typeof o.groupId === 'string' && granted.includes('project:read') ? deps.folder(o.groupId) : null
      return deps.saveFile({ name, data: bytes, start })
    },
    'settings.get': () => data.settings(),
    'storage.get': (key) => data.storageGet(text(key, 'key', 200)) ?? null,
    'storage.set': (key, value) => data.storageSet(text(key, 'key', 200), value),
    'secrets.get': (key) => {
      need('secrets')
      return data.secretGet(text(key, 'key', 200))
    },
    'secrets.set': (key, value) => {
      need('secrets')
      return data.secretSet(text(key, 'key', 200), value === null ? null : text(value, 'value', 20_000))
    },
  }
  return async (method, args) => {
    if (!Object.hasOwn(methods, method)) throw new Error(`unknown call ${method}`)
    return methods[method](...args)
  }
}
