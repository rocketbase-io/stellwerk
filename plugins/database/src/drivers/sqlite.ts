// SQLite über das eingebaute `node:sqlite` (synchron; lokale Dateien sind schnell genug).
import { DatabaseSync, type SQLOutputValue } from 'node:sqlite'
import type {
  Cell,
  ColumnInfo,
  DbObject,
  ForeignKeyInfo,
  IndexInfo,
  QueryResult,
  SchemaGraph,
  TableStructure,
} from '../../shared/protocol'
import { firstKeyword, quoteIdent } from '../../shared/sql'
import { hex, type ConnectOptions, type Session } from './types'

const NUMERIC = /INT|REAL|FLOA|DOUB|NUM|DEC/i

export function cell(v: SQLOutputValue): Cell {
  if (v === null || typeof v === 'number' || typeof v === 'string') return v
  if (typeof v === 'bigint') return v.toString()
  return hex(v)
}

export function openSqlite(opts: Pick<ConnectOptions, 'file' | 'readOnly'>): Session {
  // Wartet bis 5 s auf Sperren anderer Verbindungen (Konsole und Bearbeiten laufen getrennt).
  const db = new DatabaseSync(opts.file, { readOnly: opts.readOnly, timeout: 5000 })
  const rows = <T>(sql: string, ...params: (string | number)[]): T[] =>
    db.prepare(sql).all(...params) as unknown as T[]
  const q = (s: string): string => quoteIdent('sqlite', s)

  const session: Session = {
    async schemas() {
      const list = rows<{ name: string }>('PRAGMA database_list').map((r) => r.name)
      return { schemas: list.filter((n) => n !== 'temp'), current: 'main' }
    },

    async objects(schema) {
      const list = rows<{ name: string; type: string }>(
        `SELECT name, type FROM ${q(schema)}.sqlite_master WHERE type IN ('table','view') AND name NOT LIKE 'sqlite_%' ORDER BY name`,
      )
      return list.map((r): DbObject => ({ name: r.name, kind: r.type === 'view' ? 'view' : 'table' }))
    },

    async structure({ schema, table }) {
      const s = q(schema)
      const t = table.replace(/'/g, "''")
      const cols = rows<{
        name: string
        type: string
        notnull: number
        dflt_value: string | null
        pk: number
      }>(`PRAGMA ${s}.table_xinfo('${t}')`)
      const columns: ColumnInfo[] = cols.map((c) => ({
        name: c.name,
        type: c.type || 'ANY',
        nullable: !c.notnull && !c.pk,
        default: c.dflt_value,
        primaryKey: c.pk > 0,
      }))
      const indexes: IndexInfo[] = rows<{ name: string; unique: number; origin: string }>(
        `PRAGMA ${s}.index_list('${t}')`,
      ).map((ix) => ({
        name: ix.name,
        unique: !!ix.unique,
        primary: ix.origin === 'pk',
        columns: rows<{ name: string | null }>(
          `PRAGMA ${s}.index_info('${ix.name.replace(/'/g, "''")}')`,
        ).map((c) => c.name ?? '(expr)'),
      }))
      const fkRows = rows<{ id: number; table: string; from: string; to: string | null }>(
        `PRAGMA ${s}.foreign_key_list('${t}')`,
      )
      const byId = new Map<number, ForeignKeyInfo>()
      for (const r of fkRows) {
        const fk = byId.get(r.id) ?? {
          name: `fk_${table}_${r.id}`,
          columns: [],
          refSchema: null,
          refTable: r.table,
          refColumns: [],
        }
        fk.columns.push(r.from)
        if (r.to) fk.refColumns.push(r.to)
        byId.set(r.id, fk)
      }
      const ddl = rows<{ sql: string | null }>(
        `SELECT sql FROM ${s}.sqlite_master WHERE tbl_name = ? AND sql IS NOT NULL ORDER BY type = 'table' DESC, name`,
        table,
      )
        .map((r) => `${r.sql};`)
        .join('\n\n')
      return {
        columns,
        indexes,
        foreignKeys: [...byId.values()],
        ddl,
        estimatedRows: null,
      } satisfies TableStructure
    },

    async graph(schema) {
      const out: SchemaGraph = { schema, tables: [], foreignKeys: [] }
      for (const o of await session.objects(schema)) {
        const t = o.name.replace(/'/g, "''")
        out.tables.push({
          name: o.name,
          kind: o.kind,
          columns: rows<{ name: string; type: string; notnull: number; pk: number; hidden: number }>(
            `PRAGMA ${q(schema)}.table_xinfo('${t}')`,
          )
            .filter((c) => c.hidden !== 1)
            .map((c) => ({
              name: c.name,
              type: c.type || 'ANY',
              nullable: !c.notnull && !c.pk,
              primaryKey: c.pk > 0,
            })),
        })
        if (o.kind !== 'table') continue
        const byId = new Map<number, SchemaGraph['foreignKeys'][number]>()
        for (const r of rows<{ id: number; table: string; from: string; to: string | null }>(
          `PRAGMA ${q(schema)}.foreign_key_list('${t}')`,
        )) {
          const fk = byId.get(r.id) ?? {
            name: `fk_${o.name}_${r.id}`,
            table: o.name,
            columns: [],
            refSchema: null,
            refTable: r.table,
            refColumns: [],
          }
          fk.columns.push(r.from)
          if (r.to) fk.refColumns.push(r.to)
          byId.set(r.id, fk)
        }
        out.foreignKeys.push(...byId.values())
      }
      // Ohne Zielspalte verweist SQLite auf den Primärschlüssel der Zieltabelle.
      for (const fk of out.foreignKeys)
        if (!fk.refColumns.length)
          fk.refColumns =
            out.tables
              .find((x) => x.name === fk.refTable)
              ?.columns.filter((c) => c.primaryKey)
              .map((c) => c.name) ?? []
      return out
    },

    async completion() {
      const out: Record<string, Record<string, string[]>> = {}
      for (const schema of (await session.schemas()).schemas) {
        const tables: Record<string, string[]> = {}
        for (const o of await session.objects(schema))
          tables[o.name] = rows<{ name: string }>(
            `PRAGMA ${q(schema)}.table_info('${o.name.replace(/'/g, "''")}')`,
          ).map((c) => c.name)
        out[schema] = tables
      }
      return out
    },

    async query(sql, maxRows) {
      const start = performance.now()
      const stmt = db.prepare(sql)
      const meta = stmt.columns()
      if (!meta.length) {
        const r = stmt.run()
        return {
          columns: [],
          rows: [],
          rowCount: Number(r.changes),
          more: false,
          command: firstKeyword(sql),
          durationMs: performance.now() - start,
        } satisfies QueryResult
      }
      stmt.setReturnArrays(true)
      const out: Cell[][] = []
      let more = false
      for (const row of stmt.iterate() as Iterable<unknown>) {
        if (out.length >= maxRows) {
          more = true
          break
        }
        out.push((row as SQLOutputValue[]).map(cell))
      }
      return {
        columns: meta.map((c, i) => ({
          name: c.name,
          type: c.type ?? '',
          numeric: NUMERIC.test(c.type ?? '') || (out.length > 0 && typeof out[0][i] === 'number'),
        })),
        rows: out,
        rowCount: more ? null : out.length,
        more,
        command: firstKeyword(sql),
        durationMs: performance.now() - start,
      }
    },

    async exec(sql, params) {
      const r = db.prepare(sql).run(...params.map((v) => (typeof v === 'boolean' ? Number(v) : v)))
      return Number(r.changes)
    },

    async useSchema() {
      // SQLite kennt kein Standardschema außer `main`.
    },

    async cancel() {
      // Synchron – nicht abbrechbar.
    },

    async close() {
      db.close()
    },
  }
  return session
}
