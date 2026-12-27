import { HOUR, MIN } from './time'
import type { TimeBlock } from './types'

// Zeiten als Datei: CSV für die Tabellenkalkulation, JSON zum Weiterverarbeiten (reine Funktionen).

export type TimeExportFormat = 'csv' | 'json'

export interface ExportRow {
  id: string
  project: string
  topic: string | null
  kind: TimeBlock['kind']
  start: number
  end: number
  agentMs: number
  title: string
  description: string
  prompts: number
  files: number
  commits: string[]
  sessionId: string | null
}

/**
 * Blöcke, die in [from, to) beginnen, mit dem Namen ihres Projekts. Ein Block, der über die Grenze läuft, steht so
 * nur in einem Zeitraum und wird beim Aneinanderreihen von Monaten nie doppelt gezählt.
 */
export function exportRows(
  blocks: readonly TimeBlock[],
  projectName: (groupId: string) => string,
  from: number,
  to: number,
): ExportRow[] {
  return blocks
    .filter((b) => b.start >= from && b.start < to)
    .sort((a, b) => a.start - b.start)
    .map((b) => ({
      id: b.id,
      project: projectName(b.groupId),
      topic: b.topic,
      kind: b.kind,
      start: b.start,
      end: b.end,
      agentMs: b.agentMs,
      title: b.title,
      description: b.description,
      prompts: b.prompts,
      files: b.files,
      commits: b.commits.map((c) => c.subject),
      sessionId: b.sessionId,
    }))
}

const pad = (n: number): string => String(n).padStart(2, '0')
/** Datum und Uhrzeit in Ortszeit, immer gleich geschrieben. */
export const isoDay = (t: number): string => {
  const d = new Date(t)
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}
const clock = (t: number): string => {
  const d = new Date(t)
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`
}

export const CSV_COLUMNS = [
  'date',
  'start',
  'end',
  'minutes',
  'hours',
  'project',
  'topic',
  'kind',
  'title',
  'description',
  'claude_minutes',
  'prompts',
  'files',
  'commits',
  'session',
] as const

/** Text als Zelle: Formeln entschärfen (`=`, `+`, `-`, `@` am Anfang), Anführungszeichen doppeln. */
function cell(text: string): string {
  const safe = /^[=+\-@\t\r]/.test(text) ? `'${text}` : text
  return `"${safe.replace(/"/g, '""')}"`
}

/**
 * `decimalComma`: Trennzeichen und Dezimalzeichen für Sprachen, die Zahlen mit Komma schreiben (Semikolon und Komma).
 * Mit BOM, damit die Tabellenkalkulation Umlaute richtig liest.
 */
export function timeCsv(rows: readonly ExportRow[], decimalComma: boolean): string {
  const sep = decimalComma ? ';' : ','
  const hours = (ms: number): string => {
    const text = (ms / HOUR).toFixed(2)
    return decimalComma ? text.replace('.', ',') : text
  }
  const lines = [CSV_COLUMNS.join(sep)]
  for (const r of rows)
    lines.push(
      [
        isoDay(r.start),
        clock(r.start),
        clock(r.end),
        String(Math.round((r.end - r.start) / MIN)),
        hours(r.end - r.start),
        cell(r.project),
        cell(r.topic ?? ''),
        r.kind,
        cell(r.title),
        cell(r.description),
        String(Math.round(r.agentMs / MIN)),
        String(r.prompts),
        String(r.files),
        cell(r.commits.join(' | ')),
        r.sessionId ?? '',
      ].join(sep),
    )
  return `\uFEFF${lines.join('\r\n')}\r\n`
}

export function timeJson(rows: readonly ExportRow[], from: number, to: number, now: number): string {
  const iso = (t: number): string => new Date(t).toISOString()
  return `${JSON.stringify(
    {
      exported: iso(now),
      from: iso(from),
      to: iso(to),
      blocks: rows.map((r) => ({
        ...r,
        start: iso(r.start),
        end: iso(r.end),
        minutes: Math.round((r.end - r.start) / MIN),
      })),
    },
    null,
    2,
  )}\n`
}

/** `stellwerk-times-<projekt>-2026-12-01_2026-12-31.csv`; der letzte Tag ist der vor `to`. */
export function exportName(
  project: string | null,
  from: number,
  to: number,
  format: TimeExportFormat,
): string {
  const slug = (project ?? '')
    .normalize('NFKD')
    .replace(/[^\w-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
  return `stellwerk-times-${slug ? `${slug}-` : ''}${isoDay(from)}_${isoDay(to - 1)}.${format}`
}
