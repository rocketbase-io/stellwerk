// Änderungen aus dem Grid → parametrisierte Anweisungen. Rein (testbar); ausgeführt wird im Plugin-Prozess.
import type { Cell, Dialect } from './protocol'
import { qualified, quoteIdent } from './sql'

/** Eine Zeile, wie sie die Oberfläche ändert. `key` = Werte des Primärschlüssels in dessen Reihenfolge. */
export type RowEdit =
  | { kind: 'update'; key: Cell[]; set: Record<string, Cell> }
  | { kind: 'insert'; values: Record<string, Cell> }
  | { kind: 'delete'; key: Cell[] }

export interface Statement {
  sql: string
  params: Cell[]
  /** So viele Zeilen muss die Anweisung treffen, sonst wird alles zurückgerollt. */
  expect: number
}

/** Platzhalter je Dialekt: Postgres `$1`, sonst `?`. */
const placeholder = (dialect: Dialect, n: number): string => (dialect === 'postgres' ? `$${n}` : '?')

export function buildEdits(
  dialect: Dialect,
  schema: string,
  table: string,
  primaryKey: string[],
  columns: string[],
  edits: RowEdit[],
): Statement[] {
  const target = qualified(dialect, schema, table)
  const q = (c: string): string => quoteIdent(dialect, c)
  const known = new Set(columns)
  const check = (names: string[]): void => {
    for (const n of names) if (!known.has(n)) throw new Error(`Unknown column ${n}`)
  }
  return edits.flatMap((e): Statement[] => {
    const params: Cell[] = []
    const p = (v: Cell): string => {
      params.push(v)
      return placeholder(dialect, params.length)
    }
    const where = (key: Cell[]): string => {
      if (!primaryKey.length) throw new Error('No primary key')
      if (key.length !== primaryKey.length) throw new Error('Key does not match the primary key')
      return primaryKey
        .map((c, i) => (key[i] === null ? `${q(c)} IS NULL` : `${q(c)} = ${p(key[i])}`))
        .join(' AND ')
    }
    if (e.kind === 'update') {
      const cols = Object.keys(e.set)
      if (!cols.length) return []
      check(cols)
      const set = cols.map((c) => `${q(c)} = ${p(e.set[c])}`).join(', ')
      return [{ sql: `UPDATE ${target} SET ${set} WHERE ${where(e.key)}`, params, expect: 1 }]
    }
    if (e.kind === 'delete')
      return [{ sql: `DELETE FROM ${target} WHERE ${where(e.key)}`, params, expect: 1 }]
    const cols = Object.keys(e.values)
    check(cols)
    // Ohne Werte: alle Spalten auf ihre Vorgabe.
    if (!cols.length)
      return [
        {
          sql:
            dialect === 'mysql'
              ? `INSERT INTO ${target} () VALUES ()`
              : `INSERT INTO ${target} DEFAULT VALUES`,
          params,
          expect: 1,
        },
      ]
    const values = cols.map((c) => p(e.values[c])).join(', ')
    return [
      { sql: `INSERT INTO ${target} (${cols.map(q).join(', ')}) VALUES (${values})`, params, expect: 1 },
    ]
  })
}

/** Wert als SQL-Literal – nur für die Vorschau, ausgeführt wird mit Parametern. */
export function literal(v: Cell, numeric = false): string {
  if (v === null) return 'NULL'
  if (typeof v === 'number' || typeof v === 'boolean') return String(v)
  if (numeric && /^-?\d+(\.\d+)?(e[+-]?\d+)?$/i.test(v)) return v
  return `'${v.replace(/'/g, "''")}'`
}

/** Anweisung mit eingesetzten Werten, zum Anzeigen. */
export function preview(dialect: Dialect, s: Statement): string {
  let i = 0
  const value = (v: Cell | undefined): string => literal(v ?? null)
  const sql =
    dialect === 'postgres'
      ? s.sql.replace(/\$(\d+)/g, (_m, n: string) => value(s.params[Number(n) - 1]))
      : s.sql.replace(/\?/g, () => value(s.params[i++]))
  return `${sql};`
}
