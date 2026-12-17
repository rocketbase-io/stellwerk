import { constants } from 'node:fs'
import { open } from 'node:fs/promises'
import { extname, join } from 'node:path'

/** `name` in `dir`, ohne etwas zu überschreiben: gibt es die Datei schon, `name 2.ext`, `name 3.ext` … */
export async function writeNew(dir: string, name: string, data: Buffer): Promise<string> {
  const ext = extname(name)
  const base = name.slice(0, name.length - ext.length)
  for (let i = 1; i < 1000; i++) {
    const path = join(dir, i === 1 ? name : `${base} ${i}${ext}`)
    try {
      // `wx` legt nur neu an – auch wenn zwischen Prüfen und Schreiben eine Datei entsteht.
      const fh = await open(path, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, 0o644)
      try {
        await fh.writeFile(data)
      } finally {
        await fh.close()
      }
      return path
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e
    }
  }
  throw new Error(`${name}: too many files with this name`)
}
