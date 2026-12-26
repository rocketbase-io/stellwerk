// HTML-Vorschau im Editor: Dateien des Projekts unter `stellwerk-preview://<gruppe>/<pfad>` (`main/files/preview.ts`).

export const PREVIEW_SCHEME = 'stellwerk-preview'

/** Adresse einer Projektdatei für die Vorschau; `stamp` erzwingt neues Laden. */
export function previewUrl(groupId: string, rel: string, stamp = 0): string {
  const path = rel.split('/').map(encodeURIComponent).join('/')
  return `${PREVIEW_SCHEME}://${encodeURIComponent(groupId).toLowerCase()}/${path}${stamp ? `?v=${stamp}` : ''}`
}

/**
 * Die Vorschau bekommt nur das Projekt zu sehen: Skripte laufen, aber weder sie noch Bilder, Schriften oder Formulare
 * erreichen das Netz. Eine HTML-Datei aus einem fremden Repo kann so nichts aus dem Projekt nach außen tragen.
 */
export const PREVIEW_CSP = [
  "default-src 'self' data: blob: 'unsafe-inline' 'unsafe-eval'",
  "connect-src 'self' data: blob:",
  "frame-src 'self' data: blob:",
  "form-action 'none'",
  "base-uri 'self'",
].join('; ')

/**
 * Links nach außen tun in der Vorschau nichts: der Rahmen darf das Projekt nicht verlassen, ein Klick endete sonst
 * auf einer leeren Fehlerseite. Kommt als erstes Skript in jede ausgelieferte HTML-Datei.
 */
const LINK_GUARD =
  '<script>addEventListener("click",function(e){var a=e.target&&e.target.closest&&e.target.closest("a[href]");' +
  'if(a&&a.protocol!==location.protocol&&a.protocol!=="javascript:")e.preventDefault()},true)</script>'

/** Setzt den Link-Schutz hinter `<head>` bzw. `<html>`; ohne beides (Bruchstück) an den Anfang. */
export function guardLinks(html: string): string {
  const start = html.slice(0, 8192)
  const m = /<head\b[^>]*>/i.exec(start) ?? /<html\b[^>]*>/i.exec(start)
  if (!m) return /^\s*<!doctype/i.test(html) ? html : LINK_GUARD + html
  const at = m.index + m[0].length
  return html.slice(0, at) + LINK_GUARD + html.slice(at)
}

const TYPES: Record<string, string> = {
  html: 'text/html; charset=utf-8',
  htm: 'text/html; charset=utf-8',
  xhtml: 'application/xhtml+xml; charset=utf-8',
  js: 'text/javascript; charset=utf-8',
  mjs: 'text/javascript; charset=utf-8',
  css: 'text/css; charset=utf-8',
  json: 'application/json; charset=utf-8',
  map: 'application/json; charset=utf-8',
  xml: 'application/xml; charset=utf-8',
  txt: 'text/plain; charset=utf-8',
  csv: 'text/csv; charset=utf-8',
  md: 'text/markdown; charset=utf-8',
  svg: 'image/svg+xml',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  avif: 'image/avif',
  ico: 'image/x-icon',
  bmp: 'image/bmp',
  woff: 'font/woff',
  woff2: 'font/woff2',
  ttf: 'font/ttf',
  otf: 'font/otf',
  wasm: 'application/wasm',
  pdf: 'application/pdf',
  mp4: 'video/mp4',
  webm: 'video/webm',
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  ogg: 'audio/ogg',
}

export function previewType(path: string): string {
  const ext = /\.([^./]+)$/.exec(path)?.[1].toLowerCase() ?? ''
  return TYPES[ext] ?? 'application/octet-stream'
}

/** Gruppe und Pfad aus einer Adresse der Vorschau; null = keine. Ein Ordner meint seine `index.html`. */
export function parsePreviewUrl(url: string): { group: string; rel: string } | null {
  try {
    const u = new URL(url)
    if (u.protocol !== `${PREVIEW_SCHEME}:` || !u.hostname) return null
    let rel = decodeURIComponent(u.pathname).replace(/^\/+/, '')
    if (rel === '' || rel.endsWith('/')) rel += 'index.html'
    return { group: decodeURIComponent(u.hostname), rel }
  } catch {
    return null
  }
}
