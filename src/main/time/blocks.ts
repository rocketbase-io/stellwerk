import { basename } from 'node:path'
import { findTickets, type SessionActivity, type Turn } from '../claude/activity'
import type { SessionSpan } from '../store'
import { BLOCK_GAP_MS, MIN } from '@shared/time'
import type { TimeCommit } from '@shared/types'
import { t } from '@shared/i18n'

// Turns → Arbeitsblöcke (reine Funktionen).

/** Kürzere Planungs-Abschnitte zwischen Umsetzung zählen als Umsetzung. */
export const MINI_PLAN_MS = 2 * MIN
/** Spielraum, weil die Spans nur alle paar Sekunden verlängert werden. */
const SPAN_TOLERANCE_MS = 2 * MIN

export interface RawBlock {
  id: string
  groupId: string
  sessionId: string
  kind: 'build' | 'plan'
  start: number
  end: number
  agentMs: number
  turns: Turn[]
}

interface Placed {
  turn: Turn
  groupId: string
  start: number
  end: number
}

/** Ordnet Turns den stellwerk-Spans zu (nur Arbeit in stellwerk-Tabs zählt, Gruppe kommt aus dem Span). */
function place(turns: Turn[], spans: SessionSpan[]): Placed[] {
  const out: Placed[] = []
  for (const turn of turns) {
    const span = spans.find(
      (s) => turn.start >= s.from - SPAN_TOLERANCE_MS && turn.start <= s.to + SPAN_TOLERANCE_MS,
    )
    if (!span) continue
    const end = Math.max(turn.start, Math.min(turn.end, span.to + SPAN_TOLERANCE_MS))
    out.push({ turn, groupId: span.groupId, start: turn.start, end })
  }
  return out.sort((a, b) => a.start - b.start)
}

interface Run {
  kind: 'build' | 'plan'
  items: Placed[]
}

const runStart = (r: Run): number => r.items[0].start
const runEnd = (r: Run): number => Math.max(...r.items.map((i) => i.end))

/** Ein zusammenhängender Arbeitsabschnitt (gleiche Gruppe, Pausen < Lücke) → Blöcke nach Art. */
function splitChunk(chunk: Placed[]): Run[] {
  let runs: Run[] = []
  for (const p of chunk) {
    const kind = p.turn.plan ? 'plan' : 'build'
    const last = runs.at(-1)
    if (last && last.kind === kind) last.items.push(p)
    else runs.push({ kind, items: [p] })
  }
  if (runs.some((r) => r.kind === 'build')) {
    for (const r of runs) if (r.kind === 'plan' && runEnd(r) - runStart(r) < MINI_PLAN_MS) r.kind = 'build'
    const merged: Run[] = []
    for (const r of runs) {
      const last = merged.at(-1)
      if (last && last.kind === r.kind) last.items.push(...r.items)
      else merged.push({ kind: r.kind, items: [...r.items] })
    }
    runs = merged
  }
  return runs
}

export function buildBlocks(sessions: SessionActivity[], spans: SessionSpan[]): RawBlock[] {
  const blocks: RawBlock[] = []
  for (const s of sessions) {
    const placed = place(
      s.turns,
      spans.filter((x) => x.sessionId === s.sessionId),
    )
    const chunks: Placed[][] = []
    let chunkEnd = -Infinity
    for (const p of placed) {
      const cur = chunks.at(-1)
      if (cur && cur[0].groupId === p.groupId && p.start - chunkEnd <= BLOCK_GAP_MS) {
        cur.push(p)
        chunkEnd = Math.max(chunkEnd, p.end)
      } else {
        chunks.push([p])
        chunkEnd = p.end
      }
    }
    for (const chunk of chunks) {
      const runs = splitChunk(chunk)
      runs.forEach((r, i) => {
        const next = runs[i + 1]
        // Blöcke eines Abschnitts schließen lückenlos aneinander an (Plan lesen zählt zur Planung).
        const end = next ? Math.max(runEnd(r), runStart(next)) : runEnd(r)
        blocks.push({
          id: `${s.sessionId}:${r.items[0].turn.uuid}`,
          groupId: chunk[0].groupId,
          sessionId: s.sessionId,
          kind: r.kind,
          start: runStart(r),
          end,
          agentMs: r.items.reduce((sum, p) => sum + (p.end - p.start), 0),
          turns: r.items.map((p) => p.turn),
        })
      })
    }
  }
  return blocks.sort((a, b) => a.start - b.start)
}

const MAIN_BRANCHES = new Set(['main', 'master', 'develop', 'dev', 'HEAD'])

/** Thema: häufigstes Ticket (Branch zählt doppelt), sonst der Branch, wenn es kein Hauptzweig ist. */
export function pickTopic(turns: Turn[], commits: TimeCommit[]): string | null {
  const count = new Map<string, number>()
  // Unternummern (CODE-15.3) zählen auch für das Ticket selbst – bei Gleichstand gewinnt das Ticket.
  const add = (k: string, w: number): void => {
    count.set(k, (count.get(k) ?? 0) + w)
    const parent = k.split('.')[0]
    if (parent !== k) count.set(parent, (count.get(parent) ?? 0) + w)
  }
  const branches = new Map<string, number>()
  for (const t of turns) {
    for (const k of t.tickets) add(k, 1)
    if (t.branch) {
      branches.set(t.branch, (branches.get(t.branch) ?? 0) + 1)
      for (const k of findTickets(t.branch)) add(k, 2)
    }
  }
  for (const c of commits) for (const k of findTickets(c.subject)) add(k, 1)
  const best = [...count.entries()].sort((a, b) => b[1] - a[1] || a[0].length - b[0].length)[0]
  if (best) return best[0]
  const branch = [...branches.entries()].filter(([b]) => !MAIN_BRANCHES.has(b)).sort((a, b) => b[1] - a[1])[0]
  return branch ? branch[0] : null
}

const clip = (s: string, n: number): string => {
  const one = s.replace(/\s+/g, ' ').trim()
  return one.length > n ? `${one.slice(0, n - 1)}…` : one
}

export function blockFiles(turns: Turn[]): string[] {
  return [...new Set(turns.flatMap((t) => t.files))]
}

/**
 * Prompt für Titel/Zusammenfassung: eingefügte Blöcke (`<pasted_content>`, auch abgeschnitten) werden zu
 * „[eingefügt]“ (in der UI-Sprache), damit Logs und Code nicht den Titel stellen; Meldungen von Hintergrund-Tasks
 * und bloße Befehle (`/compact`, `/clear`) fallen weg – sie sagen nichts über die Arbeit.
 */
export function cleanPrompt(p: string): string {
  const pasted = ` ${t('time:auto.pasted')} `
  const text = p
    .replace(/<task-notification\b[\s\S]*?(<\/task-notification>|$)/g, ' ')
    .replace(/<pasted_content\b[^>]*>[\s\S]*?(<\/pasted_content>|$)/g, () => pasted)
    .replace(/\s+/g, ' ')
    .trim()
  return /^\/[\w:-]+$/.test(text) ? '' : text
}

/** Alles, was der Nutzer in einem Turn geschrieben hat: der Prompt und was er währenddessen nachgeschoben hat. */
export function turnPrompts(turn: Turn): string[] {
  return [turn.prompt, ...(turn.asides ?? [])]
    .filter((p): p is string => Boolean(p))
    .map(cleanPrompt)
    .filter(Boolean)
}

/**
 * Block ohne Inhalt: unter einer Minute, nichts geändert, nichts committet (z. B. „ist alles committed?“ nach einer
 * Pause oder ein einzelnes `/compact`). So etwas ist kein Zeiteintrag.
 */
export function isNoise(b: RawBlock, commits: TimeCommit[]): boolean {
  return b.end - b.start < MIN && commits.length === 0 && blockFiles(b.turns).length === 0
}

/** Prompt als Titel: ohne eingefügten Text, erster Satz. */
function promptTitle(p: string): string | null {
  const text = cleanPrompt(p).split(t('time:auto.pasted')).join('').trim()
  if (!text) return null
  const sentence = /^(.{12,}?[.?!])\s/.exec(text)
  return sentence ? sentence[1] : text
}

/**
 * Text ohne Claude: Plan-Titel › Commit › erster Prompt des Blocks, der ein Auftrag ist. Session-Name und KI-Titel beschreiben den Anfang
 * der Session – sie gelten nur für deren ersten Block (in einer fortgesetzten Session geht es oft um anderes).
 */
export function autoText(
  b: RawBlock,
  s: Pick<SessionActivity, 'name' | 'title' | 'turns'>,
  commits: TimeCommit[],
): { title: string; description: string } {
  const planTitle = b.turns.map((t) => t.planTitle).find(Boolean)
  const prompts = b.turns.flatMap(turnPrompts)
  const firstPrompt = s.turns.find((t) => t.prompt)
  const opensSession = !firstPrompt || b.turns.some((t) => t.uuid === firstPrompt.uuid)
  // Ein Prompt taugt nur als Titel, wenn er etwas sagt – „ok“, „ja mach“ oder „ist alles committed?“ nicht.
  const titles = prompts.map(promptTitle).filter((p): p is string => Boolean(p))
  const fromPrompt = titles.find((p) => p.split(' ').length >= 5)
  const fromCommit = commits
    .map((c) => c.subject.replace(/^\w+(\([^)]*\))?!?:\s*/, ''))
    .find((c) => c && !/^Merge /.test(c))
  const sessionTitle = s.name ?? s.title
  const title = clip(
    planTitle ??
      (opensSession && sessionTitle ? sessionTitle : null) ??
      fromCommit ??
      fromPrompt ??
      sessionTitle ??
      titles[0] ??
      (b.kind === 'plan' ? t('time:kind.plan') : t('time:kind.build')),
    70,
  )
  const lines: string[] = []
  const shown = prompts
  for (const p of shown.slice(0, 3)) lines.push(t('time:auto.quote', { text: clip(p, 140) }))
  if (shown.length > 3) lines.push(t('time:auto.morePrompts', { count: shown.length - 3 }))
  for (const c of commits.slice(0, 5)) lines.push(`✓ ${c.subject}`)
  const files = blockFiles(b.turns)
  if (files.length)
    lines.push(
      t('time:auto.filesChanged', {
        count: files.length,
        files: `${files
          .slice(0, 4)
          .map((f) => basename(f))
          .join(', ')}${files.length > 4 ? ' …' : ''}`,
      }),
    )
  return { title, description: lines.join('\n') }
}
