import { stripVTControlCharacters } from 'node:util'
import { t } from '@shared/i18n'

/** Was die Vorschau seit dem Laden der Seite mitbekommen hat. */
export interface ConsoleEntry {
  level: 'error' | 'warning'
  message: string
  source: string
  count: number
}
export interface NetworkEntry {
  method: string
  url: string
  /** Statuscode ab 400 oder Fehler des Netzwerks (`net::ERR_…`). */
  result: string
  count: number
}

const MAX_ENTRIES = 20
const MAX_TEXT = 1500
const OUTPUT_LINES = 60

/**
 * Text ohne Steuerzeichen. Er wird in ein Terminal eingefügt: ein `ESC[201~` aus der Seite beendete sonst die
 * Einfügung, und der Rest liefe als Tastatureingabe.
 */
export const plain = (s: string, max = MAX_TEXT): string => {
  const clean = stripVTControlCharacters(s)
    .replace(/\r\n?/g, '\n')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, '')
    .trim()
  return clean.length > max ? `${clean.slice(0, max)} …` : clean
}

/** Letzte Zeilen der Ausgabe; von Zeilen, die sich selbst überschreiben (Fortschritt), nur der letzte Stand. */
export function tailOf(output: string, lines = OUTPUT_LINES): string {
  const rows = stripVTControlCharacters(output)
    .trimEnd()
    .split('\n')
    .map((l) => l.replace(/\r+$/, '').split('\r').pop()!)
  return plain(
    rows
      .filter((l, i) => l.trim() || rows[i - 1]?.trim())
      .slice(-lines)
      .join('\n'),
    12_000,
  )
}

/** Gleiche Meldungen zählen statt wiederholen. */
export function collect<T extends { count: number }>(list: T[], entry: Omit<T, 'count'>): void {
  const same = list.find((x) => Object.entries(entry).every(([k, v]) => x[k as keyof T] === v))
  if (same) same.count++
  else if (list.length < 200) list.push({ ...entry, count: 1 } as T)
}

/** Nachricht für Claude, zum Ergänzen und Abschicken durch den Nutzer. */
export function buildReport(r: {
  name: string
  url: string | null
  console: ConsoleEntry[]
  network: NetworkEntry[]
  output: string | null
}): string {
  const times = (n: number): string => (n > 1 ? ` (×${n})` : '')
  const parts = [
    r.url
      ? t('shell:run.report.from', { name: r.name, url: plain(r.url, 500) })
      : t('shell:run.report.fromRun', { name: r.name }),
  ]
  // Fehler vor Warnungen, sonst verdrängen Warnungen das Wichtige.
  const list = [...r.console].sort((a, b) => Number(a.level !== 'error') - Number(b.level !== 'error'))
  if (list.length)
    parts.push(
      [
        t('shell:run.report.console'),
        ...list
          .slice(0, MAX_ENTRIES)
          .map(
            (c) =>
              `- [${c.level}] ${plain(c.message)}${c.source ? ` (${plain(c.source, 300)})` : ''}${times(c.count)}`,
          ),
      ].join('\n'),
    )
  if (r.network.length)
    parts.push(
      [
        t('shell:run.report.network'),
        ...r.network
          .slice(0, MAX_ENTRIES)
          .map((n) => `- ${n.method} ${plain(n.url, 500)} → ${plain(n.result, 100)}${times(n.count)}`),
      ].join('\n'),
    )
  if (r.output) parts.push(`${t('shell:run.report.output')}\n${r.output}`)
  return parts.join('\n\n')
}
