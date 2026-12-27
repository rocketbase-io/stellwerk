// Programme finden und starten, so dass es auch unter Windows geht. Dort gilt:
// - Node hängt nur `.exe`/`.com` an: `npm`, `mvn`, `gradle` und alles unter `node_modules/.bin` sind `.cmd`/`.bat`
//   und wären ohne Endung ENOENT, mit Endung ohne Shell EINVAL. Solche Dateien laufen hier über `cmd.exe`, mit
//   Argumenten, die cmd nicht als Befehle lesen kann.
// - Ohne `windowsHide` öffnet jede Konsolenanwendung aus einer App ohne Konsole ein Fenster.
// - Signale gibt es nicht: `kill` beendet hart und nur den einen Prozess. Kinder beendet `taskkill /T`.
import {
  execFile,
  spawn,
  type ChildProcess,
  type ChildProcessWithoutNullStreams,
  type SpawnOptions,
} from 'node:child_process'
import { existsSync } from 'node:fs'
import { join, posix, win32 } from 'node:path'

const WIN_EXTS = ['.exe', '.cmd', '.bat', '.com']

export interface FindOptions {
  /** PATH, in dem gesucht wird (Standard: der des Prozesses). */
  path?: string
  /** Weitere Ordner, nach PATH durchsucht. */
  extra?: string[]
  platform?: string
  exists?: (file: string) => boolean
}

/** Datei mit der Endung, die das System ausführt: unter Windows `.exe`, `.cmd`, `.bat`, `.com`, sonst der Name selbst. */
export function withExt(file: string, o: Pick<FindOptions, 'platform' | 'exists'> = {}): string | null {
  const exists = o.exists ?? existsSync
  if ((o.platform ?? process.platform) !== 'win32') return exists(file) ? file : null
  // Mit bekannter Endung genau diese Datei; sonst nie die ohne Endung (unter node_modules/.bin ein Shell-Skript).
  if (WIN_EXTS.some((e) => file.toLowerCase().endsWith(e))) return exists(file) ? file : null
  for (const ext of WIN_EXTS) if (exists(file + ext)) return file + ext
  return null
}

/** Sucht ein Programm in PATH und `extra`. Ein Name mit Ordner wird nur an dieser Stelle gesucht. */
export function findProgram(name: string, o: FindOptions = {}): string | null {
  const platform = o.platform ?? process.platform
  const p = platform === 'win32' ? win32 : posix
  if (/[\\/]/.test(name)) return withExt(name, o)
  const dirs = [...(o.path ?? process.env.PATH ?? '').split(p.delimiter), ...(o.extra ?? [])]
  for (const dir of dirs) {
    if (!dir) continue
    const hit = withExt(p.join(dir, name), o)
    if (hit) return hit
  }
  return null
}

/** Name der ausführbaren Datei eines Programms, das überall gleich heißt (`java` → `java.exe`). */
export const exeName = (name: string, platform: string = process.platform): string =>
  platform === 'win32' ? `${name}.exe` : name

/** Ordner der Programme in einer virtuellen Umgebung von Python (`bin`, unter Windows `Scripts`). */
export const venvBin = (venv: string, platform: string = process.platform): string =>
  join(venv, platform === 'win32' ? 'Scripts' : 'bin')

/**
 * Umgebung des Prozesses mit diesem PATH. Unter Windows heißt die Variable meist `Path`; `{ ...process.env, PATH }`
 * ergäbe dort zwei Einträge, und welcher beim Kind ankommt, hängt an der Reihenfolge.
 */
export function withPath(
  path: string,
  base: NodeJS.ProcessEnv = process.env,
  platform: string = process.platform,
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...base }
  if (platform === 'win32') for (const k of Object.keys(env)) if (k.toUpperCase() === 'PATH') delete env[k]
  env.PATH = path
  return env
}

const isBatch = (file: string): boolean => /\.(cmd|bat)$/i.test(file)

// Zeichen, die cmd.exe auswertet.
const CMD_META = /([()\][%!^"`<>&|;, *?])/g

/** Ein Argument so, dass erst cmd.exe und dann das Programm genau diesen Text bekommt (Verfahren von cross-spawn). */
function cmdArg(arg: string, twice: boolean): string {
  let a = arg.replace(/(?=(\\+?)?)\1"/g, '$1$1\\"').replace(/(?=(\\+?)?)\1$/, '$1$1')
  a = `"${a}"`.replace(CMD_META, '^$1')
  // Die Starter unter node_modules/.bin rufen ihrerseits cmd auf und lesen die Zeile ein zweites Mal.
  return twice ? a.replace(CMD_META, '^$1') : a
}

/** Aufruf einer `.cmd`/`.bat` über cmd.exe: `[Programm, Argumente]` für `spawn` mit `windowsVerbatimArguments`. */
export function batchCommand(file: string, args: string[], comspec = 'cmd.exe'): [string, string[]] {
  const twice = /node_modules[\\/]\.bin[\\/][^\\/]+\.cmd$/i.test(file)
  const line = [win32.normalize(file).replace(CMD_META, '^$1'), ...args.map((a) => cmdArg(a, twice))].join(
    ' ',
  )
  return [comspec, ['/d', '/s', '/c', `"${line}"`]]
}

/**
 * Wie `spawn`, aber ohne Konsolenfenster und auch für `.cmd`/`.bat`. `file` am besten schon aufgelöst
 * (`findProgram`); ein bloßer Name wird unter Windows in PATH (`env.PATH`, sonst dem des Prozesses) gesucht, damit
 * `npm` zu `npm.cmd` wird. Nie `shell: true` ergänzen: die Argumente sind hier schon für cmd geschützt.
 */
export function spawnProgram(file: string, args: string[], opts: SpawnOptions = {}): ChildProcess {
  const o: SpawnOptions = { windowsHide: true, ...opts }
  if (process.platform !== 'win32') return spawn(file, args, o)
  const env = opts.env ?? process.env
  const path = env.PATH ?? env.Path ?? process.env.PATH
  const found = findProgram(file, { path }) ?? file
  if (!isBatch(found)) return spawn(found, args, o)
  const [cmd, cmdArgs] = batchCommand(found, args, process.env.ComSpec || 'cmd.exe')
  return spawn(cmd, cmdArgs, { ...o, windowsVerbatimArguments: true })
}

/** `spawnProgram` mit drei Pipes (für Aufrufer, die stdin/stdout/stderr ohne Prüfung auf null benutzen). */
export const spawnPiped = (
  file: string,
  args: string[],
  opts: Omit<SpawnOptions, 'stdio'> = {},
): ChildProcessWithoutNullStreams =>
  spawnProgram(file, args, { ...opts, stdio: ['pipe', 'pipe', 'pipe'] }) as ChildProcessWithoutNullStreams

export interface RunResult {
  code: number | null
  stdout: string
  stderr: string
}

/** Führt ein Programm aus und sammelt die Ausgabe; `code` ist null bei Startfehler oder Zeitüberschreitung. */
export function runProgram(
  file: string,
  args: string[],
  opts: { cwd?: string; env?: NodeJS.ProcessEnv; timeoutMs?: number; input?: string; maxBytes?: number } = {},
): Promise<RunResult> {
  return new Promise((resolve) => {
    let child: ChildProcessWithoutNullStreams
    try {
      child = spawnPiped(file, args, { cwd: opts.cwd, env: opts.env })
    } catch (e) {
      resolve({ code: null, stdout: '', stderr: e instanceof Error ? e.message : String(e) })
      return
    }
    const max = opts.maxBytes ?? 16 * 1024 * 1024
    const out: Buffer[] = []
    const err: Buffer[] = []
    let size = 0
    let done = false
    const finish = (code: number | null, extra = ''): void => {
      if (done) return
      done = true
      clearTimeout(timer)
      resolve({
        code,
        stdout: Buffer.concat(out).toString('utf8'),
        stderr: Buffer.concat(err).toString('utf8') + extra,
      })
    }
    const stop = (): void => {
      killTree(child)
      finish(null)
    }
    const timer = setTimeout(stop, opts.timeoutMs ?? 20_000)
    const collect =
      (into: Buffer[]) =>
      (d: Buffer): void => {
        size += d.length
        if (size > max) stop()
        else into.push(d)
      }
    child.stdout.on('data', collect(out))
    child.stderr.on('data', collect(err))
    child.on('error', (e) => finish(null, e.message))
    child.on('close', (code) => finish(code))
    child.stdin.on('error', () => undefined)
    child.stdin.end(opts.input ?? '')
  })
}

/**
 * Beendet einen Prozess. Windows: samt allen Kindern und immer hart (`taskkill /T /F`) – ein Start über cmd.exe oder
 * PowerShell ließe sonst das eigentliche Programm laufen. Sonst das Signal an den Prozess.
 */
export function killTree(target: ChildProcess | number, signal: NodeJS.Signals = 'SIGTERM'): void {
  const pid = typeof target === 'number' ? target : target.pid
  if (!pid) return
  if (process.platform === 'win32') {
    execFile('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true }, () => undefined)
    return
  }
  try {
    if (typeof target === 'number') process.kill(pid, signal)
    else target.kill(signal)
  } catch {
    // schon beendet
  }
}
