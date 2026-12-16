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
    void window.stellwerk.timeBlocks({ from, to, groupId }).then((b) => {
      if (n !== seq.current) return
      setBlocks(b)
    })
  }, [from, to, groupId])

  useEffect(() => {
    reload()
    return window.stellwerk.onTimeChanged(reload)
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

// ---------- Farben ----------
// CSS-Variablen aus theme.css: die Linienfarben des Erscheinungsbilds, je Modus auf ≥ 3:1 nachgezogen
// (test/colors.test.ts). Verwendet nur in CSS (inline-Style, color-mix).

export const KIND_COLOR: Record<TimeKind, string> = {
  build: 'var(--viz-3)',
  plan: 'var(--viz-1)',
  manual: 'var(--viz-2)',
}

const PROJECT_COLORS = Array.from({ length: 7 }, (_, i) => `var(--viz-${i + 1})`)
const OTHER_COLOR = 'var(--viz-other)'

/** Farbe eines Projekts: Linienfarben in fester Reihenfolge der Gruppen, ab der achten grau („weitere“). */
export function projectColor(groups: TabGroup[], groupId: string): string {
  const i = groups.findIndex((g) => g.id === groupId)
  return i >= 0 && i < PROJECT_COLORS.length ? PROJECT_COLORS[i] : OTHER_COLOR
}
