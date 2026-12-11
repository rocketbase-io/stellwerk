import type { PeerMessage, TabState } from './types'

// Nachrichten zwischen Claude-Sessions einer Gruppe – genutzt von Main (Hook-Kontext) und Renderer (Header).

/** Name, unter dem eine Session per SendMessage erreichbar ist. */
export const sessionName = (t: TabState): string | null => t.claude?.name ?? null

export interface GroupMessage extends PeerMessage {
  from: string
  to: string
}

/** Nachrichten aller Sessions, doppelte (beim Sender und beim Empfänger) zusammengefasst, älteste zuerst. */
export function groupMessages(tabs: TabState[]): GroupMessage[] {
  const seen = new Set<string>()
  const out: GroupMessage[] = []
  for (const t of tabs) {
    const own = sessionName(t) ?? t.claude?.title ?? '?'
    for (const m of t.claude?.messages ?? []) {
      const from = m.direction === 'out' ? own : m.peer
      const to = m.direction === 'out' ? m.peer : own
      const key = `${from}|${to}|${m.text.slice(0, 200)}`
      if (seen.has(key)) continue
      seen.add(key)
      out.push({ ...m, from, to })
    }
  }
  return out.sort((a, b) => a.at - b.at)
}

export const hhmm = (at: number): string => {
  const d = new Date(at)
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}
