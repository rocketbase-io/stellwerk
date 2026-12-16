import { realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { t } from '@shared/i18n'

/** true, wenn `p` gleich `root` ist oder darin liegt. */
export function isInside(root: string, p: string): boolean {
  const rel = relative(root, p)
  return rel === '' || (!rel.startsWith(`..${sep}`) && rel !== '..' && !isAbsolute(rel))
}

/** Realpath des Pfads oder – falls er (noch) nicht existiert – des nächsten existierenden Elternordners. */
function realExisting(p: string): string {
  let cur = p
  let rest = ''
  for (;;) {
    try {
      const real = realpathSync(cur)
      return rest ? resolve(real, rest) : real
    } catch {
      const parent = dirname(cur)
      if (parent === cur) return p
      rest = rest ? `${cur.slice(parent.length + 1)}${sep}${rest}` : cur.slice(parent.length + 1)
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
  const abs = resolve(root, rel)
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

/** true für einen der geschützten Ordner direkt im Home (`abs` absolut). */
export function isProtectedDir(abs: string, home = homedir()): boolean {
  const p = resolve(abs)
  return PROTECTED.some((n) => p === join(resolve(home), n))
}

/**
 * true, wenn `root` das Home oder ein Ordner darüber ist (`~`, `/Users`, `/`). Solche Ordner durchsucht, beobachtet
 * und listet stellwerk nie: das ginge durch alle geschützten Ordner und löste eine Abfrage nach der anderen aus.
 */
export function isBroadRoot(root: string, home = homedir()): boolean {
  return isInside(resolve(root), resolve(home)) || isInside(realExisting(root), realExisting(home))
}
