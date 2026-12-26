import type { TimeBlock, TimeCommit } from '@shared/types'

// Zeiten für die eigenen anderen Geräte (Sync): jedes Gerät veröffentlicht seine fertigen Blöcke je Monat und dazu
// seine Änderungen an Blöcken anderer Geräte. Alles hier ist reine Rechnung; was ankommt, gilt als ungeprüft.

/** Block, wie ihn die anderen Geräte bekommen: mit dem Projekt aus dem Briefkasten statt der Gruppe hier. */
export interface SharedBlock {
  id: string
  project: string
  session: string | null
  kind: TimeBlock['kind']
  topic: string | null
  start: number
  end: number
  agentMs: number
  title: string
  description: string
  source: TimeBlock['source']
  commits: TimeCommit[]
  files: number
  prompts: number
  open: boolean
  /** Zeitpunkt der letzten Änderung von Hand; 0 = nie. */
  at: number
}

/** Änderung an einem Block, der einem anderen Gerät gehört. Die jüngste gewinnt, auch gegen dessen eigenen Stand. */
export interface SharedEdit {
  id: string
  at: number
  title?: string
  description?: string
  topic?: string | null
  /** Eigene Einträge: verschoben. */
  start?: number
  end?: number
  /** Eigener Eintrag gelöscht. */
  deleted?: boolean
}

/** Name des Teils mit den Änderungen; alle anderen Teile heißen wie ihr Monat (`2026-12`). */
export const EDITS_PART = 'edits'
export const PART_RE = /^(\d{4}-(0[1-9]|1[0-2])|edits)$/

const MAX_BLOCKS = 5000
const MAX_EDITS = 5000
const ID_RE = /^[\w:-]{1,120}$/
const PROJECT_RE = /^[\w-]{1,64}$/
const KINDS = new Set(['build', 'plan', 'manual'])
const SOURCES = new Set(['auto', 'claude', 'manual'])

const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)
const time = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v < 1e14
const count = (v: unknown): number =>
  typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.floor(v) : 0
const text = (v: unknown, max: number): string => (typeof v === 'string' ? v.slice(0, max) : '')
const topic = (v: unknown): string | null => (typeof v === 'string' && v ? v.slice(0, 200) : null)

/** Monat eines Zeitpunkts in UTC: überall gleich, auch wenn die Geräte in verschiedenen Zeitzonen stehen. */
export function monthKey(t: number): string {
  const d = new Date(t)
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`
}

/** [Beginn, Ende) eines Monats aus `monthKey`. */
export function monthRange(key: string): { from: number; to: number } {
  const [y, m] = key.split('-').map(Number)
  return { from: Date.UTC(y, m - 1, 1), to: Date.UTC(y, m, 1) }
}

export function packBlocks(blocks: readonly SharedBlock[]): Buffer {
  return Buffer.from(JSON.stringify({ v: 1, blocks }))
}

export function packEdits(edits: readonly SharedEdit[]): Buffer {
  return Buffer.from(JSON.stringify({ v: 1, edits }))
}

function parse(data: Buffer): Record<string, unknown> | null {
  try {
    const raw: unknown = JSON.parse(data.toString('utf8'))
    return isObj(raw) && raw.v === 1 ? raw : null
  } catch {
    return null
  }
}

/** Nur Brauchbares; ein Block mit unsinnigen Zeiten oder fremder Form fällt weg. */
export function parseBlocks(data: Buffer): SharedBlock[] {
  const raw = parse(data)
  const out: SharedBlock[] = []
  const seen = new Set<string>()
  for (const b of (Array.isArray(raw?.blocks) ? raw.blocks : []).slice(0, MAX_BLOCKS)) {
    if (!isObj(b) || typeof b.id !== 'string' || !ID_RE.test(b.id) || seen.has(b.id)) continue
    if (typeof b.project !== 'string' || !PROJECT_RE.test(b.project)) continue
    if (!time(b.start) || !time(b.end) || b.end < b.start) continue
    if (typeof b.kind !== 'string' || !KINDS.has(b.kind)) continue
    seen.add(b.id)
    out.push({
      id: b.id,
      project: b.project,
      session: typeof b.session === 'string' && ID_RE.test(b.session) ? b.session : null,
      kind: b.kind as SharedBlock['kind'],
      topic: topic(b.topic),
      start: b.start,
      end: b.end,
      agentMs: Math.min(count(b.agentMs), b.end - b.start),
      title: text(b.title, 300),
      description: text(b.description, 4000),
      source: (typeof b.source === 'string' && SOURCES.has(b.source)
        ? b.source
        : 'auto') as SharedBlock['source'],
      commits: (Array.isArray(b.commits) ? b.commits : [])
        .filter(isObj)
        .slice(0, 200)
        .flatMap((c) =>
          typeof c.hash === 'string' && /^[0-9a-f]{7,64}$/.test(c.hash) && time(c.at)
            ? [{ hash: c.hash, at: c.at, subject: text(c.subject, 500) }]
            : [],
        ),
      files: count(b.files),
      prompts: count(b.prompts),
      open: b.open === true,
      at: time(b.at) ? b.at : 0,
    })
  }
  return out
}

export function parseEdits(data: Buffer): SharedEdit[] {
  const raw = parse(data)
  const out: SharedEdit[] = []
  for (const e of (Array.isArray(raw?.edits) ? raw.edits : []).slice(0, MAX_EDITS)) {
    if (!isObj(e) || typeof e.id !== 'string' || !ID_RE.test(e.id) || !time(e.at)) continue
    const edit: SharedEdit = { id: e.id, at: e.at }
    if (typeof e.title === 'string') edit.title = text(e.title, 300)
    if (typeof e.description === 'string') edit.description = text(e.description, 4000)
    if (e.topic === null || typeof e.topic === 'string') edit.topic = topic(e.topic)
    if (time(e.start) && time(e.end) && e.end > e.start) {
      edit.start = e.start
      edit.end = e.end
    }
    if (e.deleted === true) edit.deleted = true
    out.push(edit)
  }
  return out
}

/** Je Block die jüngste Änderung aus allen Quellen. */
export function newestEdits(lists: readonly (readonly SharedEdit[])[]): Map<string, SharedEdit> {
  const out = new Map<string, SharedEdit>()
  for (const list of lists)
    for (const e of list) {
      const have = out.get(e.id)
      if (!have || e.at > have.at) out.set(e.id, e)
    }
  return out
}

/**
 * Legt eine Änderung über einen Block, wenn sie jünger ist als dessen eigener Stand (`at`). null = gelöscht.
 * Zeiten ändern sich nur bei eigenen Einträgen: die eines Claude-Blocks kommen aus dem Transcript.
 */
export function withEdit(b: TimeBlock, at: number, e: SharedEdit | undefined): TimeBlock | null {
  if (!e || e.at <= at) return b
  if (e.deleted) return b.kind === 'manual' ? null : b
  const next = { ...b }
  if (e.title !== undefined || e.description !== undefined) {
    if (e.title) next.title = e.title
    if (e.description !== undefined) next.description = e.description
    next.source = 'manual'
  }
  if (e.topic !== undefined) next.topic = e.topic
  if (b.kind === 'manual' && e.start !== undefined && e.end !== undefined) {
    next.start = e.start
    next.end = e.end
  }
  return next
}
