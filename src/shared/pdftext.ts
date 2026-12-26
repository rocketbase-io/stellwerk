// Suche im Text einer PDF (`renderer/editor/pdf.ts`): reine Rechnung, getrennt zum Testen.

/** Text einer Seite, wie pdf.js ihn in Stücken liefert; `eol` = danach beginnt eine neue Zeile. */
export interface PageText {
  strs: string[]
  eol: boolean[]
}

/** Treffer: Seite (ab 0) und Bereich im Text der Seite (`joinText`). */
export interface PdfHit {
  page: number
  start: number
  end: number
}

/** Text einer Seite am Stück: die Stücke hintereinander, am Zeilenende ein Leerzeichen. */
export function joinText(text: PageText): { all: string; starts: number[] } {
  const starts: number[] = []
  let all = ''
  text.strs.forEach((str, i) => {
    starts.push(all.length)
    all += text.eol[i] ? `${str} ` : str
  })
  return { all, starts }
}

/** Alle Stellen von `query` im Text einer Seite, ohne Groß-/Kleinschreibung; Leerraum in der Suche zählt als einer. */
export function findHits(text: PageText, query: string, page: number): PdfHit[] {
  const needle = query.trim().replace(/\s+/g, ' ').toLowerCase()
  if (!needle) return []
  const all = joinText(text).all.toLowerCase()
  const hits: PdfHit[] = []
  for (let at = all.indexOf(needle); at >= 0; at = all.indexOf(needle, at + needle.length))
    hits.push({ page, start: at, end: at + needle.length })
  return hits
}

/** Treffer auf die Textstücke verteilt: Stück → Bereiche darin, in Reihenfolge und ohne Überschneidung. */
export function hitParts(
  text: PageText,
  hits: readonly PdfHit[],
  chosen: PdfHit | null,
): Map<number, { from: number; to: number; current: boolean }[]> {
  const { starts } = joinText(text)
  const parts = new Map<number, { from: number; to: number; current: boolean }[]>()
  for (const h of hits)
    for (let i = 0; i < starts.length; i++) {
      const from = Math.max(h.start - starts[i], 0)
      const to = Math.min(h.end - starts[i], text.strs[i].length)
      if (starts[i] >= h.end) break
      if (to <= from) continue
      const list = parts.get(i) ?? []
      list.push({ from, to, current: h === chosen })
      parts.set(i, list)
    }
  return parts
}
