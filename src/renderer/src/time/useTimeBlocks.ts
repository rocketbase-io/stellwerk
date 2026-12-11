import { useCallback, useEffect, useRef, useState } from 'react'
import type { TabGroup, TimeBlock, TimeKind } from '@shared/types'

/** Lädt die Blöcke für [from, to) (optional einer Gruppe) und lädt bei neuer Aktivität nach. */
export function useTimeBlocks(
  from: number,
  to: number,
  groupId?: string,
): { blocks: TimeBlock[]; reload: () => void } {
  const [blocks, setBlocks] = useState<TimeBlock[]>([])
  const seq = useRef(0)

  const reload = useCallback(() => {
    const n = ++seq.current
    void window.pitstop.timeBlocks({ from, to, groupId }).then((b) => {
      if (n !== seq.current) return
      setBlocks(b)
    })
  }, [from, to, groupId])

  useEffect(() => {
    reload()
    return window.pitstop.onTimeChanged(reload)
  }, [reload])

  return { blocks, reload }
}

/** Aktuelle Zeit, minütlich aktualisiert (statt `Date.now()` im Rendern). */
export function useNow(): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 60_000)
    return () => clearInterval(t)
  }, [])
  return now
}

// ---------- Farben (validiert gegen den dunklen Hintergrund, siehe dataviz-Skill) ----------

export const KIND_COLOR: Record<TimeKind, string> = {
  build: '#00a888',
  plan: '#338ced',
  manual: '#e76624',
}

const PROJECT_COLORS = [
  '#338ced',
  '#e76624',
  '#00a888',
  '#d28e05',
  '#e24d8b',
  '#0aac23',
  '#9887ef',
  '#eb6263',
]
const OTHER_COLOR = '#6f7d73'

/** Farbe eines Projekts: feste Reihenfolge der Gruppen, ab der neunten grau („weitere“). */
export function projectColor(groups: TabGroup[], groupId: string): string {
  const i = groups.findIndex((g) => g.id === groupId)
  return i >= 0 && i < PROJECT_COLORS.length ? PROJECT_COLORS[i] : OTHER_COLOR
}
