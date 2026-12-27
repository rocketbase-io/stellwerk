import { execFile } from 'node:child_process'
import { readlink } from 'node:fs/promises'

/** Parst `lsof -Fpn` (Zeilen `p<pid>` und `n<pfad>`). */
export function parseLsofCwd(output: string): Map<number, string> {
  const result = new Map<number, string>()
  let pid: number | null = null
  for (const line of output.split('\n')) {
    if (line.startsWith('p')) pid = Number(line.slice(1))
    else if (line.startsWith('n') && pid !== null) result.set(pid, line.slice(1))
  }
  return result
}

/** Linux: `/proc/<pid>/cwd` ist ein Link auf das Arbeitsverzeichnis – lsof fehlt auf vielen Distributionen. */
async function readProcCwds(pids: number[]): Promise<Map<number, string>> {
  const result = new Map<number, string>()
  await Promise.all(
    pids.map(async (pid) => {
      try {
        result.set(pid, await readlink(`/proc/${pid}/cwd`))
      } catch {
        // Prozess schon weg oder gehört einem anderen Nutzer
      }
    }),
  )
  return result
}

/** Arbeitsverzeichnisse mehrerer Prozesse mit einem einzigen lsof-Aufruf (Linux: aus /proc). */
export async function readCwds(pids: number[]): Promise<Map<number, string>> {
  if (pids.length === 0) return new Map()
  if (process.platform === 'linux') return readProcCwds(pids)
  // Windows gibt das Arbeitsverzeichnis fremder Prozesse nicht her: den Ordner meldet die Shell selbst (`pty/cwdOsc.ts`).
  if (process.platform === 'win32') return new Map()
  // lsof endet mit Code 1, wenn ein pid fehlt – dann trotzdem die Ausgabe nutzen.
  const out = await new Promise<string>((resolve) => {
    execFile('lsof', ['-a', '-p', pids.join(','), '-d', 'cwd', '-Fpn'], { timeout: 2000 }, (_e, stdout) =>
      resolve(stdout ?? ''),
    )
  })
  return parseLsofCwd(out)
}
