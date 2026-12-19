import { useEffect, useRef, useState } from 'react'
import type { TabGroup } from '@shared/types'
import { ProjectMark } from '../project/mark'

/** So nah (px) am Zeichen gilt die Maus als „in der Ecke“. */
const NEAR = 32

/**
 * Symbol des Projekts als Wasserzeichen im Terminal. Deutlicher, solange die Maus in seiner Ecke ist, und kurz nach
 * jedem Tab-Wechsel (CSS-Animation, neu je `tabId`). Es fängt selbst keine Maus ab, daher hört es am Terminal mit.
 */
export function Watermark({ group, tabId }: { group: TabGroup; tabId: string | null }): React.JSX.Element {
  const ref = useRef<HTMLDivElement>(null)
  const [near, setNear] = useState(false)
  useEffect(() => {
    const area = ref.current?.parentElement
    if (!area) return
    const move = (e: MouseEvent): void => {
      const r = ref.current?.getBoundingClientRect()
      setNear(!!r && e.clientX >= r.left - NEAR && e.clientY <= r.bottom + NEAR)
    }
    const leave = (): void => setNear(false)
    area.addEventListener('mousemove', move)
    area.addEventListener('mouseleave', leave)
    return () => {
      area.removeEventListener('mousemove', move)
      area.removeEventListener('mouseleave', leave)
    }
  }, [])
  return (
    <div ref={ref} className={`term-watermark ${near ? 'near' : ''}`} aria-hidden="true">
      <div key={tabId} className="term-watermark-flash">
        <ProjectMark group={group} size="lg" />
      </div>
    </div>
  )
}
