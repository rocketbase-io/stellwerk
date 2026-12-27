// Datei:Zeile-Verweise in Terminal-Ausgaben erkennen und auf Projektdateien abbilden (rein, ohne DOM).

import { isAbsPath, pathParts, relativeTo } from '@shared/paths'

/**
 * Pfade wie `src/a.ts`, `./x/y.tsx:12`, `/abs/pfad.md:3:7`, `a.ts#L12` (Claude) oder `a.ts(12,3)` (tsc), unter Windows
 * auch `src\a.ts`, `.\x\y.tsx:12`, `C:\proj\a.ts:3:7` und `C:/proj/a.ts`. Immer mit Dateiendung – `DOM\user` oder
 * ein `\n` in der Ausgabe sind kein Pfad; ob es die Datei gibt, prüft `resolveLinkPath`.
 */
const PATH_RE =
  /(?:^|[\s'"`([{<=:])((?:\.{1,2}[\\/]|~?[\\/]|[A-Za-z]:[\\/])?[\w@.+-]+(?:[\\/][\w@.+-]+)*\.[\w]+)(?:(?::(\d+)(?::(\d+))?)|#L(\d+)(?:-L?\d+)?|\((\d+),(\d+)\))?/g

export function findFileLinks(
  text: string,
): { path: string; start: number; end: number; line: number; col: number }[] {
  const out: { path: string; start: number; end: number; line: number; col: number }[] = []
  PATH_RE.lastIndex = 0
  for (let m = PATH_RE.exec(text); m; m = PATH_RE.exec(text)) {
    const path = m[1]
    // URLs gehören dem Web-Links-Addon.
    if (/^\/\//.test(path) || /\w:\/\/$/.test(text.slice(0, m.index + m[0].indexOf(path)))) continue
    const start = m.index + m[0].indexOf(path)
    const end = m.index + m[0].length
    const line = Number(m[2] ?? m[4] ?? m[5] ?? 0)
    const col = Number(m[3] ?? m[6] ?? 0)
    out.push({ path: path.replace(/[.,;:]+$/, ''), start, end, line, col })
  }
  return out
}

/** Absoluter Pfad ohne `.`/`..`-Teile, immer mit `/`: `/a/b` bzw. `C:/a/b`. */
export function normalizePath(p: string): string {
  const drive = /^[A-Za-z]:/.exec(p)?.[0] ?? ''
  const out: string[] = []
  for (const part of pathParts(p.slice(drive.length))) {
    if (part === '.') continue
    if (part === '..') out.pop()
    else out.push(part)
  }
  return `${drive}/${out.join('/')}`
}

/**
 * Relativer Pfad im Projektordner `root`, wenn `raw` (absolut, mit ~ oder relativ zu `cwd` bzw. `root`)
 * eine Datei aus `files` meint – sonst null.
 */
export function resolveLinkPath(
  raw: string,
  ctx: { cwd: string; root: string; home: string; files: Set<string> },
): string | null {
  // UNC-Pfade (`\\server\…`) liegen nie im Projekt.
  const candidates = raw.startsWith('\\\\')
    ? []
    : isAbsPath(raw)
      ? [raw]
      : /^~[\\/]/.test(raw)
        ? [`${ctx.home}/${raw.slice(2)}`]
        : [`${ctx.cwd}/${raw}`, `${ctx.root}/${raw}`]
  for (const c of candidates) {
    const rel = relativeTo(ctx.root, normalizePath(c))
    if (rel && ctx.files.has(rel)) return rel
  }
  return null
}
