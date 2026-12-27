import { realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { posix, win32, type PlatformPath } from 'node:path'
import { t } from '@shared/i18n'

/** Pfadregeln des Systems; als Parameter, damit die Regeln für Windows auch anderswo testbar sind. */
export const pathOf = (platform: string): PlatformPath => (platform === 'win32' ? win32 : posix)

/** true, wenn `p` gleich `root` ist oder darin liegt (unter Windows ohne Rücksicht auf Großschreibung). */
export function isInside(root: string, p: string, platform: string = process.platform): boolean {
  const { relative, isAbsolute, sep } = pathOf(platform)
  const rel = relative(root, p)
  return rel === '' || (!rel.startsWith(`..${sep}`) && rel !== '..' && !isAbsolute(rel))
}

/** Realpath des Pfads oder – falls er (noch) nicht existiert – des nächsten existierenden Elternordners. */
function realExisting(p: string, platform: string = process.platform): string {
  const { dirname, basename, resolve, sep } = pathOf(platform)
  let cur = p
  let rest = ''
  for (;;) {
    try {
      const real = realpathSync(cur)
      return rest ? resolve(real, rest) : real
    } catch {
      const parent = dirname(cur)
      if (parent === cur) return p
      // Nicht nach Länge abschneiden: direkt unter einer Wurzel (`/foo`, `C:\foo`) ginge ein Zeichen verloren.
      const name = basename(cur)
      rest = rest ? `${name}${sep}${rest}` : name
      cur = parent
    }
  }
}

/**
 * Absoluter Pfad zu `rel` im Projektordner `root`. Wirft, wenn der Pfad hinausführt – auch über Symlinks.
 * Alle Dateizugriffe der Editor-Sicht gehen hierüber.
 */
export function resolveInside(root: string, rel: string): string {
  if (typeof rel !== 'string' || rel.includes('\0')) throw new Error(t('editor:errors.invalidPath'))
  const abs = pathOf(process.platform).resolve(root, rel)
  if (!isInside(root, abs)) throw new Error(t('editor:errors.outsideProject', { path: rel }))
  const realRoot = realExisting(root)
  if (!isInside(realRoot, realExisting(abs)))
    throw new Error(t('editor:errors.outsideProject', { path: rel }))
  return abs
}

/**
 * Ordner im Home, für die macOS je einzeln um Zugriff bittet (Schreibtisch, Dokumente, Downloads, iCloud Drive und
 * Daten anderer Apps unter Library, Mediathek, Fotos). stellwerk betritt sie beim Durchsuchen nie von selbst.
 */
const PROTECTED = ['Desktop', 'Documents', 'Downloads', 'Library', 'Movies', 'Music', 'Pictures']

/**
 * true für einen der geschützten Ordner direkt im Home (`abs` absolut). Windows kennt keine solche Abfrage je
 * Ordner, und Projekte liegen dort oft unter Dokumente – dort ist nichts geschützt.
 */
export function isProtectedDir(abs: string, home = homedir(), platform: string = process.platform): boolean {
  if (platform === 'win32') return false
  const { resolve, join } = pathOf(platform)
  const p = resolve(abs)
  return PROTECTED.some((n) => p === join(resolve(home), n))
}

/**
 * true, wenn `root` das Home oder ein Ordner darüber ist (`~`, `/Users`, `/`) oder die Wurzel eines Laufwerks
 * (`D:\`, auch ohne das Home darauf). Solche Ordner durchsucht, beobachtet und listet stellwerk nie: das ginge durch
 * alle geschützten Ordner und löste eine Abfrage nach der anderen aus – oder durch eine ganze Platte.
 */
export function isBroadRoot(root: string, home = homedir(), platform: string = process.platform): boolean {
  const { resolve, dirname } = pathOf(platform)
  const abs = resolve(root)
  return (
    dirname(abs) === abs ||
    isInside(abs, resolve(home), platform) ||
    isInside(realExisting(root, platform), realExisting(home, platform), platform)
  )
}
