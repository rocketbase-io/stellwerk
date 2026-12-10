import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { claudeDir } from './paths'
import { isObj, num, parseJson, type Obj } from './util'
import type { LimitInfo } from '@shared/types'

// Claude Code ruft einen `statusLine`-Befehl nach jeder Antwort auf und gibt ihm u. a. `rate_limits`
// auf stdin (dokumentiert: https://code.claude.com/docs/en/statusline). Unser kleines Skript legt
// diese Daten für pitstop ab und reicht sie an eine schon vorhandene Statusline weiter.

export const SCRIPT_NAME = 'statusline.sh'
export const LIMITS_NAME = 'statusline.json'
/** Befehl der Statusline, die vor pitstop eingetragen war (wird weiter aufgerufen). */
const NEXT_NAME = 'statusline-next.sh'
/** Ursprünglicher `statusLine`-Eintrag, um ihn beim Abschalten zurückzuschreiben. */
const BACKUP_NAME = 'statusline-backup.json'
const MARKER = 'pitstop-statusline'

export const SCRIPT = `#!/bin/sh
# ${MARKER}: gibt die Statusline-Daten von Claude Code an pitstop weiter.
dir=$(dirname "$0")
input=$(cat)
tmp="$dir/${LIMITS_NAME}.$$"
printf '%s' "$input" > "$tmp" && mv -f "$tmp" "$dir/${LIMITS_NAME}"
if [ -s "$dir/${NEXT_NAME}" ]; then
  printf '%s' "$input" | /bin/sh "$dir/${NEXT_NAME}"
fi
`

const shQuote = (s: string): string => `'${s.replace(/'/g, `'\\''`)}'`
const settingsFile = (): string => join(claudeDir(), 'settings.json')
const isOurs = (sl: unknown): boolean =>
  isObj(sl) &&
  typeof sl.command === 'string' &&
  sl.command.includes(SCRIPT_NAME) &&
  sl.command.includes('pitstop')

async function readSettings(): Promise<Obj | null | 'invalid'> {
  let text: string
  try {
    text = await readFile(settingsFile(), 'utf8')
  } catch {
    return null // gibt es noch nicht
  }
  const data = parseJson(text)
  return isObj(data) ? data : 'invalid'
}

async function writeAtomic(file: string, content: string): Promise<void> {
  await mkdir(dirname(file), { recursive: true })
  const tmp = `${file}.pitstop-tmp`
  await writeFile(tmp, content)
  await rename(tmp, file)
}

/** Skript ablegen und in Claudes `settings.json` eintragen. Eine fremde Statusline wird verkettet. */
export async function installStatusLine(dir: string): Promise<void> {
  const script = join(dir, SCRIPT_NAME)
  await mkdir(dir, { recursive: true })
  await writeFile(script, SCRIPT, { mode: 0o755 })

  const settings = await readSettings()
  if (settings === 'invalid') return // nicht lesbar → lieber nichts anfassen
  const data: Obj = settings ?? {}
  const current = data.statusLine
  const command = `/bin/sh ${shQuote(script)}`
  if (isOurs(current) && (current as Obj).command === command) return

  let base: Obj = { type: 'command' }
  if (isObj(current) && !isOurs(current)) {
    // Vorhandene Statusline merken und hinter unserem Skript weiter aufrufen.
    await writeFile(join(dir, BACKUP_NAME), JSON.stringify(current, null, 2))
    await writeFile(join(dir, NEXT_NAME), typeof current.command === 'string' ? `${current.command}\n` : '')
    base = { ...current }
  } else if (isObj(current)) {
    base = { ...current }
  }
  data.statusLine = { ...base, type: 'command', command }
  await writeAtomic(settingsFile(), `${JSON.stringify(data, null, 2)}\n`)
}

/** Unseren Eintrag entfernen und eine vorherige Statusline wiederherstellen. */
export async function uninstallStatusLine(dir: string): Promise<void> {
  const settings = await readSettings()
  if (!settings || settings === 'invalid' || !isOurs(settings.statusLine)) return
  const backup = parseJson(await readFile(join(dir, BACKUP_NAME), 'utf8').catch(() => ''))
  if (isObj(backup)) settings.statusLine = backup
  else delete settings.statusLine
  await writeAtomic(settingsFile(), `${JSON.stringify(settings, null, 2)}\n`)
  await Promise.all([BACKUP_NAME, NEXT_NAME, LIMITS_NAME].map((f) => rm(join(dir, f), { force: true })))
}

function parseWindow(v: unknown): LimitInfo | null {
  if (!isObj(v)) return null
  const utilization = num(v.used_percentage)
  const resets = num(v.resets_at)
  if (utilization === null && resets === null) return null
  return { utilization, resetsAt: resets === null ? null : resets * 1000 }
}

export interface LiveLimits {
  fiveHour: LimitInfo | null
  sevenDay: LimitInfo | null
}

/** `rate_limits` aus den Statusline-Daten; null, wenn keine enthalten sind. */
export function parseStatusLineLimits(data: unknown): LiveLimits | null {
  if (!isObj(data) || !isObj(data.rate_limits)) return null
  const rl = data.rate_limits
  const fiveHour = parseWindow(rl.five_hour)
  const sevenDay = parseWindow(rl.seven_day)
  if (!fiveHour && !sevenDay) return null
  return { fiveHour, sevenDay }
}

export const liveLimitsFile = (dir: string): string => join(dir, LIMITS_NAME)
