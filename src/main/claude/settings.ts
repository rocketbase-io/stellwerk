import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { toPosix } from '@shared/paths'
import { claudeDir } from './paths'
import { isObj, parseJson, type Obj } from './util'

// Claudes `settings.json` (dokumentiert). stellwerk trägt dort Statusline und Hooks ein.

export const settingsFile = (): string => join(claudeDir(), 'settings.json')

/** null = Datei fehlt, 'invalid' = nicht lesbar (dann nichts anfassen). */
async function readSettings(): Promise<Obj | null | 'invalid'> {
  let text: string
  try {
    text = await readFile(settingsFile(), 'utf8')
  } catch {
    return null
  }
  const data = parseJson(text)
  return isObj(data) ? data : 'invalid'
}

let tmpCounter = 0
async function writeSettings(data: Obj): Promise<void> {
  const file = settingsFile()
  await mkdir(dirname(file), { recursive: true })
  const tmp = `${file}.stellwerk-${process.pid}-${++tmpCounter}.tmp`
  await writeFile(tmp, `${JSON.stringify(data, null, 2)}\n`)
  await rename(tmp, file)
}

let queue: Promise<unknown> = Promise.resolve()

/**
 * Liest `settings.json`, lässt `fn` den Inhalt ändern und schreibt zurück, wenn `fn` true liefert.
 * Alle Änderungen laufen nacheinander, sonst überschreiben sich Statusline und Hook gegenseitig.
 * Eine unlesbare Datei wird nie angefasst (`fn` wird dann nicht aufgerufen).
 */
/** Liest `settings.json` für Anzeigen; null, wenn sie fehlt oder unlesbar ist. */
export async function loadSettings(): Promise<Obj | null> {
  const current = await readSettings()
  return current === 'invalid' ? null : current
}

/** Wie `updateSettings`, meldet aber, ob geschrieben wurde. */
export async function changeSettings(fn: (data: Obj) => boolean): Promise<boolean> {
  let written = false
  await updateSettings((data) => (written = fn(data)))
  return written
}

export function updateSettings(
  fn: (data: Obj, existed: boolean) => boolean | Promise<boolean>,
): Promise<void> {
  const run = queue.then(async () => {
    const current = await readSettings()
    if (current === 'invalid') return
    const data = current ?? {}
    if (await fn(data, current !== null)) await writeSettings(data)
  })
  queue = run.catch(() => undefined)
  return run
}

/** Quotet einen Wert für POSIX-Shells. */
export const shQuote = (s: string): string => `'${s.replace(/'/g, `'\\''`)}'`

// Windows: Claude Code führt Befehle aus `settings.json` in Git Bash aus, wenn es installiert ist, sonst in PowerShell
// (https://code.claude.com/docs/en/hooks, …/statusline). Ein Aufruf von powershell.exe mit dem Pfad in doppelten
// Anführungszeichen und `/` als Trenner liest sich in bash, PowerShell und cmd gleich – solange der Pfad nichts enthält,
// was eine davon innerhalb der Anführungszeichen auswertet (auch typografische: PowerShell nimmt sie als Anführungszeichen).
const PS_UNSAFE = /["$`%\u201c-\u201f\p{Cc}]/u

/** Aufruf eines PowerShell-Skripts für Claudes `settings.json`; null, wenn der Pfad sich nicht sicher schreiben lässt. */
export function psCommand(script: string, arg?: string): string | null {
  const path = toPosix(script)
  if (PS_UNSAFE.test(path)) return null
  // Bypass gilt nur für diesen Aufruf: mit der Voreinstellung des Systems (Restricted) liefe kein Skript.
  const base = `powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "${path}"`
  return arg ? `${base} ${arg}` : base
}
