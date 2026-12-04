import { execFile } from 'node:child_process'

/** Führt ein Programm aus und liefert stdout; bei Fehler oder Timeout null. */
export function run(cmd: string, args: string[], timeoutMs = 2000): Promise<string | null> {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024 }, (err, stdout) => {
      resolve(err ? null : stdout)
    })
  })
}
