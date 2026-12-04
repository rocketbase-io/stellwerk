import { useEffect, useRef } from 'react'
import { attach, fitTerm, focusTerm } from './registry'

export function TerminalView({ id, active }: { id: string; active: boolean }): React.JSX.Element {
  const ref = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const el = ref.current
    if (!el) return
    attach(id, el)
    let frame = 0
    const ro = new ResizeObserver(() => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => fitTerm(id))
    })
    ro.observe(el)
    return () => {
      cancelAnimationFrame(frame)
      ro.disconnect()
    }
  }, [id])

  useEffect(() => {
    if (!active) return
    const frame = requestAnimationFrame(() => {
      fitTerm(id)
      focusTerm(id)
    })
    return () => cancelAnimationFrame(frame)
  }, [id, active])

  return <div ref={ref} className={`term-pane ${active ? 'active' : ''}`} onMouseDown={() => focusTerm(id)} />
}
