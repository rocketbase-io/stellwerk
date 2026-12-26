import { open } from 'node:fs/promises'
import { isPdfPath } from '@shared/images'

/** Größer zeigt der Editor keine PDF an (die Bytes gehen am Stück an den Renderer). */
export const MAX_PDF_BYTES = 200 * 1024 * 1024

/** Für Vergleiche gehen zwei Stände an den Renderer, deshalb enger. */
export const MAX_PDF_DIFF_BYTES = 50 * 1024 * 1024

/** Die Kennung darf laut Format etwas nach dem Anfang stehen (Viewer suchen in den ersten 1024 Bytes). */
export const looksLikePdf = (head: Uint8Array): boolean =>
  Buffer.from(head.subarray(0, 1024)).includes('%PDF-')

/** Bytes einer PDF-Datei; null = keine PDF, fehlt, leer oder größer als `max`. */
export async function readPdf(abs: string, max = MAX_PDF_BYTES): Promise<Uint8Array | null> {
  if (!isPdfPath(abs)) return null
  try {
    const file = await open(abs, 'r')
    try {
      const st = await file.stat()
      if (!st.isFile() || st.size === 0 || st.size > max) return null
      const data = await file.readFile()
      return looksLikePdf(data) ? data : null
    } finally {
      await file.close()
    }
  } catch {
    return null
  }
}
