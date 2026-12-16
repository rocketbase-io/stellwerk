/** Eine Zeile des Commit-Graphen: wo der Punkt sitzt und welche Linien durch die Zeile laufen. */
export interface GraphRow {
  /** Spur des Commits. */
  col: number
  /** Farbnummer der Spur (0 … colors-1). */
  color: number
  /** Von oben kommt eine Linie am Punkt an (der Commit hat ein Kind in der Liste). */
  top: boolean
  /** Andere Spuren, die an diesem Commit enden (Branches, die hier abzweigen): Linie von oben zum Punkt. */
  joins: { lane: number; color: number }[]
  /** Spuren, die an diesem Commit vorbeilaufen. */
  through: { lane: number; color: number }[]
  /** Linien vom Punkt nach unten zu den Eltern (Spur am unteren Rand). */
  out: { lane: number; color: number }[]
  /** Anzahl belegter Spuren in dieser Zeile (für die Breite). */
  lanes: number
}

interface Lane {
  hash: string
  color: number
}

/**
 * Ordnet Commits (neueste zuerst, Kinder vor Eltern – wie `git log --date-order`) in Spuren an. Jede Spur wartet
 * auf einen Commit; der erste Elternteil bleibt in der Spur des Kindes (so läuft eine Linie gerade durch), weitere
 * bekommen eine eigene (ein Merge). Warten mehrere Spuren auf denselben Commit, enden sie alle dort (Abzweig).
 */
export function layoutGraph(commits: { hash: string; parents: string[] }[], colors = 6): GraphRow[] {
  const lanes: (Lane | null)[] = []
  let next = 0
  const free = (): number => {
    const i = lanes.indexOf(null)
    return i < 0 ? lanes.length : i
  }
  return commits.map((c) => {
    const waiting = lanes.flatMap((l, lane) => (l?.hash === c.hash ? [lane] : []))
    const top = waiting.length > 0
    const col = top ? waiting[0] : free()
    const color = top ? lanes[col]!.color : next++ % colors
    const before = Math.max(lanes.length, col + 1)
    const joins = waiting.slice(1).map((lane) => ({ lane, color: lanes[lane]!.color }))
    for (const lane of waiting) lanes[lane] = null
    const through: GraphRow['through'] = []
    lanes.forEach((l, lane) => {
      if (l) through.push({ lane, color: l.color })
    })
    const out: GraphRow['out'] = []
    c.parents.forEach((p, k) => {
      if (k === 0) {
        lanes[col] = { hash: p, color }
        out.push({ lane: col, color })
        return
      }
      // Merge: läuft schon eine Spur zu diesem Elternteil, dorthin; sonst eine neue.
      let lane = lanes.findIndex((l) => l?.hash === p)
      if (lane < 0) {
        lane = free()
        lanes[lane] = { hash: p, color: next++ % colors }
      }
      out.push({ lane, color: lanes[lane]!.color })
    })
    while (lanes.length && lanes[lanes.length - 1] === null) lanes.pop()
    return { col, color, top, joins, through, out, lanes: Math.max(before, lanes.length) }
  })
}
