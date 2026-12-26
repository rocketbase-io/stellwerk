/** Bildformate, die Chromium als <img> zeigt: Endung → MIME-Typ. */
export const IMAGE_MIME: Record<string, string> = {
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.bmp': 'image/bmp',
  '.ico': 'image/x-icon',
}

/** PDF-Dateien zeigt der Editor seitenweise (`editor/PdfView.tsx`). */
export const isPdfPath = (path: string): boolean => /[^/]\.pdf$/i.test(path)

export const isImagePath = (path: string): boolean => {
  const ext = /\.[^./]+$/.exec(path)?.[0].toLowerCase()
  return !!ext && ext in IMAGE_MIME
}
