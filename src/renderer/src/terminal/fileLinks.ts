// Datei:Zeile-Verweise in Terminal-Ausgaben erkennen und auf Projektdateien abbilden (rein, ohne DOM).

/** Pfade wie `src/a.ts`, `./x/y.tsx:12`, `/abs/pfad.md:3:7`, `a.ts#L12` (Claude) oder `a.ts(12,3)` (tsc). */
const PATH_RE =
  /(?:^|[\s'"`([{<=:])((?:\.{1,2}\/|~?\/)?[\w@.+-]+(?:\/[\w@.+-]+)*\.[\w]+)(?:(?::(\d+)(?::(\d+))?)|#L(\d+)(?:-L?\d+)?|\((\d+),(\d+)\))?/g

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

/** Pfad ohne `.`/`..`-Teile (POSIX). */
export function normalizePath(p: string): string {
  const out: string[] = []
  for (const part of p.split('/')) {
    if (!part || part === '.') continue
    if (part === '..') out.pop()
    else out.push(part)
  }
  return `/${out.join('/')}`
}

/**
 * Relativer Pfad im Projektordner `root`, wenn `raw` (absolut, mit ~ oder relativ zu `cwd` bzw. `root`)
 * eine Datei aus `files` meint – sonst null.
 */
export function resolveLinkPath(
  raw: string,
  ctx: { cwd: string; root: string; home: string; files: Set<string> },
): string | null {
  const root = ctx.root.replace(/\/$/, '')
  const candidates = raw.startsWith('/')
    ? [raw]
    : raw.startsWith('~/')
      ? [`${ctx.home}/${raw.slice(2)}`]
      : [`${ctx.cwd}/${raw}`, `${root}/${raw}`]
  for (const c of candidates) {
    const abs = normalizePath(c)
    if (!abs.startsWith(`${root}/`)) continue
    const rel = abs.slice(root.length + 1)
    if (ctx.files.has(rel)) return rel
  }
  return null
}
