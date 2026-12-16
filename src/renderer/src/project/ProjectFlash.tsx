import { useEffect, useRef, useState } from 'react'
import type { TabGroup } from '@shared/types'
import { ProjectMark } from './mark'

/** So lange steht das Schild (die Ausblendung steckt in der CSS-Animation `.project-flash`). */
const SHOW_MS = 1100

/**
 * Kurzes Schild mitten im Inhalt, wenn der aktive Tab zu einem anderen Projekt gehört als eben noch – Wechsel
 * innerhalb eines Projekts bleiben ruhig, damit man das Schild weiter bemerkt.
 */
export function ProjectFlash({ group }: { group: TabGroup | null }): React.JSX.Element | null {
  const [shown, setShown] = useState<{ n: number; group: TabGroup } | null>(null)
  const prev = useRef<string | null | undefined>(undefined)
  const id = group?.id ?? null

  useEffect(() => {
    const before = prev.current
    prev.current = id
    const g = group
    // Erster Stand nach dem Start, ohne Projekt oder gleiches Projekt: kein Schild.
    if (before === undefined || !g || id === before) return
    setShown((s) => ({ n: (s?.n ?? 0) + 1, group: g }))
    const timer = setTimeout(() => setShown(null), SHOW_MS)
    return () => clearTimeout(timer)
    // Nur ein Wechsel des Projekts zählt, nicht jedes neue Gruppen-Objekt (Poll alle 1,5 s).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id])

  if (!shown) return null
  return (
    <div key={shown.n} className="project-flash" data-pc={shown.group.color} aria-hidden="true">
      <ProjectMark group={shown.group} size="lg" />
      <span className="project-flash-name">{shown.group.name}</span>
    </div>
  )
}
