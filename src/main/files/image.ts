import { readFile, stat } from 'node:fs/promises'
import { extname } from 'node:path'
import { IMAGE_MIME, isImagePath } from '@shared/images'
import type { ImageFile } from '@shared/types'

/** Größer zeigt der Editor kein Bild an (geht als data-URL an den Renderer). */
export const MAX_IMAGE_BYTES = 30 * 1024 * 1024

/** Bytes eines Bilds als data-URL; `path` sagt nur das Format. */
export function toImage(path: string, data: Buffer): ImageFile | null {
  const mime = IMAGE_MIME[extname(path).toLowerCase()]
  if (!mime || !data.length) return null
  return { src: `data:${mime};base64,${data.toString('base64')}`, size: data.length }
}

/** Bild als data-URL (CSP `img-src data:`); null = kein Bildformat, fehlt, leer oder größer als `max`. */
export async function readImage(abs: string, max = MAX_IMAGE_BYTES): Promise<ImageFile | null> {
  if (!isImagePath(abs)) return null
  try {
    const st = await stat(abs)
    if (!st.isFile() || st.size === 0 || st.size > max) return null
    return toImage(abs, await readFile(abs))
  } catch {
    return null
  }
}
