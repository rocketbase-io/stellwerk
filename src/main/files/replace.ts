// Datei durch eine fertig geschriebene ersetzen (`rename`). Unter Windows scheitert das, solange ein anderes Programm
// das Ziel offen hat – Virenscanner, Sprachserver und Indexer tun das nach jeder Änderung für einen Augenblick.
// Deshalb dort wenige Wiederholungen mit kurzer Pause; überall sonst genau ein Versuch.
import { renameSync } from 'node:fs'
import { rename } from 'node:fs/promises'

const BUSY = new Set(['EPERM', 'EBUSY', 'EACCES'])
/** Pausen zwischen den Versuchen (zusammen unter einer halben Sekunde). */
const PAUSES_MS = [15, 30, 60, 120, 200]

/** Fehler, bei dem ein weiterer Versuch unter Windows Sinn hat. */
export const isBusyError = (e: unknown, platform: string = process.platform): boolean =>
  platform === 'win32' && BUSY.has((e as NodeJS.ErrnoException)?.code ?? '')

export interface ReplaceOptions {
  platform?: string
  pauses?: readonly number[]
}

export async function replaceFile(
  from: string,
  to: string,
  o: ReplaceOptions & { rename?: (from: string, to: string) => Promise<void> } = {},
): Promise<void> {
  const pauses = o.pauses ?? PAUSES_MS
  for (let i = 0; ; i++) {
    try {
      return await (o.rename ?? rename)(from, to)
    } catch (e) {
      if (!isBusyError(e, o.platform) || i >= pauses.length) throw e
      await new Promise((r) => setTimeout(r, pauses[i]))
    }
  }
}

/** Wie `replaceFile`, blockierend (Store beim Beenden). Wartet nur unter Windows und nur nach einem Fehlschlag. */
export function replaceFileSync(
  from: string,
  to: string,
  o: ReplaceOptions & { rename?: (from: string, to: string) => void } = {},
): void {
  const pauses = o.pauses ?? PAUSES_MS
  for (let i = 0; ; i++) {
    try {
      return (o.rename ?? renameSync)(from, to)
    } catch (e) {
      if (!isBusyError(e, o.platform) || i >= pauses.length) throw e
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, pauses[i])
    }
  }
}
