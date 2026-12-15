import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { shQuote, updateSettings } from './settings'
import { isObj, type Obj } from './util'

// Gruppen-Hook: gibt Claude beim Session-Start und bei jedem Prompt den Kontext seiner Tab-Gruppe mit
// (Ausgabe von SessionStart/UserPromptSubmit-Hooks landet laut Doku als Kontext bei Claude).
// Den Tab erkennt das Skript an STELLWERK_TAB_ID, die stellwerk in jeder Tab-Shell setzt.
// STELLWERK_DATA_DIR sind die App-Daten der Instanz, zu der der Tab gehört: so bedient der eine eingetragene
// Hook die installierte App und den Dev-Modus.
// Bei Prompts gibt es den Text nur aus, wenn er sich seit dem letzten Mal geändert hat.

export const HOOK_SCRIPT_NAME = 'group-hook.sh'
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

const isOurEntry = (e: unknown): boolean =>
  isObj(e) &&
  Array.isArray(e.hooks) &&
  e.hooks.some((h) => isObj(h) && typeof h.command === 'string' && h.command.includes(HOOK_SCRIPT_NAME))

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

export async function installGroupHook(dir: string): Promise<void> {
  const script = join(dir, HOOK_SCRIPT_NAME)
  await mkdir(join(dir, CONTEXT_DIR_NAME), { recursive: true })
  await writeFile(script, HOOK_SCRIPT, { mode: 0o755 })

  await updateSettings((data) => {
    const before = JSON.stringify(data)
    stripOurs(data)
    const hooks: Obj = isObj(data.hooks) ? data.hooks : {}
    for (const [event, arg] of Object.entries(EVENTS)) {
      const list = Array.isArray(hooks[event]) ? (hooks[event] as unknown[]) : []
      list.push({ hooks: [{ type: 'command', command: `/bin/sh ${shQuote(script)} ${arg}` }] })
      hooks[event] = list
    }
    data.hooks = hooks
    return JSON.stringify(data) !== before
  })
}

export async function uninstallGroupHook(): Promise<void> {
  await updateSettings((data) => stripOurs(data))
}
