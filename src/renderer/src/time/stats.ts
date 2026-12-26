import { addDays, BLOCK_GAP_MS, dayStart, HOUR, unionMs, type Interval } from '@shared/time'
import type { TimeBlock, TimeKind } from '@shared/types'
import { locale, t } from '@shared/i18n'

// Kennzahlen für Kalender und Report (reine Funktionen).

/** Name einer Art (Umsetzung, Planung, Eigene) in der UI-Sprache. */
export const kindLabel = (k: TimeKind): string => t(`time:kind.${k}`)

/** Kurzer Wochentag, 0 = Montag („Mo“, „Mon“). */
export function weekdayShort(i: number): string {
  // 1. Januar 2024 war ein Montag.
  return new Date(2024, 0, 1 + i).toLocaleDateString(locale(), { weekday: 'short' }).replace(/\.$/, '')
}

/** Tag des Monats wie im Kalenderkopf („7.“, „7“). */
export const dayOfMonth = (ms: number): string =>
  new Date(ms).toLocaleDateString(locale(), { day: 'numeric' })

const clip = (b: Interval, from: number, to: number): Interval => ({
  start: Math.max(b.start, from),
  end: Math.min(b.end, to),
})
const len = (i: Interval): number => Math.max(0, i.end - i.start)

export interface Summary {
  /** Deine Zeit: Vereinigung aller Blöcke. */
  total: number
  byKind: Record<TimeKind, number>
  /** Claude-Laufzeit (parallele Sessions addiert). */
  agent: number
  /** Agent-Zeit ÷ Zeit mit Claude (null ohne Claude-Blöcke). */
  leverage: number | null
  commits: number
  topics: number
  blocks: number
  /** Anteil der Zeit in Blöcken ≥ 45 Min. (0–1). */
  focus: number
}

export function summarize(blocks: TimeBlock[], from: number, to: number): Summary {
  const inRange = blocks.filter((b) => b.end > from && b.start < to)
  const byKind: Record<TimeKind, number> = { build: 0, plan: 0, manual: 0 }
  for (const k of Object.keys(byKind) as TimeKind[])
    byKind[k] = unionMs(
      inRange.filter((b) => b.kind === k),
      from,
      to,
    )
  const claude = inRange.filter((b) => b.kind !== 'manual')
  const claudeMs = unionMs(claude, from, to)
  const agent = claude.reduce((s, b) => {
    const full = b.end - b.start
    // agentMs anteilig, wenn der Block über den Zeitraum hinausragt
    return s + (full > 0 ? (b.agentMs * len(clip(b, from, to))) / full : 0)
  }, 0)
  const total = unionMs(inRange, from, to)
  const long = unionMs(
    inRange.filter((b) => b.end - b.start >= 45 * 60_000),
    from,
    to,
  )
  return {
    total,
    byKind,
    agent,
    leverage: claudeMs > 0 ? agent / claudeMs : null,
    commits: inRange.reduce((s, b) => s + b.commits.length, 0),
    topics: new Set(inRange.map((b) => b.topic).filter(Boolean)).size,
    blocks: inRange.length,
    focus: total > 0 ? long / total : 0,
  }
}

/** Veränderung gegenüber dem Vorzeitraum in Prozent (null, wenn es keinen Vergleich gibt). */
export function delta(cur: number, prev: number): number | null {
  if (prev <= 0) return null
  return Math.round(((cur - prev) / prev) * 100)
}

export interface DayBar {
  day: number
  /** Schlüssel (Art oder Projekt) → ms. */
  parts: Record<string, number>
  total: number
}

/** Tageswerte, aufgeteilt nach `keyOf` (Art oder Projekt); je Schlüssel als Vereinigung. */
export function dailyBars(
  blocks: TimeBlock[],
  from: number,
  to: number,
  keyOf: (b: TimeBlock) => string,
): DayBar[] {
  const days: DayBar[] = []
  for (let d = dayStart(from); d < to; d = addDays(d, 1)) {
    const e = addDays(d, 1)
    const inDay = blocks.filter((b) => b.end > d && b.start < e)
    const parts: Record<string, number> = {}
    for (const k of new Set(inDay.map(keyOf)))
      parts[k] = unionMs(
        inDay.filter((b) => keyOf(b) === k),
        d,
        e,
      )
    days.push({ day: d, parts, total: unionMs(inDay, d, e) })
  }
  return days
}

export interface TopicRow {
  topic: string | null
  ms: number
  blocks: number
  commits: number
  kinds: Record<TimeKind, number>
  groupIds: string[]
}

export function topicRows(blocks: TimeBlock[], from: number, to: number): TopicRow[] {
  const map = new Map<string | null, TimeBlock[]>()
  for (const b of blocks) {
    if (b.end <= from || b.start >= to) continue
    const list = map.get(b.topic) ?? []
    list.push(b)
    map.set(b.topic, list)
  }
  return [...map.entries()]
    .map(([topic, list]) => {
      const kinds: Record<TimeKind, number> = { build: 0, plan: 0, manual: 0 }
      for (const b of list) kinds[b.kind] += len(clip(b, from, to))
      return {
        topic,
        ms: unionMs(list, from, to),
        blocks: list.length,
        commits: list.reduce((s, b) => s + b.commits.length, 0),
        kinds,
        groupIds: [...new Set(list.map((b) => b.groupId))],
      }
    })
    .sort((a, b) => (a.topic === null ? 1 : b.topic === null ? -1 : b.ms - a.ms))
}

/** Minuten je Wochentag (0 = Montag) × Stunde, als Vereinigung. */
export function heatmap(blocks: TimeBlock[], from: number, to: number): number[][] {
  const grid = Array.from({ length: 7 }, () => Array<number>(24).fill(0))
  // Vereinigung bilden, dann auf Stunden verteilen.
  const xs = blocks
    .map((b) => clip(b, from, to))
    .filter((i) => i.end > i.start)
    .sort((a, b) => a.start - b.start)
  const merged: Interval[] = []
  for (const i of xs) {
    const last = merged.at(-1)
    if (last && i.start <= last.end) last.end = Math.max(last.end, i.end)
    else merged.push({ ...i })
  }
  for (const i of merged) {
    let t = i.start
    while (t < i.end) {
      const d = new Date(t)
      const hourEnd = new Date(d.getFullYear(), d.getMonth(), d.getDate(), d.getHours() + 1).getTime()
      const e = Math.min(hourEnd, i.end)
      grid[(d.getDay() + 6) % 7][d.getHours()] += (e - t) / 60_000
      t = e
    }
  }
  return grid
}

export interface Lane {
  block: TimeBlock
  start: number
  end: number
  lane: number
  lanes: number
}

/** Teile eines Tages: überlappende Blöcke (parallele Sessions) nebeneinander in Spuren. */
export function dayLanes(blocks: TimeBlock[], day: number, minMs = 0.25 * HOUR): Lane[] {
  const e = addDays(day, 1)
  const items = blocks
    .filter((b) => b.end > day && b.start < e)
    .map((b) => {
      const start = Math.max(b.start, day)
      // Mindesthöhe für die Darstellung, damit kurze Blöcke klickbar bleiben.
      const end = Math.max(Math.min(b.end, e), start + minMs)
      return { block: b, start, end, lane: 0, lanes: 1 }
    })
    .sort((a, b) => a.start - b.start || b.end - a.end)
  let cluster: Lane[] = []
  let clusterEnd = -Infinity
  const flush = (): void => {
    const n = Math.max(1, ...cluster.map((c) => c.lane + 1))
    for (const c of cluster) c.lanes = n
    cluster = []
  }
  for (const it of items) {
    if (it.start >= clusterEnd) {
      flush()
      clusterEnd = -Infinity
    }
    const used = new Set(cluster.filter((c) => c.end > it.start).map((c) => c.lane))
    let lane = 0
    while (used.has(lane)) lane++
    it.lane = lane
    cluster.push(it)
    clusterEnd = Math.max(clusterEnd, it.end)
  }
  flush()
  return items
}

/**
 * Bündelt Claude-Blöcke eines Projekts, die sich überlappen oder kurz aufeinander folgen (parallele Sessions),
 * zu einer Arbeitsphase – für den Überblick im Kalender. Eigene Einträge bleiben einzeln.
 */
export function bundle(blocks: TimeBlock[]): TimeBlock[] {
  const out: TimeBlock[] = blocks.filter((b) => b.kind === 'manual')
  const byGroup = new Map<string, TimeBlock[]>()
  for (const b of blocks) {
    if (b.kind === 'manual') continue
    byGroup.set(b.groupId, [...(byGroup.get(b.groupId) ?? []), b])
  }
  for (const list of byGroup.values()) {
    list.sort((a, b) => a.start - b.start)
    let cur: TimeBlock[] = []
    let end = -Infinity
    const flush = (): void => {
      if (cur.length === 1) out.push(cur[0])
      else if (cur.length > 1) out.push(merge(cur))
      cur = []
    }
    for (const b of list) {
      if (b.start - end > BLOCK_GAP_MS) {
        flush()
        end = -Infinity
      }
      cur.push(b)
      end = Math.max(end, b.end)
    }
    flush()
  }
  return out.sort((a, b) => a.start - b.start)
}

function merge(list: TimeBlock[]): TimeBlock {
  const dur = (b: TimeBlock): number => b.end - b.start
  const longest = [...list].sort((a, b) => dur(b) - dur(a))[0]
  const others = new Set(list.map((b) => b.title)).size - 1
  const kindMs = { build: 0, plan: 0, manual: 0 }
  const topicMs = new Map<string, number>()
  for (const b of list) {
    kindMs[b.kind] += dur(b)
    if (b.topic) topicMs.set(b.topic, (topicMs.get(b.topic) ?? 0) + dur(b))
  }
  return {
    id: `bundle:${list[0].id}`,
    groupId: list[0].groupId,
    sessionId: null,
    kind: kindMs.plan > kindMs.build ? 'plan' : 'build',
    topic: [...topicMs.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null,
    start: Math.min(...list.map((b) => b.start)),
    end: Math.max(...list.map((b) => b.end)),
    agentMs: list.reduce((s, b) => s + b.agentMs, 0),
    // Eine Phase aus mehreren Themen heißt nicht nur wie ihr längster Block: „… +2“ zeigt, dass mehr darin steckt.
    title: others > 0 ? `${longest.title} +${others}` : longest.title,
    description: list.map((b) => b.title).join('\n'),
    source: 'auto',
    commits: list.flatMap((b) => b.commits).sort((a, b) => a.at - b.at),
    files: list.reduce((s, b) => s + b.files, 0),
    prompts: list.reduce((s, b) => s + b.prompts, 0),
    open: list.some((b) => b.open),
    transcript: list.some((b) => b.transcript),
    members: list,
  }
}
