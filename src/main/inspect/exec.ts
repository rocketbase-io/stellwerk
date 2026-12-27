import { execFile } from 'node:child_process'

/** Führt ein Programm aus und liefert stdout; bei Fehler oder Timeout null. */
export function run(cmd: string, args: string[], timeoutMs = 2000): Promise<string | null> {
  return new Promise((resolve) => {
    // GIT_OPTIONAL_LOCKS=0: `git status` schreibt sonst `.git/index` neu – der Datei-Watcher meldet das als
    // git-Änderung, die nächste Abfrage schreibt wieder … (Diff im Editor flackerte im Takt).
    const env = { ...process.env, GIT_OPTIONAL_LOCKS: '0' }
    // windowsHide: aus einer App ohne Konsole öffnete Windows sonst für jeden Aufruf ein Konsolenfenster.
    const opts = { timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024, env, windowsHide: true }
    execFile(cmd, args, opts, (err, stdout) => resolve(err ? null : stdout))
  })
}
