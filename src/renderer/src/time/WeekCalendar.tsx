import { useLayoutEffect, useRef, useState } from 'react'
import { addDays, dayStart, formatHours, hhmm, HOUR, MIN, unionMs } from '@shared/time'
import type { TabGroup, TimeBlock } from '@shared/types'
import { dayLanes, KIND_LABEL } from './stats'
import { KIND_COLOR, projectColor, useNow } from './useTimeBlocks'

/** Mindesthöhe einer Stunde; ist mehr Platz da, wachsen die Stunden, bis das Raster die Höhe füllt. */
const MIN_HOUR_PX = 48
const SNAP = 15 * MIN
const WEEKDAYS = ['Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So']

interface Props {
  blocks: TimeBlock[]
  /** Montag 0:00. */
  from: number
  groups: TabGroup[]
  colorBy: 'kind' | 'project'
  selectedId: string | null
  onSelect(id: string | null): void
  /** Freie Fläche aufgezogen → neuer eigener Eintrag. */
  onDraft(start: number, end: number): void
  /** Eigener Eintrag verschoben oder in der Länge geändert. */
  onMoveManual(id: string, start: number, end: number): void
  draft: { start: number; end: number } | null
}

type Drag =
  | { kind: 'create'; day: number; anchor: number; start: number; end: number }
  | {
      kind: 'move' | 'resize'
      id: string
      y0: number
      start0: number
      end0: number
      start: number
      end: number
    }

const snap = (t: number): number => Math.round(t / SNAP) * SNAP

export function WeekCalendar(p: Props): React.JSX.Element {
  const days = Array.from({ length: 7 }, (_, i) => addDays(p.from, i))
  const weekEnd = addDays(p.from, 7)
  const now = useNow()
  const [drag, setDrag] = useState<Drag | null>(null)
  const dragRef = useRef<Drag | null>(null)
  const bodyRef = useRef<HTMLDivElement>(null)
  const [bodyH, setBodyH] = useState(0)

  useLayoutEffect(() => {
    const el = bodyRef.current
    if (!el) return
    const ro = new ResizeObserver(() => setBodyH(el.clientHeight))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  // Stundenbereich: mindestens 8–19 Uhr, erweitert auf die früheste/späteste Aktivität der Woche.
  let minH = 8
  let maxH = 19
  for (const b of p.blocks) {
    if (b.end <= p.from || b.start >= weekEnd) continue
    const s = new Date(Math.max(b.start, p.from))
    const e = new Date(Math.min(b.end, weekEnd - 1))
    if (dayStart(s.getTime()) === dayStart(e.getTime())) {
      minH = Math.min(minH, s.getHours())
      maxH = Math.max(maxH, e.getHours() + 1)
    } else {
      minH = 0
      maxH = 24
    }
  }
  const hours = Array.from({ length: maxH - minH }, (_, i) => minH + i)
  const HOUR_PX = Math.max(MIN_HOUR_PX, bodyH / hours.length)
  const yOf = (t: number, day: number): number => ((t - day) / HOUR - minH) * HOUR_PX
  const tOf = (y: number, day: number): number => day + (y / HOUR_PX + minH) * HOUR

  const colorOf = (b: TimeBlock): string =>
    p.colorBy === 'kind' ? KIND_COLOR[b.kind] : projectColor(p.groups, b.groupId)
  const groupName = (id: string): string => p.groups.find((g) => g.id === id)?.name ?? '–'

  const startDrag = (d: Drag): void => {
    dragRef.current = d
    setDrag(d)
    const move = (ev: MouseEvent): void => {
      const cur = dragRef.current
      if (!cur) return
      let next: Drag
      if (cur.kind === 'create') {
        const col = bodyRef.current?.querySelector<HTMLElement>(`[data-day="${cur.day}"]`)
        if (!col) return
        const t = snap(tOf(ev.clientY - col.getBoundingClientRect().top, cur.day))
        next = { ...cur, start: Math.min(cur.anchor, t), end: Math.max(cur.anchor, t) }
      } else {
        const dt = snap(((ev.clientY - cur.y0) / HOUR_PX) * HOUR)
        next =
          cur.kind === 'move'
            ? { ...cur, start: cur.start0 + dt, end: cur.end0 + dt }
            : { ...cur, end: Math.max(cur.start0 + SNAP, cur.end0 + dt) }
      }
      dragRef.current = next
      setDrag(next)
    }
    const up = (): void => {
      window.removeEventListener('mousemove', move)
      window.removeEventListener('mouseup', up)
      const cur = dragRef.current
      dragRef.current = null
      setDrag(null)
      if (!cur) return
      if (cur.kind === 'create') {
        if (cur.end - cur.start >= SNAP) p.onDraft(cur.start, cur.end)
        else p.onSelect(null)
      } else if (cur.start !== cur.start0 || cur.end !== cur.end0) p.onMoveManual(cur.id, cur.start, cur.end)
      else p.onSelect(cur.id)
    }
    window.addEventListener('mousemove', move)
    window.addEventListener('mouseup', up)
  }

  // Eigene Einträge während des Ziehens an der neuen Stelle zeigen.
  const shown = p.blocks.map((b) =>
    drag && drag.kind !== 'create' && drag.id === b.id ? { ...b, start: drag.start, end: drag.end } : b,
  )
  const ghost = drag?.kind === 'create' ? drag : p.draft

  return (
    <div className="cal">
      <div className="cal-head">
        <div className="cal-gutter" />
        {days.map((d, i) => {
          const total = unionMs(shown, d, addDays(d, 1))
          const today = dayStart(now) === d
          return (
            <div key={d} className={`cal-day-head ${today ? 'today' : ''}`}>
              <span className="cal-wd">{WEEKDAYS[i]}</span>
              <span className="cal-date">{new Date(d).getDate()}.</span>
              <span className={`cal-day-total ${total ? '' : 'none'}`}>
                {total ? formatHours(total) : '–'}
              </span>
            </div>
          )
        })}
      </div>
      <div className="cal-body" ref={bodyRef}>
        <div className="cal-grid" style={{ height: hours.length * HOUR_PX }}>
          <div className="cal-gutter">
            {hours.map((h) => (
              <span key={h} className="cal-hour" style={{ top: (h - minH) * HOUR_PX }}>
                {String(h).padStart(2, '0')}
              </span>
            ))}
          </div>
          {days.map((d) => {
            const today = dayStart(now) === d
            return (
              <div
                key={d}
                data-day={d}
                className={`cal-col ${today ? 'today' : ''} ${new Date(d).getDay() % 6 === 0 ? 'weekend' : ''}`}
                style={{ backgroundSize: `100% ${HOUR_PX}px` }}
                onMouseDown={(e) => {
                  if (e.button !== 0 || e.target !== e.currentTarget) return
                  e.preventDefault()
                  const t = snap(tOf(e.clientY - e.currentTarget.getBoundingClientRect().top, d))
                  startDrag({ kind: 'create', day: d, anchor: t, start: t, end: t })
                }}
              >
                {dayLanes(shown, d).map((l) => {
                  const b = l.block
                  const top = yOf(l.start, d)
                  const height = Math.max(14, yOf(l.end, d) - top - 2)
                  const manual = b.kind === 'manual'
                  return (
                    <div
                      key={b.id}
                      className={`cal-block k-${b.kind} ${p.colorBy === 'project' ? 'by-project' : ''} ${
                        p.selectedId === b.id ? 'selected' : ''
                      } ${b.open ? 'open' : ''} ${height < 34 ? 'tiny' : ''}`}
                      style={
                        {
                          top,
                          height,
                          left: `calc(${(l.lane / l.lanes) * 100}% + 2px)`,
                          width: `calc(${100 / l.lanes}% - 4px)`,
                          '--c': colorOf(b),
                        } as React.CSSProperties
                      }
                      title={`${b.title}\n${hhmm(b.start)}–${hhmm(b.end)} · ${formatHours(b.end - b.start)} · ${
                        KIND_LABEL[b.kind]
                      }${p.colorBy === 'project' ? ` · ${groupName(b.groupId)}` : ''}${b.topic ? ` · ${b.topic}` : ''}`}
                      onMouseDown={(e) => {
                        if (e.button !== 0) return
                        e.stopPropagation()
                        if (!manual) return
                        e.preventDefault()
                        const resize = (e.target as HTMLElement).classList.contains('cal-resize')
                        startDrag({
                          kind: resize ? 'resize' : 'move',
                          id: b.id,
                          y0: e.clientY,
                          start0: b.start,
                          end0: b.end,
                          start: b.start,
                          end: b.end,
                        })
                      }}
                      onClick={() => !manual && p.onSelect(b.id)}
                    >
                      <span className="cal-block-title">{b.title}</span>
                      {height >= 34 && (
                        <span className="cal-block-meta">
                          {hhmm(b.start)}–{hhmm(b.end)}
                          {b.topic && <span className="cal-topic">{b.topic}</span>}
                        </span>
                      )}
                      {manual && <span className="cal-resize" />}
                    </div>
                  )
                })}
                {ghost && ghost.start >= d && ghost.start < addDays(d, 1) && ghost.end > ghost.start && (
                  <div
                    className="cal-ghost"
                    style={{ top: yOf(ghost.start, d), height: yOf(ghost.end, d) - yOf(ghost.start, d) }}
                  >
                    {hhmm(ghost.start)}–{hhmm(ghost.end)}
                  </div>
                )}
                {today && now >= d + minH * HOUR && now < d + maxH * HOUR && (
                  <div className="cal-now" style={{ top: yOf(now, d) }} />
                )}
              </div>
            )
          })}
        </div>
      </div>
    </div>
  )
}
