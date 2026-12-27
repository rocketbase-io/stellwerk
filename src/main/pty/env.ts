import { commandLine, quoteArg, shQuote } from '@shared/shell'
import { findProgram } from '../proc/program'
import { userInfo } from 'node:os'

export { shQuote }

/** Quotet ein Argument für die Shell der Tabs (PowerShell unter Windows, sonst POSIX). */
export const quote = (s: string): string => quoteArg(s, process.platform)

/** Befehlszeile für die Shell der Tabs; ein Programm in Anführungszeichen bekommt unter PowerShell `&` davor. */
export const shellLine = (program: string, args: string[] = []): string =>
  commandLine(program, args, process.platform)

// Windows: Richtlinie nur für diesen Prozess. Mit der Voreinstellung des Systems (Restricted) scheiterten `npm`,
// `pnpm` und ein per npm installiertes `claude` – PowerShell zieht deren `.ps1` der `.cmd` vor. RemoteSigned erlaubt
// lokale Skripte und sperrt weiter unsignierte aus dem Netz; eine Gruppenrichtlinie hat Vorrang.
const POWERSHELL = ['-NoLogo', '-ExecutionPolicy', 'RemoteSigned']

/**
 * Meldet bei jedem Prompt den Ordner als OSC 9;9 (wie Windows Terminal), damit der Tab `cd` folgt (`cwdOsc.ts`). Läuft
 * nach dem Profil und wickelt dessen `prompt` nur ein: Aussehen und Rückgabe bleiben, wie sie sind. Die Vorlage läuft
 * zuerst, sonst sähe sie `$?` des Befehls davor nicht mehr (Starship, posh-git zeigen damit den Fehlerstand). Die
 * Meldung geht an der Rückgabe vorbei direkt an die Konsole – PSReadLine misst an der Rückgabe die Breite des Prompts.
 * `try`: im eingeschränkten Sprachmodus darf nichts den Prompt stören. Ohne doppelte Anführungszeichen, siehe `winProcs.ts`.
 */
export const PROMPT_HOOK = [
  '$global:__stellwerkPrompt = $function:prompt;',
  'function global:prompt {',
  '$__out = & $global:__stellwerkPrompt;',
  'try {',
  '$__loc = $ExecutionContext.SessionState.Path.CurrentLocation;',
  "if ($__loc.Provider.Name -eq 'FileSystem') {",
  "Write-Host -NoNewline (([string][char]27) + ']9;9;' + $__loc.ProviderPath + ([string][char]7))",
  '}',
  '} catch {};',
  '$__out',
  '}',
].join(' ')

/** PowerShell 7 (`pwsh`), wenn installiert, sonst das Windows PowerShell des Systems. */
export function pickPowerShell(find: (name: string) => string | null = findProgram): string {
  return find('pwsh') ?? 'powershell.exe'
}

let powerShell: string | null = null

/** Login-Shell des Nutzers (auch wenn die App aus dem Finder ohne $SHELL startet). */
export function userShell(): string {
  // Einmal entscheiden: alle Tabs einer Sitzung laufen in derselben Shell.
  if (process.platform === 'win32') return (powerShell ??= pickPowerShell())
  if (process.env.SHELL) return process.env.SHELL
  // zsh gehört nur bei macOS zum System.
  const fallback = process.platform === 'darwin' ? '/bin/zsh' : '/bin/bash'
  try {
    return userInfo().shell ?? fallback
  } catch {
    return fallback
  }
}

// Variablen, die nicht in die Shells der Tabs gehören (Electron/Dev-Server, verschachteltes Claude).
const DROP =
  /^(ELECTRON_|VITE_|CLAUDECODE$|CLAUDE_CODE_ENTRYPOINT$|CMUX_|NODE_ENV$|STELLWERK_TAB_ID$|STELLWERK_DATA_DIR$|STELLWERK_DEV_SYNC$|PITSTOP_)/

export function shellEnv(platform: string = process.platform): Record<string, string> {
  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !DROP.test(k)) env[k] = v
  env.TERM = 'xterm-256color'
  env.COLORTERM = 'truecolor'
  env.TERM_PROGRAM = 'stellwerk'
  // Windows kennt LANG nicht und braucht es nicht für UTF-8. Gesetzt stellte es Git für Windows und andere
  // MSYS-Programme auf Englisch um, die sonst der Sprache des Systems folgen.
  if (platform !== 'win32') env.LANG ??= 'en_US.UTF-8'
  return env
}

/** Argumente für die Shell: unter Unix als Login-Shell (lädt Profil und PATH). */
export function shellArgs(): string[] {
  return process.platform === 'win32' ? POWERSHELL : ['-l']
}

/** Argumente für das Terminal eines Tabs: wie `shellArgs`, unter Windows mit der Meldung des Ordners je Prompt. */
export function tabArgs(platform: string = process.platform): string[] {
  return platform === 'win32' ? [...POWERSHELL, '-NoExit', '-Command', PROMPT_HOOK] : shellArgs()
}

/** Einen Befehl ausführen; interaktiv, damit auch nvm, mise usw. aus der .zshrc gelten. */
export function commandArgs(command: string): string[] {
  return process.platform === 'win32' ? [...POWERSHELL, '-Command', command] : ['-l', '-i', '-c', command]
}

/** `fork`: als eigene Session weiter – das Transcript der Vorlage bleibt, wie es ist. */
export function resumeCommand(sessionId: string, name: string | null, fork = false): string {
  const base = `claude --resume ${quote(sessionId)}${fork ? ' --fork-session' : ''}`
  return name ? `${base} --name ${quote(name)}` : base
}
