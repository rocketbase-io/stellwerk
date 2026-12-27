import { protocol } from 'electron'
import { readFile, stat } from 'node:fs/promises'
import { guardLinks, parsePreviewUrl, PREVIEW_CSP, PREVIEW_SCHEME, previewType } from '@shared/preview'
import { isBroadRoot, resolveInside } from './guard'

// HTML-Vorschau im Editor: liefert Dateien des Projekts an ein iframe im Fenster. Jedes Projekt ist eine eigene
// Herkunft, ohne Zugriff auf `window.stellwerk` oder Node; der Kopf `content-security-policy` sperrt das Netz.

/** Größer liefert die Vorschau nicht aus (die Datei geht am Stück durch den Speicher). */
const MAX_BYTES = 100 * 1024 * 1024

/** Vor `app.ready` in `registerSchemesAsPrivileged` aufnehmen (geht nur einmal für alle Schemata). */
export const PREVIEW_PRIVILEGES = {
  scheme: PREVIEW_SCHEME,
  privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true },
}

/** @param rootOf Projektordner zu einer Gruppen-Kennung in Kleinbuchstaben (so steht sie in der Adresse); null = keine. */
export function handlePreviewScheme(rootOf: (group: string) => string | null): void {
  protocol.handle(PREVIEW_SCHEME, async (req) => {
    try {
      const target = req.method === 'GET' ? parsePreviewUrl(req.url) : null
      const root = target && rootOf(target.group)
      if (target && root && !isBroadRoot(root)) {
        const abs = resolveInside(root, target.rel)
        const s = await stat(abs)
        if (s.isFile() && s.size <= MAX_BYTES) {
          const type = previewType(abs)
          const data = await readFile(abs)
          const body = type.startsWith('text/html') ? guardLinks(data.toString('utf8')) : new Uint8Array(data)
          return new Response(body, {
            headers: {
              'content-type': type,
              'content-security-policy': PREVIEW_CSP,
              'x-content-type-options': 'nosniff',
              'cache-control': 'no-store',
            },
          })
        }
      }
    } catch {
      // unten: nicht gefunden
    }
    return new Response('not found', { status: 404, headers: { 'content-type': 'text/plain' } })
  })
}
