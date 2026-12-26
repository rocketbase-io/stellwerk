import { shQuote } from '@shared/shell'
import { userInfo } from 'node:os'

export { shQuote }

/** Login-Shell des Nutzers (auch wenn die App aus dem Finder ohne $SHELL startet). */
export function userShell(): string {
  if (process.platform === 'win32') return 'powershell.exe'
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

export function shellEnv(): Record<string, string> {
  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !DROP.test(k)) env[k] = v
  env.TERM = 'xterm-256color'
  env.COLORTERM = 'truecolor'
  env.TERM_PROGRAM = 'stellwerk'
  env.LANG ??= 'en_US.UTF-8'
  return env
}

/** Argumente für die Shell: unter Unix als Login-Shell (lädt Profil und PATH). */
export function shellArgs(): string[] {
  return process.platform === 'win32' ? [] : ['-l']
}

/** Einen Befehl ausführen; interaktiv, damit auch nvm, mise usw. aus der .zshrc gelten. */
export function commandArgs(command: string): string[] {
  return process.platform === 'win32' ? ['-Command', command] : ['-l', '-i', '-c', command]
}

/** `fork`: als eigene Session weiter – das Transcript der Vorlage bleibt, wie es ist. */
export function resumeCommand(sessionId: string, name: string | null, fork = false): string {
  const base = `claude --resume ${shQuote(sessionId)}${fork ? ' --fork-session' : ''}`
  return name ? `${base} --name ${shQuote(name)}` : base
}
