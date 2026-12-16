import { realpathSync } from 'node:fs'
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path'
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
