import { useMemo, useState } from 'react'
import { addDays, formatHours, unionMs, weekStart } from '@shared/time'
import { useTimeBlocks } from './useTimeBlocks'
import { TimeIcon } from './TimeIcon'

/** Eintrag in der Seitenleiste: Gesamt-Zeiterfassung mit der Summe dieser Woche. */
export function TimeEntry({ active, onOpen }: { active: boolean; onOpen(): void }): React.JSX.Element {
  const [from] = useState(() => weekStart(Date.now()))
  const to = addDays(from, 7)
  const { blocks } = useTimeBlocks(from, to)
  const total = useMemo(() => unionMs(blocks, from, to), [blocks, from, to])
  const live = blocks.some((b) => b.open)
  return (
    <button
      className={`time-entry ${active ? 'active' : ''}`}
      onClick={onOpen}
      title="Zeiterfassung über alle Projekte"
    >
      <span className="te-icon">
        <TimeIcon size={16} live={live} />
      </span>
      <span className="te-label">Zeiterfassung</span>
      {live && <span className="te-live" title="Gerade wird gearbeitet" />}
      <span className="te-total">{total > 0 ? `${formatHours(total)} diese Woche` : 'diese Woche –'}</span>
    </button>
  )
}
