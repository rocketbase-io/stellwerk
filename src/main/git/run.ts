import { spawn, type ChildProcess } from 'node:child_process'
import { t } from '@shared/i18n'
import { userShell } from '../pty/env'

export interface GitOut {
  ok: boolean
  stdout: string
  stderr: string
  /** Exit-Code; null bei Timeout/Startfehler. */
  code: number | null
}

let pathPromise: Promise<string> | null = null

const MARK = '__STELLWERK_PATH__'

/** PATH zwischen den Marken; die Startdateien der Shell schreiben oft selbst etwas (nvm, Begrüßung). */
export function pathFrom(output: string): string | null {
  const m = new RegExp(`${MARK}(.*?)${MARK}`, 's').exec(output)
  return m?.[1].trim() || null
}

/** `detached`: ohne Terminal – eine interaktive Shell hielte sonst an, sobald sie es übernehmen will. */
function askShell(args: string[], timeout: number): Promise<string | null> {
  return new Promise((resolve) => {
    const child = spawn(userShell(), [...args, `printf '${MARK}%s${MARK}' "$PATH"`], {
      detached: true,
      stdio: ['ignore', 'pipe', 'ignore'],
    })
    let out = ''
    const timer = setTimeout(() => {
      child.kill('SIGKILL')
      resolve(null)
    }, timeout)
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (d: string) => (out += d))
    child.on('error', () => (clearTimeout(timer), resolve(null)))
    child.on('close', () => (clearTimeout(timer), resolve(pathFrom(out))))
  })
}

/**
 * PATH wie im Terminal. Aus dem Finder gestartet kennt die App nur /usr/bin usw. – Hooks (husky, lint-staged) und
 * Sprachserver brauchen aber node/npm. Interaktiv, weil nvm, mise & Co. meist in der .zshrc stehen; klappt das nicht
 * rechtzeitig, reicht die Login-Shell ohne sie.
 */
export function loginPath(): Promise<string> {
  pathPromise ??= (async () => {
    const fallback = process.env.PATH ?? '/usr/bin:/bin:/usr/sbin:/sbin'
    if (process.platform === 'win32') return fallback
    return (await askShell(['-l', '-i', '-c'], 10_000)) ?? (await askShell(['-l', '-c'], 5000)) ?? fallback
  })()
  return pathPromise
}

/**
 * Setzt PATH in einer Kopie der Umgebung. Unter Windows heißt die Variable meist `Path`: in `process.env` zählt die
 * Schreibweise nicht, in einer Kopie schon – ein zusätzliches `PATH` ergäbe zwei Einträge, und welcher gilt, hinge an
 * der Reihenfolge.
 */
export function setPath(env: NodeJS.ProcessEnv, value: string, platform: string = process.platform): void {
  if (platform === 'win32') for (const k of Object.keys(env)) if (k.toUpperCase() === 'PATH') delete env[k]
  env.PATH = value
}

async function gitEnv(): Promise<NodeJS.ProcessEnv> {
  const env: NodeJS.ProcessEnv = { ...process.env }
  setPath(env, await loginPath())
  for (const k of Object.keys(env)) if (/^(ELECTRON_|VITE_)/.test(k)) delete env[k]
  // Nie interaktiv nachfragen: fehlt ein Passwort, soll git mit Fehler enden statt zu hängen.
  env.GIT_TERMINAL_PROMPT = '0'
  env.GIT_OPTIONAL_LOCKS = '0'
  // Meldungen von git auf Englisch (Ausgaben wie „ahead 2“ werden ausgewertet), Zeichensatz bleibt UTF-8.
  delete env.LC_ALL
  env.LC_MESSAGES = 'C'
  return env
}

interface RawOut {
  code: number | null
  stdout: Buffer
  stderr: Buffer
  overflow: boolean
}

/**
 * Startet git mit festen Argumenten (keine Shell). `detached`: eigene Session ohne Terminal – ssh kann dann
 * nicht nach einer Passphrase fragen und hängen.
 */
async function spawnGit(
  cwd: string,
  args: string[],
  opts: { timeoutMs?: number; input?: string; maxBytes?: number },
): Promise<RawOut> {
  const env = await gitEnv()
  const max = opts.maxBytes ?? 32 * 1024 * 1024
  return new Promise((resolve) => {
    let child: ChildProcess
    try {
      // Windows: `detached` nähme git die Konsole, und jedes Programm, das git startet (ssh, Hooks), öffnete ein
      // eigenes Fenster. Dort genügt die versteckte Konsole; ein Terminal zum Nachfragen gibt es ohnehin nicht.
      const detached = process.platform !== 'win32'
      child = spawn('git', args, { cwd, env, detached, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] })
    } catch {
      resolve({ code: null, stdout: Buffer.alloc(0), stderr: Buffer.alloc(0), overflow: false })
      return
    }
    const out: Buffer[] = []
    const err: Buffer[] = []
    let size = 0
    let overflow = false
    let done = false
    const finish = (code: number | null): void => {
      if (done) return
      done = true
      clearTimeout(timer)
      resolve({ code, stdout: Buffer.concat(out), stderr: Buffer.concat(err), overflow })
    }
    const timer = setTimeout(() => {
      child.kill('SIGTERM')
      finish(null)
    }, opts.timeoutMs ?? 20_000)
    child.stdout?.on('data', (d: Buffer) => {
      size += d.length
      if (size > max) {
        overflow = true
        child.kill('SIGTERM')
        finish(null)
        return
      }
      out.push(d)
    })
    child.stderr?.on('data', (d: Buffer) => {
      if (err.reduce((n, b) => n + b.length, 0) < 64 * 1024) err.push(d)
    })
    child.on('error', () => finish(null))
    child.on('close', (code) => finish(code))
    child.stdin?.on('error', () => undefined)
    child.stdin?.end(opts.input ?? '')
  })
}

export async function git(
  cwd: string,
  args: string[],
  opts: { timeoutMs?: number; input?: string; maxBytes?: number } = {},
): Promise<GitOut> {
  const r = await spawnGit(cwd, args, opts)
  return {
    ok: r.code === 0,
    stdout: r.stdout.toString('utf8'),
    stderr: r.stderr.toString('utf8'),
    code: r.code,
  }
}

/** Wie `git`, liefert aber Bytes (für Datei-Inhalte, Binärerkennung); null bei Fehler oder zu groß. */
export async function gitBuffer(cwd: string, args: string[], maxBytes: number): Promise<Buffer | null> {
  const r = await spawnGit(cwd, args, { maxBytes })
  return r.code === 0 && !r.overflow ? r.stdout : null
}

/** Wie `gitBuffer`, sagt aber, ob es an der Größe lag oder git scheiterte. */
export async function gitBytes(
  cwd: string,
  args: string[],
  opts: { maxBytes: number; timeoutMs?: number },
): Promise<{ ok: boolean; overflow: boolean; data: Buffer }> {
  const r = await spawnGit(cwd, args, opts)
  return { ok: r.code === 0 && !r.overflow, overflow: r.overflow, data: r.stdout }
}

/** Lesbare Fehlermeldung aus der Ausgabe von git (ohne Hinweis-Zeilen). */
export function errorText(r: GitOut, fallback: string): string {
  const text = `${r.stderr}\n${r.stdout}`
    .split('\n')
    .map((l) => l.trimEnd())
    .filter((l) => l && !/^hint:/.test(l))
    .join('\n')
    .trim()
  if (r.code === null && !text) return t('git:main.timeout', { text: fallback })
  return text ? text.slice(-1500) : fallback
}
