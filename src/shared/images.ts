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

export const isImagePath = (path: string): boolean => {
  const ext = /\.[^./]+$/.exec(path)?.[0].toLowerCase()
  return !!ext && ext in IMAGE_MIME
}
