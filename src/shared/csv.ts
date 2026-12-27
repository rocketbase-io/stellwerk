// CSV/TSV für die Tabellen-Vorschau im Editor (`renderer/editor/CsvView.tsx`): reine Rechnung.

export interface CsvTable {
  /** Erste Zeile der Datei. */
  header: string[]
  rows: string[][]
  delimiter: string
  /** Breiteste Zeile; kürzere Zeilen haben weniger Zellen. */
  columns: number
}

const CANDIDATES = [',', ';', '\t', '|']

/**
 * Trennzeichen aus den ersten Zeilen: das Zeichen, das (außerhalb von Anführungszeichen) in jeder Zeile gleich oft
 * steht, sonst das häufigste. `.tsv` ist immer Tabulator.
 */
export function detectDelimiter(text: string, path = ''): string {
  if (/\.tsv$/i.test(path)) return '\t'
  const lines: Record<string, number>[] = []
  let counts: Record<string, number> = {}
  let quoted = false
  for (let i = 0; i < text.length && lines.length < 20; i++) {
    const c = text[i]
    if (c === '"') quoted = !quoted
    else if (quoted) continue
    else if (c === '\n') {
      lines.push(counts)
      counts = {}
    } else if (CANDIDATES.includes(c)) counts[c] = (counts[c] ?? 0) + 1
  }
  if (Object.keys(counts).length || !lines.length) lines.push(counts)
  let best = ','
  let bestScore = 0
  for (const d of CANDIDATES) {
    const per = lines.map((l) => l[d] ?? 0)
    const total = per.reduce((a, b) => a + b, 0)
    if (!total) continue
    const steady = per.every((n) => n === per[0])
    const score = total * (steady ? 1000 : 1)
    if (score > bestScore) {
      best = d
      bestScore = score
    }
  }
  return best
}

/** Zerlegt nach RFC 4180: Felder in Anführungszeichen dürfen Trennzeichen, Zeilenumbrüche und `""` enthalten. */
export function parseCsv(text: string, delimiter = detectDelimiter(text)): CsvTable {
  const all: string[][] = []
  let row: string[] = []
  let cell = ''
  let quoted = false
  let i = text.charCodeAt(0) === 0xfeff ? 1 : 0
  const endRow = (): void => {
    row.push(cell)
    cell = ''
    // Leerzeilen (auch die nach dem letzten Umbruch) sind keine Zeile.
    if (row.length > 1 || row[0] !== '') all.push(row)
    row = []
  }
  for (; i < text.length; i++) {
    const c = text[i]
    if (quoted) {
      if (c !== '"') cell += c
      else if (text[i + 1] === '"') {
        cell += '"'
        i++
      } else quoted = false
    } else if (c === '"' && cell === '') quoted = true
    else if (c === delimiter) {
      row.push(cell)
      cell = ''
    } else if (c === '\n') endRow()
    else if (c === '\r') {
      if (text[i + 1] !== '\n') endRow()
    } else cell += c
  }
  if (cell !== '' || row.length) endRow()
  const [header = [], ...rows] = all
  return { header, rows, delimiter, columns: all.reduce((n, r) => Math.max(n, r.length), 0) }
}

/** Zahl einer Zelle (`1234.5`, `1.234,5`, `12 %`, `-3`); NaN = keine Zahl. */
export function cellNumber(value: string): number {
  const v = value.trim().replace(/\s*%$/, '')
  if (!v || !/^[-+]?[\d.,']*\d[\d.,']*(e[-+]?\d+)?$/i.test(v)) return NaN
  const plain = v.replace(/'/g, '')
  const comma = plain.lastIndexOf(',')
  const dot = plain.lastIndexOf('.')
  // Das hintere von Punkt und Komma trennt die Nachkommastellen; ein einzelnes Komma auch (deutsche Schreibweise).
  if (comma > dot) return Number(plain.replace(/\./g, '').replace(',', '.'))
  return Number(plain.replace(/,/g, ''))
}

/** Sortiert nach einer Spalte: Zahlen vor Text, Leeres ans Ende; gleiche Werte behalten ihre Reihenfolge. */
export function sortRows(rows: readonly string[][], col: number, dir: 1 | -1): string[][] {
  const text = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })
  return [...rows].sort((a, b) => {
    const x = a[col] ?? ''
    const y = b[col] ?? ''
    if (x === '' || y === '') return x === y ? 0 : x === '' ? 1 : -1
    const nx = cellNumber(x)
    const ny = cellNumber(y)
    const xNum = !Number.isNaN(nx)
    const yNum = !Number.isNaN(ny)
    if (xNum && yNum) return (nx - ny) * dir
    if (xNum !== yNum) return xNum ? -1 : 1
    return text.compare(x, y) * dir
  })
}
