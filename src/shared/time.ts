// Zeit-Hilfen für Main und Renderer.

export const MIN = 60_000
export const HOUR = 60 * MIN
export const DAY = 24 * HOUR

/** Pausen bis hierhin zählen zum Arbeitsblock. */
export const BLOCK_GAP_MS = 15 * MIN

export interface Interval {
  start: number
  end: number
}

/** Gesamtlänge der Vereinigung (parallele Blöcke zählen einmal), optional auf [from, to) beschnitten. */
export function unionMs(items: Interval[], from = -Infinity, to = Infinity): number {
  const xs = items
    .map((i) => ({ start: Math.max(i.start, from), end: Math.min(i.end, to) }))
    .filter((i) => i.end > i.start)
    .sort((a, b) => a.start - b.start)
  let total = 0
  let curS = -Infinity
  let curE = -Infinity
  for (const i of xs) {
    if (i.start > curE) {
      if (curE > curS) total += curE - curS
      curS = i.start
      curE = i.end
    } else if (i.end > curE) curE = i.end
  }
  if (curE > curS) total += curE - curS
  return total
}

/** `2 h 05`, `45 min`, `0 min`. */
export function formatHours(ms: number): string {
  const min = Math.round(ms / MIN)
  if (min < 60) return `${min} min`
  return `${Math.floor(min / 60)} h ${String(min % 60).padStart(2, '0')}`
}

/** Montag 0:00 der Woche von `t` (lokale Zeit). */
export function weekStart(t: number): number {
  const d = new Date(t)
  d.setHours(0, 0, 0, 0)
  d.setDate(d.getDate() - ((d.getDay() + 6) % 7))
  return d.getTime()
}

export function addDays(t: number, n: number): number {
  const d = new Date(t)
  d.setDate(d.getDate() + n)
  return d.getTime()
}

export function dayStart(t: number): number {
  const d = new Date(t)
  d.setHours(0, 0, 0, 0)
  return d.getTime()
}

/** ISO-Kalenderwoche. */
export function isoWeek(t: number): number {
  const d = new Date(t)
  d.setHours(0, 0, 0, 0)
  d.setDate(d.getDate() + 3 - ((d.getDay() + 6) % 7))
  const jan4 = new Date(d.getFullYear(), 0, 4)
  return 1 + Math.round(((d.getTime() - jan4.getTime()) / DAY - 3 + ((jan4.getDay() + 6) % 7)) / 7)
}

export function hhmm(t: number): string {
  const d = new Date(t)
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}
