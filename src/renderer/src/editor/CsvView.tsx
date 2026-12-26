import { useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { parseCsv, detectDelimiter, sortRows } from '@shared/csv'
import { locale } from '@shared/i18n'
import { useModelText } from './ImageView'
import type { monaco } from './monaco'

const ROW = 24
const NUM = 56
/** Zeilen über und unter der Sicht, die mitgezeichnet werden (ruhigeres Blättern). */
const SPARE = 12
const DELIMITER: Record<string, string> = { ',': ',', ';': ';', '\t': '⇥', '|': '|' }

/** Breite je Spalte aus Kopf und den ersten Zeilen, in Pixeln. */
function columnWidths(header: string[], rows: string[][], columns: number): number[] {
  const chars = Array.from({ length: columns }, (_, c) => header[c]?.length ?? 0)
  for (const r of rows.slice(0, 300))
    for (let c = 0; c < r.length; c++) chars[c] = Math.max(chars[c], r[c].length)
  return chars.map((n) => Math.min(360, Math.max(64, Math.round(n * 7.4) + 26)))
}

/**
 * CSV/TSV als Tabelle aus dem Text im Editor: erste Zeile als Kopf, Klick auf den Kopf sortiert, Filter über alle
 * Spalten. Gezeichnet werden nur die sichtbaren Zeilen.
 */
export function CsvView({
  model,
  path,
}: {
  model: monaco.editor.ITextModel
  path: string
}): React.JSX.Element {
  const { t } = useTranslation('editor')
  const text = useModelText(model, 300)
  const table = useMemo(() => parseCsv(text, detectDelimiter(text, path)), [text, path])
  const [sort, setSort] = useState<{ col: number; dir: 1 | -1 } | null>(null)
  const [filter, setFilter] = useState('')
  const [top, setTop] = useState(0)
  const [height, setHeight] = useState(600)
  const scroll = useRef<HTMLDivElement>(null)

  // Zeilen merken ihre Nummer in der Datei: sie bleibt beim Sortieren und Filtern stehen.
  const rows = useMemo(() => {
    const needle = filter.trim().toLowerCase()
    const numbered = table.rows.map((r, i) => ({ r, n: i + 2 }))
    const kept = needle
      ? numbered.filter(({ r }) => r.some((c) => c.toLowerCase().includes(needle)))
      : numbered
    if (!sort) return kept
    const order = new Map(
      sortRows(
        kept.map((x) => x.r),
        sort.col,
        sort.dir,
      ).map((r, i) => [r, i]),
    )
    return [...kept].sort((a, b) => order.get(a.r)! - order.get(b.r)!)
  }, [table, sort, filter])
  const widths = useMemo(() => columnWidths(table.header, table.rows, table.columns), [table])
  const width = NUM + widths.reduce((a, b) => a + b, 0)
  const from = Math.max(0, Math.floor(top / ROW) - SPARE)
  const to = Math.min(rows.length, Math.ceil((top + height) / ROW) + SPARE)
  const columns = `${NUM}px ${widths.map((w) => `${w}px`).join(' ')}`
  const num = (n: number): string => n.toLocaleString(locale())

  if (!table.columns)
    return (
      <div className="editor-empty">
        <div className="empty-sub">{t('view.csvEmpty')}</div>
      </div>
    )
  return (
    <div className="csv-view">
      <div
        className="csv-scroll"
        ref={scroll}
        onScroll={(e) => {
          setTop(e.currentTarget.scrollTop)
          setHeight(e.currentTarget.clientHeight)
        }}
      >
        <div className="csv-inner" style={{ width, height: (rows.length + 1) * ROW }}>
          <div className="csv-row csv-head" style={{ gridTemplateColumns: columns }}>
            <span className="csv-num" />
            {widths.map((_, c) => (
              <button
                key={c}
                className="csv-cell"
                title={table.header[c]}
                onClick={() =>
                  setSort((s) =>
                    s?.col !== c ? { col: c, dir: 1 } : s.dir === 1 ? { col: c, dir: -1 } : null,
                  )
                }
              >
                <span>{table.header[c]}</span>
                {sort?.col === c && <i>{sort.dir === 1 ? '▲' : '▼'}</i>}
              </button>
            ))}
          </div>
          {rows.slice(from, to).map(({ r, n }, i) => (
            <div
              key={n}
              className="csv-row"
              style={{ gridTemplateColumns: columns, top: (from + i + 1) * ROW }}
            >
              <span className="csv-num" title={`${t('view.csvRow')} ${n}`}>
                {n}
              </span>
              {widths.map((_, c) => (
                <span key={c} className="csv-cell" title={r[c]}>
                  {r[c]}
                </span>
              ))}
            </div>
          ))}
        </div>
      </div>
      <div className="image-info">
        <span>
          {filter.trim()
            ? t('view.csvShown', { shown: num(rows.length), rows: num(table.rows.length) })
            : t('view.csvInfo', { rows: num(table.rows.length), cols: num(table.columns) })}
          {` · ${DELIMITER[table.delimiter] ?? table.delimiter}`}
        </span>
        <input
          className="csv-filter"
          value={filter}
          placeholder={t('view.csvFilter')}
          spellCheck={false}
          onChange={(e) => {
            setFilter(e.target.value)
            if (scroll.current) scroll.current.scrollTop = 0
          }}
        />
      </div>
    </div>
  )
}
