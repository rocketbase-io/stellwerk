// Einzige Stelle, die zwischen Adressen (Monaco, Sprachserver), absoluten Pfaden und Pfaden im Projekt umrechnet –
// ohne Monaco, damit sie in Node testbar ist. Unter Windows ist der Projektordner `C:\proj`, der Pfad einer Adresse
// `/C:/proj/src/a.ts` (Server schreiben oft `file:///c%3A/proj/…`), der Pfad im Projekt `src/a.ts`.
//
// „Absolut“ heißt hier immer die Schlüsselform: Trenner `/`, Laufwerk groß (`C:/proj/src/a.ts`), unter macOS und
// Linux der Pfad selbst. Sie passt in `monaco.Uri.file()` und in `relativeTo`/`samePath`, an Programme des Systems
// geht dagegen `nativePath()`.
import { isWinPath, joinPath, relativeTo, samePath, toPosix, uriPath } from '@shared/paths'

/** Schlüsselform eines absoluten Pfads. */
export function absKey(abs: string): string {
  if (!isWinPath(abs)) return abs
  const p = toPosix(abs)
  return /^[a-z]:/.test(p) ? p[0].toUpperCase() + p.slice(1) : p
}

/** Absoluter Pfad aus dem (schon dekodierten) Pfad einer Monaco-Adresse: `/c:/proj/a.ts` → `C:/proj/a.ts`. */
export const absOfUriPath = (path: string): string => absKey(/^\/[A-Za-z]:/.test(path) ? path.slice(1) : path)

/** Absoluter Pfad aus einer `file:`-Adresse, wie ein Server sie schickt; andere Schemata → null. */
export function absOfUri(uri: string): string | null {
  const m = /^file:\/\/([^/?#]*)([^?#]*)/i.exec(uri)
  if (!m) return null
  const path = uriPath(m[2])
  // `file://server/freigabe/x` ist ein UNC-Pfad.
  return absKey(m[1] && m[1] !== 'localhost' ? `//${m[1]}${path}` : path)
}

/** Absoluter Pfad (Schlüsselform) einer Datei des Projekts. */
export const absIn = (root: string, rel: string): string => absKey(joinPath(root, rel))

/** Derselbe Pfad mit den Trennern des Projektordners – für Debugger, ESLint, Zwischenablage, Terminal. */
export const nativePath = (root: string, rel: string): string => joinPath(root, rel)

/** Pfad im Projekt (`/`-getrennt) zu einem absoluten Pfad; null = der Ordner selbst oder außerhalb. */
export function relIn(root: string, abs: string): string | null {
  return relativeTo(root, abs) || null
}

/** Pfad im Projekt zum Pfad einer Monaco-Adresse (`model.uri.path`). */
export const relOfUriPath = (root: string, path: string): string | null => relIn(root, absOfUriPath(path))

/** Pfad im Projekt zu einer `file:`-Adresse eines Servers. */
export function relOfUri(root: string, uri: string): string | null {
  const abs = absOfUri(uri)
  return abs === null ? null : relIn(root, abs)
}

/**
 * Pfad eines Servers in der Schreibweise des Projekts: Server nennen das Laufwerk gern klein (`c:/proj`), Modelle
 * entstehen aus dem Projektordner (`C:/proj`). Schlüssel je Datei finden nur so zusammen.
 */
export function canonical(root: string, abs: string): string {
  const rel = relativeTo(root, abs)
  return rel === null ? absKey(abs) : rel ? absIn(root, rel) : absKey(root)
}

/** Zeigen zwei Pfade von Adressen auf dieselbe Datei (Laufwerk, unter Windows auch Großschreibung egal)? */
export const sameUriPath = (a: string, b: string): boolean => samePath(absOfUriPath(a), absOfUriPath(b))

/**
 * `file:`-Adresse eines Ordners oder einer Datei, geschrieben wie von Monaco und VS Code (`file:///c%3A/proj`):
 * Server vergleichen Adressen oft als Text.
 */
export function fileUri(abs: string): string {
  const p = absKey(abs)
  const enc = (s: string): string => s.split('/').map(encodeURIComponent).join('/')
  if (p.startsWith('//')) return `file:${enc(p)}`
  const drive = /^([A-Za-z]):(.*)$/.exec(p)
  return drive ? `file:///${drive[1].toLowerCase()}%3A${enc(drive[2])}` : `file://${enc(p)}`
}
