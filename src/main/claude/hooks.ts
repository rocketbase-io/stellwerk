import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { psCommand, shQuote, updateSettings } from './settings'
import { isObj, type Obj } from './util'

// Gruppen-Hook: gibt Claude beim Session-Start und bei jedem Prompt den Kontext seiner Tab-Gruppe mit
// (Ausgabe von SessionStart/UserPromptSubmit-Hooks landet laut Doku als Kontext bei Claude).
// Den Tab erkennt das Skript an STELLWERK_TAB_ID, die stellwerk in jeder Tab-Shell setzt.
// STELLWERK_DATA_DIR sind die App-Daten der Instanz, zu der der Tab gehört: so bedient der eine eingetragene
// Hook die installierte App und den Dev-Modus.
// Bei Prompts gibt es den Text nur aus, wenn er sich seit dem letzten Mal geändert hat.

export const HOOK_SCRIPT_NAME = 'group-hook.sh'
/** Windows: dort gibt es `/bin/sh` nur mit Git Bash, PowerShell dagegen immer. */
export const HOOK_SCRIPT_NAME_PS = 'group-hook.ps1'
export const CONTEXT_DIR_NAME = 'group-context'
const EVENTS = { SessionStart: 'start', UserPromptSubmit: 'prompt' } as const

export const HOOK_SCRIPT = `#!/bin/sh
# stellwerk-group-hook: Kontext der Tab-Gruppe an Claude geben.
cat > /dev/null
[ -n "$STELLWERK_TAB_ID" ] || exit 0
dir="\${STELLWERK_DATA_DIR:-$(dirname "$0")}/${CONTEXT_DIR_NAME}"
ctx="$dir/$STELLWERK_TAB_ID.txt"
sent="$dir/$STELLWERK_TAB_ID.sent"
if [ ! -s "$ctx" ]; then
  rm -f "$sent"
  exit 0
fi
if [ "$1" = prompt ] && cmp -s "$ctx" "$sent"; then exit 0; fi
cat "$ctx"
cp "$ctx" "$sent"
exit 0
`

/**
 * Dasselbe für Windows PowerShell 5.1. Nur ASCII (ohne BOM läse PowerShell die Datei in der Codepage des Systems),
 * und der Text geht als Bytes durch: so bleibt er UTF-8, gleich welche Kodierung die Konsole hat. Nur .NET und fest
 * eingebaute Befehle, keine aus Modulen (`Join-Path`): startet Claude aus PowerShell 7, erbt Windows PowerShell dessen
 * `PSModulePath` und lädt sie unter Umständen nicht (siehe `statusline.ts`).
 */
export const HOOK_SCRIPT_PS = `# stellwerk-group-hook: Kontext der Tab-Gruppe an Claude geben.
param([string]$Mode = '')
try {
  if ([Console]::IsInputRedirected) { [void][Console]::In.ReadToEnd() }
  $tab = $env:STELLWERK_TAB_ID
  if (-not $tab) { exit 0 }
  $base = $env:STELLWERK_DATA_DIR
  if (-not $base) { $base = $PSScriptRoot }
  $dir = [IO.Path]::Combine($base, '${CONTEXT_DIR_NAME}')
  $ctx = [IO.Path]::Combine($dir, $tab + '.txt')
  $sent = [IO.Path]::Combine($dir, $tab + '.sent')
  $bytes = $null
  if ([IO.File]::Exists($ctx)) { $bytes = [IO.File]::ReadAllBytes($ctx) }
  if ($null -eq $bytes -or $bytes.Length -eq 0) {
    if ([IO.File]::Exists($sent)) { [IO.File]::Delete($sent) }
    exit 0
  }
  if ($Mode -eq 'prompt' -and [IO.File]::Exists($sent)) {
    $old = [IO.File]::ReadAllBytes($sent)
    if ([Convert]::ToBase64String($old) -eq [Convert]::ToBase64String($bytes)) { exit 0 }
  }
  $out = [Console]::OpenStandardOutput()
  $out.Write($bytes, 0, $bytes.Length)
  $out.Flush()
  [IO.File]::WriteAllBytes($sent, $bytes)
} catch { }
exit 0
`

/** Befehl für `settings.json`; null, wenn sich der Pfad unter Windows nicht sicher schreiben lässt. */
export function hookCommand(dir: string, arg: string, platform: string = process.platform): string | null {
  return platform === 'win32'
    ? psCommand(join(dir, HOOK_SCRIPT_NAME_PS), arg)
    : `/bin/sh ${shQuote(join(dir, HOOK_SCRIPT_NAME))} ${arg}`
}

// Beide Formen: ein Wechsel (anderes System mit denselben Einstellungen, ältere Version) ersetzt den alten Eintrag.
const isOurCommand = (c: unknown): boolean =>
  typeof c === 'string' && (c.includes(HOOK_SCRIPT_NAME) || c.includes(HOOK_SCRIPT_NAME_PS))

const isOurEntry = (e: unknown): boolean =>
  isObj(e) && Array.isArray(e.hooks) && e.hooks.some((h) => isObj(h) && isOurCommand(h.command))

/** Unsere Einträge aus `hooks` entfernen; leere Listen fallen weg. Gibt zurück, ob sich etwas geändert hat. */
function stripOurs(settings: Obj): boolean {
  if (!isObj(settings.hooks)) return false
  const hooks = settings.hooks
  let changed = false
  for (const event of Object.keys(EVENTS)) {
    const list = hooks[event]
    if (!Array.isArray(list)) continue
    const rest = list.filter((e) => !isOurEntry(e))
    if (rest.length === list.length) continue
    changed = true
    if (rest.length) hooks[event] = rest
    else delete hooks[event]
  }
  if (Object.keys(hooks).length === 0) delete settings.hooks
  return changed
}

export async function installGroupHook(dir: string, platform: string = process.platform): Promise<void> {
  const win = platform === 'win32'
  const commands = Object.entries(EVENTS).map(
    ([event, arg]) => [event, hookCommand(dir, arg, platform)] as const,
  )
  if (commands.some(([, c]) => c === null)) {
    // Lieber kein Hook als einer, den die Shell anders liest; ein früherer Eintrag käme sonst nie weg.
    console.error('[stellwerk] Gruppen-Hook: Pfad lässt sich nicht als Befehl schreiben', dir)
    await uninstallGroupHook()
    return
  }
  await mkdir(join(dir, CONTEXT_DIR_NAME), { recursive: true })
  if (win) await writeFile(join(dir, HOOK_SCRIPT_NAME_PS), HOOK_SCRIPT_PS)
  else await writeFile(join(dir, HOOK_SCRIPT_NAME), HOOK_SCRIPT, { mode: 0o755 })

  await updateSettings((data) => {
    const before = JSON.stringify(data)
    stripOurs(data)
    const hooks: Obj = isObj(data.hooks) ? data.hooks : {}
    for (const [event, command] of commands) {
      const list = Array.isArray(hooks[event]) ? (hooks[event] as unknown[]) : []
      list.push({ hooks: [{ type: 'command', command }] })
      hooks[event] = list
    }
    data.hooks = hooks
    return JSON.stringify(data) !== before
  })
}

export async function uninstallGroupHook(): Promise<void> {
  await updateSettings((data) => stripOurs(data))
}
