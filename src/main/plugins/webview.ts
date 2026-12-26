import { protocol } from 'electron'
import { readFile } from 'node:fs/promises'
import { extname } from 'node:path'
import { PLUGIN_SCHEME } from '@shared/plugins'
import { BRIDGE_CSS, BRIDGE_JS } from './bridge'

// Oberflächen von Plugins (`type: "webview"`): Dateien aus dem Plugin-Ordner unter `stellwerk-plugin://<id>/…`.
// Jedes Plugin hat damit eine eigene Herkunft, ohne Zugriff auf `window.stellwerk`, Node, Netz oder andere Plugins.

const CSP = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "media-src 'self' data:",
  "connect-src 'self'",
  "base-uri 'none'",
  "form-action 'none'",
].join('; ')

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
}

/** Vor `app.ready` aufrufen, mit allen weiteren Schemata der App: Electron nimmt die Liste nur einmal an. */
export function registerPluginScheme(more: Electron.CustomScheme[] = []): void {
  protocol.registerSchemesAsPrivileged([
    { scheme: PLUGIN_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true } },
    ...more,
  ])
}

/** @param resolveFile Absoluter Pfad einer Datei im Plugin; null oder Fehler = gibt es nicht. */
export function handlePluginScheme(resolveFile: (pluginId: string, path: string) => string | null): void {
  const respond = (body: string | Buffer, type: string): Response =>
    new Response(typeof body === 'string' ? body : new Uint8Array(body), {
      headers: {
        'content-type': type,
        'content-security-policy': CSP,
        'x-content-type-options': 'nosniff',
        'cache-control': 'no-store',
      },
    })
  protocol.handle(PLUGIN_SCHEME, async (req) => {
    try {
      const url = new URL(req.url)
      const path = decodeURIComponent(url.pathname).replace(/^\/+/, '')
      if (path === '__stellwerk.js') return respond(BRIDGE_JS, TYPES['.js'])
      if (path === '__stellwerk.css') return respond(BRIDGE_CSS, TYPES['.css'])
      const type = TYPES[extname(path).toLowerCase()]
      const file = type ? resolveFile(url.hostname, path) : null
      if (file) return respond(await readFile(file), type)
    } catch {
      // unten: nicht gefunden
    }
    return new Response('not found', { status: 404 })
  })
}
