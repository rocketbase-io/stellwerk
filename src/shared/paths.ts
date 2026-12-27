// Pfade unabhängig vom System, auf dem der Code läuft: der Renderer hat kein `node:path`, und Tests für Windows laufen
// auf macOS und Linux. Alles hier nimmt `/` und `\` als Trenner an und kennt Laufwerke (`C:\`, `C:/`) und UNC (`\\server`).
// Relative Pfade nach außen (Dateibaum, Schlüssel von Markierungen, Sprachserver) trennen immer mit `/`.

const DRIVE = /^[A-Za-z]:([\\/]|$)/

/** Absolut auf irgendeinem System: `/x`, `C:\x`, `C:/x`, `\\server\x`. */
export const isAbsPath = (p: string): boolean => p.startsWith('/') || DRIVE.test(p) || p.startsWith('\\\\')

/** Pfad im Stil von Windows (Laufwerk oder UNC): dort zählt die Großschreibung nicht. */
export const isWinPath = (p: string): boolean => DRIVE.test(p) || p.startsWith('\\\\')

/** Alle Trenner als `/`. */
export const toPosix = (p: string): string => p.replace(/\\/g, '/')

/** Teile eines Pfads ohne leere Stücke. */
export const pathParts = (p: string): string[] => p.split(/[\\/]+/).filter(Boolean)

/** Letzter Teil des Pfads; für `/` oder `C:\` der Pfad selbst. */
export function baseName(p: string): string {
  const parts = pathParts(p)
  return parts[parts.length - 1] ?? p
}

/** Ordner darüber, mit den Trennern des Pfads; an der Wurzel die Wurzel. */
export function dirName(p: string): string {
  const trimmed = p.length > 1 ? p.replace(/[\\/]+$/, '') : p
  const i = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'))
  if (i < 0) return trimmed
  if (i === 0) return trimmed[0]
  const head = trimmed.slice(0, i)
  // `C:\x` → `C:\`, nicht `C:`
  return /^[A-Za-z]:$/.test(head) ? trimmed.slice(0, i + 1) : head
}

/** Trenner, den dieser Pfad benutzt (für Pfade, die an ein Programm des Systems gehen). */
export const sepOf = (p: string): '/' | '\\' =>
  isWinPath(p) || (!p.includes('/') && p.includes('\\')) ? '\\' : '/'

/** Hängt Teile an, mit dem Trenner von `base`. */
export function joinPath(base: string, ...rest: string[]): string {
  const sep = sepOf(base)
  const tail = rest.flatMap(pathParts)
  if (!tail.length) return base
  return `${base.replace(/[\\/]+$/, '')}${sep}${tail.join(sep)}`
}

/** Zum Vergleichen: `/` als Trenner, ohne Schrägstrich am Ende, Windows-Pfade klein. */
export function pathKey(p: string): string {
  const posix = toPosix(p).replace(/\/+$/, '')
  return isWinPath(p) ? posix.toLowerCase() : posix
}

/** Derselbe Ort (Trenner und, unter Windows, Großschreibung zählen nicht). */
export const samePath = (a: string, b: string): boolean => pathKey(a) === pathKey(b)

/**
 * `file` relativ zu `root` mit `/` als Trenner; `''` für den Ordner selbst, `null` wenn `file` nicht darin liegt.
 * Rein lexikalisch (kein `..`, keine Links) – für Prüfungen der Sicherheit ist `resolveInside()` in Main zuständig.
 */
export function relativeTo(root: string, file: string): string | null {
  const r = pathKey(root)
  const f = toPosix(file).replace(/\/+$/, '')
  const cmp = isWinPath(root) || isWinPath(file) ? f.toLowerCase() : f
  if (cmp === r) return ''
  // Wurzel `/` hat als Schlüssel den leeren Text.
  return cmp.startsWith(`${r}/`) ? f.slice(r.length + 1) : null
}

/** Liegt `file` in `root` (oder ist es der Ordner selbst)? Lexikalisch, siehe `relativeTo`. */
export const isUnder = (root: string, file: string): boolean => relativeTo(root, file) !== null

/**
 * Pfad aus einer `file:`-Adresse, wie Monaco und Sprachserver sie liefern: `/C:/x` und `/c%3A/x` → `C:/x`.
 * Der Laufwerksbuchstabe bleibt, wie er ist; verglichen wird über `relativeTo`/`samePath`.
 */
export function uriPath(path: string): string {
  let p = path
  try {
    p = decodeURIComponent(path)
  } catch {
    // kein gültiges %-Muster: so lassen
  }
  return /^\/[A-Za-z]:/.test(p) ? p.slice(1) : p
}

/**
 * Windows-Pfad in der Form, die Node dort liefert: `\` als Trenner, Laufwerk groß. Claude nennt Dateien mal als
 * `c:/x`, mal als `C:\x`; verglichen wird mit Pfaden aus `path.resolve`. Andere Pfade bleiben, wie sie sind.
 */
export const winNative = (p: string): string =>
  isWinPath(p) ? p.replace(/\//g, '\\').replace(/^[a-z]:/, (d) => d.toUpperCase()) : p
