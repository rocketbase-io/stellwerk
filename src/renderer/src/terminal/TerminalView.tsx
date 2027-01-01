import { useEffect, useRef, useState } from 'react'
import { attach, fitTerm, focusTerm, pasteFiles } from './registry'

const hasFiles = (e: React.DragEvent): boolean => e.dataTransfer.types.includes('Files')

export function TerminalView({ id, active }: { id: string; active: boolean }): React.JSX.Element {
  const ref = useRef<HTMLDivElement>(null)
  const [dropHover, setDropHover] = useState(false)

  useEffect(() => {
    const el = ref.current
    if (!el) return
    attach(id, el, false)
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
    // Das Terminal kann zwischendurch im Panel der Editor-Sicht gehangen haben – zurückholen.
    if (ref.current) attach(id, ref.current)
    const frame = requestAnimationFrame(() => {
      fitTerm(id)
      focusTerm(id)
    })
    return () => cancelAnimationFrame(frame)
  }, [id, active])

  return (
    <div
      ref={ref}
      className={`term-pane ${active ? 'active' : ''} ${dropHover ? 'drop-hover' : ''}`}
      onMouseDown={() => focusTerm(id)}
      onDragOver={(e) => {
        if (!hasFiles(e)) return
        e.preventDefault()
        e.dataTransfer.dropEffect = 'copy'
        setDropHover(true)
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDropHover(false)
      }}
      onDrop={(e) => {
        setDropHover(false)
        if (!hasFiles(e)) return
        e.preventDefault()
        pasteFiles(id, e.dataTransfer.files)
      }}
    />
  )
}
