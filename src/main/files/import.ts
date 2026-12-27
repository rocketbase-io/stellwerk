import { randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { cp, lstat, mkdir, realpath, rename, rm } from 'node:fs/promises'
import { basename, dirname, extname, isAbsolute, join } from 'node:path'
import type { FileImportMode, FileImportResult } from '@shared/types'
import { t } from '@shared/i18n'
import { isInside } from './guard'

const stats = (p: string): Promise<{ isDirectory(): boolean } | null> => lstat(p).catch(() => null)

/** Nächster freier Name wie im Finder: „bild.png“ → „bild 2.png“. */
export async function freePath(dest: string): Promise<string> {
  const ext = extname(dest)
  const stem = join(dirname(dest), basename(dest, ext))
  for (let n = 2; ; n++) if (!(await stats(`${stem} ${n}${ext}`))) return `${stem} ${n}${ext}`
}

/**
 * Kopiert Dateien und Ordner von außerhalb in den Projektordner `dir` (schon geprüft, absolut). Gibt es Namen dort
 * schon, kopiert es ohne `mode` nichts und meldet sie. Ersetztes geht über `trash` in den Papierkorb, und zwar erst,
 * wenn die Kopie vollständig daneben liegt – bricht sie ab, bleibt alles beim Alten.
 */
export async function importEntries(
  dir: string,
  sources: string[],
  mode: FileImportMode | null,
  trash: (abs: string) => Promise<void>,
): Promise<FileImportResult> {
  const list = [...new Set(sources)].filter((s) => isAbsolute(s) && basename(s))
  const target = await realpath(dir).catch(() => dir)
  for (const src of list) {
    const s = await stats(src)
    if (!s) throw new Error(t('editor:errors.gone', { name: basename(src) }))
    if (s.isDirectory() && isInside(await realpath(src), target))
      throw new Error(t('editor:errors.intoItself', { name: basename(src) }))
  }
  if (!mode) {
    const exists: string[] = []
    for (const src of list) if (await stats(join(dir, basename(src)))) exists.push(basename(src))
    if (exists.length) return { added: [], exists }
  }
  await mkdir(dir, { recursive: true })
  const added: FileImportResult['added'] = []
  for (const src of list) {
    let dest = join(dir, basename(src))
    const there = await stats(dest)
    const isDir = (await lstat(src)).isDirectory()
    if (there && mode === 'replace') {
      // Dieselbe Datei auf sich selbst gezogen: nichts zu tun.
      if ((await realpath(src)) === (await realpath(dest).catch(() => null))) continue
    } else if (there) dest = await freePath(dest)
    const tmp = join(dir, `.stellwerk-${randomUUID()}.tmp`)
    try {
      await cp(src, tmp, {
        recursive: true,
        verbatimSymlinks: true,
        errorOnExist: true,
        force: false,
        mode: constants.COPYFILE_FICLONE,
      })
      if (there && mode === 'replace') await trash(dest)
      // rename überschriebe eine Datei, die inzwischen entstanden ist.
      else if (await stats(dest)) dest = await freePath(dest)
      await rename(tmp, dest)
    } catch (e) {
      await rm(tmp, { recursive: true, force: true })
      throw e
    }
    added.push({ name: basename(dest), isDir })
  }
  return { added, exists: [] }
}
