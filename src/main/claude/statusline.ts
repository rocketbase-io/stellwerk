import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join, posix, win32 } from 'node:path'
import { psCommand, shQuote, updateSettings } from './settings'
import { isObj, num, parseJson, type Obj } from './util'
import type { LimitInfo } from '@shared/types'

// Claude Code ruft einen `statusLine`-Befehl nach jeder Antwort auf und gibt ihm u. a. `rate_limits`
// auf stdin (dokumentiert: https://code.claude.com/docs/en/statusline). Unser kleines Skript legt
// diese Daten für stellwerk ab und reicht sie an eine schon vorhandene Statusline weiter.

export const SCRIPT_NAME = 'statusline.sh'
/** Windows: dort gibt es `/bin/sh` nur mit Git Bash, PowerShell dagegen immer. */
export const SCRIPT_NAME_PS = 'statusline.ps1'
export const LIMITS_NAME = 'statusline.json'
/** Befehl der Statusline, die vor stellwerk eingetragen war (wird weiter aufgerufen). */
const NEXT_NAME = 'statusline-next.sh'
/** Derselbe Befehl als PowerShell-Skript, für Windows ohne Git Bash. */
const NEXT_NAME_PS = 'statusline-next.ps1'
/** Ursprünglicher `statusLine`-Eintrag, um ihn beim Abschalten zurückzuschreiben. */
const BACKUP_NAME = 'statusline-backup.json'
const MARKER = 'stellwerk-statusline'

export const SCRIPT = `#!/bin/sh
# ${MARKER}: gibt die Statusline-Daten von Claude Code an stellwerk weiter.
dir=$(dirname "$0")
input=$(cat)
tmp="$dir/${LIMITS_NAME}.$$"
printf '%s' "$input" > "$tmp" && mv -f "$tmp" "$dir/${LIMITS_NAME}"
if [ -s "$dir/${NEXT_NAME}" ]; then
  printf '%s' "$input" | /bin/sh "$dir/${NEXT_NAME}"
fi
`

/** Mit dieser Variable in der Umgebung nennt das PowerShell-Skript Fehler und den gewählten Weg auf stderr (Tests). */
// Wert `no-bash`: Git Bash übergehen (Test des Wegs über PowerShell auf einem Rechner, der Git hat).
export const DEBUG_ENV = 'STELLWERK_STATUSLINE_DEBUG'

/**
 * Dasselbe für Windows PowerShell 5.1 (nur ASCII, siehe `HOOK_SCRIPT_PS`). Die Daten gehen als Bytes durch – Claude
 * schickt UTF-8, und so kommt es ohne BOM in der Datei und unverändert bei der fremden Statusline an.
 * Die fremde Statusline läuft in der Shell, die Claude Code für sie genommen hätte: Git Bash, wenn es installiert ist
 * (CLAUDE_CODE_GIT_BASH_PATH, sonst neben git), andernfalls PowerShell. Für die hat der Nutzer sie geschrieben.
 * Nur .NET und fest eingebaute Befehle, keine aus Modulen (`Join-Path`, `New-Object`, `Select-Object` …): startet
 * Claude aus PowerShell 7, erbt Windows PowerShell dessen `PSModulePath` und lädt diese Module unter Umständen nicht.
 */
export const SCRIPT_PS = `# ${MARKER}: gibt die Statusline-Daten von Claude Code an stellwerk weiter.
function Note($e) {
  if ($env:${DEBUG_ENV}) { [Console]::Error.WriteLine('${MARKER}: ' + [string]$e) }
}
$dir = $PSScriptRoot
$bytes = [byte[]]@()
try {
  $ms = [IO.MemoryStream]::new()
  [Console]::OpenStandardInput().CopyTo($ms)
  $bytes = $ms.ToArray()
  $file = [IO.Path]::Combine($dir, '${LIMITS_NAME}')
  $tmp = $file + '.' + $PID
  [IO.File]::WriteAllBytes($tmp, $bytes)
  try {
    if ([IO.File]::Exists($file)) { [IO.File]::Replace($tmp, $file, [NullString]::Value) }
    else { [IO.File]::Move($tmp, $file) }
  } catch {
    Note $_
    if ([IO.File]::Exists($tmp)) { [IO.File]::Delete($tmp) }
  }
} catch { Note $_ }
try {
  $next = [IO.Path]::Combine($dir, '${NEXT_NAME}')
  if ([IO.File]::Exists($next) -and [IO.FileInfo]::new($next).Length -gt 0) {
    $cands = @($env:CLAUDE_CODE_GIT_BASH_PATH)
    $git = @(Get-Command git.exe -CommandType Application -ErrorAction SilentlyContinue)[0]
    if ($git) {
      $up = [IO.Path]::GetDirectoryName([IO.Path]::GetDirectoryName($git.Path))
      if ($up) {
        $cands += [IO.Path]::Combine($up, 'bin\\bash.exe')
        $top = [IO.Path]::GetDirectoryName($up)
        if ($top) { $cands += [IO.Path]::Combine($top, 'bin\\bash.exe') }
      }
    }
    if ($env:ProgramFiles) { $cands += [IO.Path]::Combine($env:ProgramFiles, 'Git\\bin\\bash.exe') }
    if ($env:LOCALAPPDATA) { $cands += [IO.Path]::Combine($env:LOCALAPPDATA, 'Programs\\Git\\bin\\bash.exe') }
    $bash = $null
    foreach ($c in $cands) { if ($c -and [IO.File]::Exists($c)) { $bash = $c; break } }
    if ($env:${DEBUG_ENV} -eq 'no-bash') { $bash = $null }
    $psi = [Diagnostics.ProcessStartInfo]::new()
    if ($bash) {
      $psi.FileName = $bash
      $psi.Arguments = '"' + $next.Replace('\\', '/') + '"'
    } else {
      $psi.FileName = 'powershell.exe'
      $psi.Arguments = '-NoProfile -NonInteractive -ExecutionPolicy Bypass -File "' + [IO.Path]::Combine($dir, '${NEXT_NAME_PS}') + '"'
    }
    Note ('next: ' + $psi.FileName)
    $psi.UseShellExecute = $false
    $psi.CreateNoWindow = $true
    $psi.RedirectStandardInput = $true
    $psi.RedirectStandardOutput = $true
    $p = [Diagnostics.Process]::Start($psi)
    $p.StandardInput.BaseStream.Write($bytes, 0, $bytes.Length)
    $p.StandardInput.Close()
    $p.StandardOutput.BaseStream.CopyTo([Console]::OpenStandardOutput())
    $p.WaitForExit()
  }
} catch { Note $_ }
exit 0
`

/** Befehl für `settings.json`; null, wenn sich der Pfad unter Windows nicht sicher schreiben lässt. */
export function statusLineCommand(dir: string, platform: string = process.platform): string | null {
  // Pfad in der Schreibweise des Systems, für das der Befehl gilt – nicht des Systems, auf dem gerade gerechnet wird.
  return platform === 'win32'
    ? psCommand(win32.join(dir, SCRIPT_NAME_PS))
    : `/bin/sh ${shQuote(posix.join(dir, SCRIPT_NAME))}`
}

// Beide Formen des Skripts: ein Wechsel ersetzt den alten Eintrag.
const isOurs = (sl: unknown): boolean =>
  isObj(sl) &&
  typeof sl.command === 'string' &&
  (sl.command.includes(SCRIPT_NAME) || sl.command.includes(SCRIPT_NAME_PS)) &&
  // „pitstop“: Eintrag aus der Zeit vor der Umbenennung, wird beim Start ersetzt.
  (sl.command.includes('stellwerk') || sl.command.includes('pitstop'))

/** Skript ablegen und in Claudes `settings.json` eintragen. Eine fremde Statusline wird verkettet. */
export async function installStatusLine(dir: string, platform: string = process.platform): Promise<void> {
  const win = platform === 'win32'
  const command = statusLineCommand(dir, platform)
  if (!command) {
    console.error('[stellwerk] Statusline: Pfad lässt sich nicht als Befehl schreiben', dir)
    await uninstallStatusLine(dir)
    return
  }
  await mkdir(dir, { recursive: true })
  if (win) await writeFile(join(dir, SCRIPT_NAME_PS), SCRIPT_PS)
  else await writeFile(join(dir, SCRIPT_NAME), SCRIPT, { mode: 0o755 })

  await updateSettings(async (data) => {
    const current = data.statusLine
    if (isOurs(current) && (current as Obj).command === command) return false
    let base: Obj = { type: 'command' }
    if (isObj(current) && !isOurs(current)) {
      // Vorhandene Statusline merken und hinter unserem Skript weiter aufrufen.
      await writeFile(join(dir, BACKUP_NAME), JSON.stringify(current, null, 2))
      const next = typeof current.command === 'string' ? `${current.command}\n` : ''
      await writeFile(join(dir, NEXT_NAME), next)
      // Mit BOM: Windows PowerShell läse Umlaute im Befehl sonst in der Codepage des Systems.
      if (win) await writeFile(join(dir, NEXT_NAME_PS), next && `\ufeff${next}`)
      base = { ...current }
    } else if (isObj(current)) {
      base = { ...current }
    }
    data.statusLine = { ...base, type: 'command', command }
    return true
  })
}

/** Unseren Eintrag entfernen und eine vorherige Statusline wiederherstellen. */
export async function uninstallStatusLine(dir: string): Promise<void> {
  let removed = false
  await updateSettings(async (data) => {
    if (!isOurs(data.statusLine)) return false
    const backup = parseJson(await readFile(join(dir, BACKUP_NAME), 'utf8').catch(() => ''))
    if (isObj(backup)) data.statusLine = backup
    else delete data.statusLine
    removed = true
    return true
  })
  if (removed) {
    await Promise.all(
      [BACKUP_NAME, NEXT_NAME, NEXT_NAME_PS, LIMITS_NAME].map((f) => rm(join(dir, f), { force: true })),
    )
  }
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
