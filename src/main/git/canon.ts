import { realpathSync } from 'node:fs'
import { win32 } from 'node:path'
import { pathKey } from '@shared/paths'

// Ein Ordner hat unter Windows viele Schreibweisen: kurz (`C:\Users\RUNNER~1`) und lang (`C:\Users\runneradmin`),
// mit `/` (so nennt ihn git) oder `\`, Laufwerk und Namen groß oder klein. Verglichen wird deshalb nie der Text,
// den jemand übergibt, sondern die Schreibweise des Systems.

type Realpath = (p: string) => string

/**
 * Ordner ohne Links, unter Windows zusätzlich mit langen Namen und echter Großschreibung. Gibt es ihn nicht (mehr),
 * bleibt der Pfad, wie er ist. `fs` nur für Tests.
 */
export function realDir(
  p: string,
  platform: string = process.platform,
  fs: { plain: Realpath; native: Realpath } = { plain: realpathSync, native: realpathSync.native },
): string {
  try {
    if (platform !== 'win32') return fs.plain(p)
    // Nur die native Fassung löst 8.3-Kurznamen auf und kennt die Großschreibung auf der Platte.
    const native = fs.native(p)
    // Ein Laufwerk, das auf eine Freigabe oder einen anderen Ordner zeigt (`net use`, `subst`), nennt sie mit dessen
    // Ziel (`\\server\…`). git und die Shell bleiben beim Laufwerk – dann auch hier.
    const root = (x: string): string => win32.parse(win32.resolve(x)).root.toLowerCase()
    return root(native) === root(p) ? native : fs.plain(p)
  } catch {
    return p
  }
}

/** Schlüssel eines Pfads aus `realDir`: unter Windows zählen Trenner und Großschreibung nicht. */
export const dirKey = (real: string, platform: string = process.platform): string =>
  platform === 'win32' ? pathKey(real) : real

/** Derselbe Ordner, gleich in welcher Schreibweise. */
export const sameDir = (a: string, b: string, platform: string = process.platform): boolean =>
  a === b || dirKey(realDir(a, platform), platform) === dirKey(realDir(b, platform), platform)
