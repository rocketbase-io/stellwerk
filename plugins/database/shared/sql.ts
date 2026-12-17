// Reine SQL-Helfer für Plugin und Oberfläche: Anweisungen zerlegen, Bezeichner quoten, Schreibzugriffe erkennen.
import type { Dialect } from './protocol'

export interface Span {
  from: number
  to: number
  text: string
}

/**
 * Zerlegt Text an `;` außerhalb von Strings, Bezeichnern und Kommentaren. Postgres-Dollar-Quotes (`$tag$…$tag$`)
 * und MySQL-Backticks zählen als zusammenhängend. Leere Anweisungen fallen weg; `from`/`to` umfassen die
 * Anweisung ohne umgebenden Leerraum.
 */
export function splitStatements(text: string, dialect: Dialect): Span[] {
  const out: Span[] = []
  let start = 0
  let i = 0
  const push = (end: number): void => {
    let a = start
    let b = end
    while (a < b && /\s/.test(text[a])) a++
    while (b > a && /\s/.test(text[b - 1])) b--
    const body = text.slice(a, b)
    if (stripComments(body).trim()) out.push({ from: a, to: b, text: body })
  }
  while (i < text.length) {
    const c = text[i]
    const next = text[i + 1]
    if (c === '-' && next === '-') {
      const nl = text.indexOf('\n', i)
      i = nl < 0 ? text.length : nl + 1
    } else if (c === '#' && dialect === 'mysql') {
      const nl = text.indexOf('\n', i)
      i = nl < 0 ? text.length : nl + 1
    } else if (c === '/' && next === '*') {
      const end = text.indexOf('*/', i + 2)
      i = end < 0 ? text.length : end + 2
    } else if (c === "'" || c === '"' || (c === '`' && dialect === 'mysql')) {
      i = skipQuoted(text, i, c, dialect === 'mysql' && c !== '`')
    } else if (c === '$' && dialect === 'postgres') {
      const m = /^\$([A-Za-z_][A-Za-z0-9_]*)?\$/.exec(text.slice(i))
      if (m && !/[A-Za-z0-9_]/.test(text[i - 1] ?? '')) {
        const end = text.indexOf(m[0], i + m[0].length)
        i = end < 0 ? text.length : end + m[0].length
      } else i++
    } else if (c === ';') {
      push(i)
      i++
      start = i
    } else i++
  }
  push(text.length)
  return out
}

function skipQuoted(text: string, i: number, q: string, backslash: boolean): number {
  let j = i + 1
  while (j < text.length) {
    if (backslash && text[j] === '\\') j += 2
    else if (text[j] === q) {
      if (text[j + 1] === q) j += 2
      else return j + 1
    } else j++
  }
  return text.length
}

/** Anweisung unter dem Cursor; zwischen zwei Anweisungen die davor (wie in DataGrip). */
export function statementAt(text: string, offset: number, dialect: Dialect): Span | null {
  const all = splitStatements(text, dialect)
  if (!all.length) return null
  const inside = all.find((s) => offset >= s.from && offset <= s.to + 1)
  if (inside) return inside
  const before = all.filter((s) => s.to <= offset).at(-1)
  return before ?? all[0]
}

export function stripComments(sql: string): string {
  return sql.replace(/--[^\n]*/g, ' ').replace(/\/\*[\s\S]*?\*\//g, ' ')
}

/** Erstes Schlüsselwort, groß (`SELECT`, `WITH`, …). */
export function firstKeyword(sql: string): string {
  return (/^[\s(]*([A-Za-z]+)/.exec(stripComments(sql))?.[1] ?? '').toUpperCase()
}

const WRITES = new Set([
  'INSERT',
  'UPDATE',
  'DELETE',
  'MERGE',
  'REPLACE',
  'UPSERT',
  'CREATE',
  'ALTER',
  'DROP',
  'TRUNCATE',
  'RENAME',
  'GRANT',
  'REVOKE',
  'COMMENT',
  'VACUUM',
  'REINDEX',
  'CLUSTER',
  'COPY',
  'LOAD',
  'CALL',
  'DO',
])

/** Ändert die Anweisung (vermutlich) Daten oder Schema? `WITH … DELETE` zählt mit. */
export function isWrite(sql: string): boolean {
  const kw = firstKeyword(sql)
  if (WRITES.has(kw)) return true
  if (kw === 'WITH') return /\b(INSERT|UPDATE|DELETE|MERGE)\b/i.test(stripStrings(stripComments(sql)))
  return false
}

/** UPDATE/DELETE ohne WHERE – trifft alle Zeilen. */
export function isUnboundedWrite(sql: string): boolean {
  const kw = firstKeyword(sql)
  if (kw !== 'UPDATE' && kw !== 'DELETE') return false
  return !/\bWHERE\b/i.test(stripStrings(stripComments(sql)))
}

function stripStrings(sql: string): string {
  return sql.replace(/'(?:[^']|'')*'/g, "''")
}

export function quoteIdent(dialect: Dialect, name: string): string {
  if (dialect === 'mysql') return '`' + name.replace(/`/g, '``') + '`'
  return '"' + name.replace(/"/g, '""') + '"'
}

/** `schema.tabelle` gequotet; SQLite-Hauptschema `main` und leere Schemas ohne Präfix. */
export function qualified(dialect: Dialect, schema: string | null, table: string): string {
  const t = quoteIdent(dialect, table)
  if (!schema || (dialect === 'sqlite' && schema === 'main')) return t
  return `${quoteIdent(dialect, schema)}.${t}`
}

/** SELECT für die Datenansicht einer Tabelle. `where` ist Freitext des Nutzers (wie in DataGrip). */
export function dataQuery(
  dialect: Dialect,
  schema: string,
  table: string,
  opts: { where: string; orderBy: { column: string; desc: boolean } | null; limit: number; offset: number },
): string {
  let sql = `SELECT * FROM ${qualified(dialect, schema, table)}`
  const where = stripTrailingSemicolon(opts.where.trim())
  // Eigene Zeile: ein `--`-Kommentar im Filter darf LIMIT nicht verschlucken.
  if (where) sql += `\nWHERE ${where}\n`
  if (opts.orderBy)
    sql += `\nORDER BY ${quoteIdent(dialect, opts.orderBy.column)} ${opts.orderBy.desc ? 'DESC' : 'ASC'}`
  sql += `\nLIMIT ${Math.max(0, Math.floor(opts.limit))} OFFSET ${Math.max(0, Math.floor(opts.offset))}`
  return sql
}

const stripTrailingSemicolon = (s: string): string => s.replace(/;\s*$/, '')

/** Ein Filter darf keine weitere Anweisung anhängen. */
export function isSafeFilter(where: string, dialect: Dialect): boolean {
  return splitStatements(stripTrailingSemicolon(where.trim()), dialect).length <= 1
}
