import { userInfo } from 'node:os'

/** Login-Shell des Nutzers (auch wenn die App aus dem Finder ohne $SHELL startet). */
export function userShell(): string {
  if (process.platform === 'win32') return 'powershell.exe'
  if (process.env.SHELL) return process.env.SHELL
  try {
    return userInfo().shell ?? '/bin/zsh'
  } catch {
    return '/bin/zsh'
  }
}

// Variablen, die nicht in die Shells der Tabs gehören (Electron/Dev-Server, verschachteltes Claude).
const DROP = /^(ELECTRON_|VITE_|CLAUDECODE$|CLAUDE_CODE_ENTRYPOINT$|CMUX_|NODE_ENV$|PITSTOP_TAB_ID$)/

export function shellEnv(): Record<string, string> {
  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !DROP.test(k)) env[k] = v
  env.TERM = 'xterm-256color'
  env.COLORTERM = 'truecolor'
  env.TERM_PROGRAM = 'pitstop'
  env.LANG ??= 'en_US.UTF-8'
  return env
}

/** Argumente für die Shell: unter Unix als Login-Shell (lädt Profil und PATH). */
export function shellArgs(): string[] {
  return process.platform === 'win32' ? [] : ['-l']
}

/** Quotet einen Wert für POSIX-Shells. */
export function shQuote(s: string): string {
  return /^[\w@%+=:,./-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`
}

export function resumeCommand(sessionId: string, name: string | null): string {
  return name
    ? `claude --resume ${shQuote(sessionId)} --name ${shQuote(name)}`
    : `claude --resume ${shQuote(sessionId)}`
}
