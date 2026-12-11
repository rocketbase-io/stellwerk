export interface FuzzyMatch {
  path: string
  score: number
  /** Indizes der getroffenen Zeichen in `path`. */
  hits: number[]
}

const isSep = (c: string): boolean => c === '/' || c === '-' || c === '_' || c === '.' || c === ' '

/**
 * Fuzzy-Treffer wie in VS Codes ⌘P: alle Zeichen der Suche in Reihenfolge; Bonus für Treffer im Dateinamen,
 * am Wortanfang und direkt aufeinanderfolgend. null = kein Treffer.
 */
export function fuzzyMatch(query: string, path: string): FuzzyMatch | null {
  const q = query.replace(/\s+/g, '').toLowerCase()
  if (!q) return { path, score: 0, hits: [] }
  const lower = path.toLowerCase()
  const nameStart = path.lastIndexOf('/') + 1

  // Erst versuchen, möglichst viel im Dateinamen zu treffen (von hinten), sonst von vorn.
  const hits: number[] = []
  let qi = q.length - 1
  for (let i = lower.length - 1; i >= 0 && qi >= 0; i--) {
    if (lower[i] === q[qi]) {
      hits.unshift(i)
      qi--
    }
  }
  if (qi >= 0) return null

  let score = 0
  for (let k = 0; k < hits.length; k++) {
    const i = hits[k]
    score += 1
    if (i >= nameStart) score += 2
    if (
      i === nameStart ||
      i === 0 ||
      isSep(path[i - 1]) ||
      (path[i] !== lower[i] && path[i - 1] === lower[i - 1])
    )
      score += 3
    if (k > 0 && hits[k - 1] === i - 1) score += 4
  }
  // Exakter Teilstring im Dateinamen schlägt alles.
  const name = lower.slice(nameStart)
  const sub = name.indexOf(q)
  if (sub >= 0) {
    score += 20 + (sub === 0 ? 10 : 0)
    hits.length = 0
    for (let i = 0; i < q.length; i++) hits.push(nameStart + sub + i)
  }
  score -= path.length * 0.02
  return { path, score, hits }
}

export function fuzzyFilter(query: string, paths: string[], limit = 60): FuzzyMatch[] {
  const out: FuzzyMatch[] = []
  for (const p of paths) {
    const m = fuzzyMatch(query, p)
    if (m) out.push(m)
  }
  out.sort((a, b) => b.score - a.score || a.path.length - b.path.length)
  return out.slice(0, limit)
}
