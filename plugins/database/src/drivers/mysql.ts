// MySQL und MariaDB über `mysql2`. Datumswerte bleiben Text, große Zahlen und DECIMAL ebenso (keine Rundung).
import mysql from 'mysql2'
import type { FieldPacket, ResultSetHeader } from 'mysql2'
import type {
  Cell,
  ColumnInfo,
  DbObject,
  ForeignKeyInfo,
  IndexInfo,
  ObjectKind,
  QueryResult,
  SchemaGraph,
  TableStructure,
} from '../../shared/protocol'
import { firstKeyword, quoteIdent } from '../../shared/sql'
import { hex, type ConnectOptions, type Session } from './types'

const SYSTEM = new Set(['information_schema', 'mysql', 'performance_schema', 'sys'])
const NUMERIC = new Set([
  'TINY',
  'SHORT',
  'LONG',
  'LONGLONG',
  'INT24',
  'FLOAT',
  'DOUBLE',
  'DECIMAL',
  'NEWDECIMAL',
  'YEAR',
])
/** Typnummer → Name (`mysql.Types` ist Name → Nummer). */
const TYPE_NAMES = new Map<number, string>(
  Object.entries(mysql.Types as unknown as Record<string, number>).map(([name, n]) => [n, name]),
)
const typeName = (f: FieldPacket): string => f.typeName ?? TYPE_NAMES.get(f.columnType ?? f.type ?? -1) ?? ''
/** Protokollnamen → wie sie in DDL heißen. */
const SQL_NAMES: Record<string, string> = {
  TINY: 'tinyint',
  SHORT: 'smallint',
  INT24: 'mediumint',
  LONG: 'int',
  LONGLONG: 'bigint',
  NEWDECIMAL: 'decimal',
  VAR_STRING: 'varchar',
  STRING: 'char',
  TINY_BLOB: 'tinyblob',
  MEDIUM_BLOB: 'mediumblob',
  LONG_BLOB: 'longblob',
}
const sqlType = (name: string): string => SQL_NAMES[name] ?? name.toLowerCase()

export function mysqlCell(v: unknown): Cell {
  if (v === null || v === undefined) return null
  if (typeof v === 'number' || typeof v === 'string' || typeof v === 'boolean') return v
  if (typeof v === 'bigint') return v.toString()
  if (Buffer.isBuffer(v)) return hex(v)
  if (v instanceof Date) return v.toISOString()
  return JSON.stringify(v)
}

export async function openMysql(opts: ConnectOptions): Promise<Session> {
  const config: mysql.ConnectionOptions = {
    host: opts.host,
    port: opts.port,
    database: opts.database || undefined,
    user: opts.user || undefined,
    password: opts.password,
    dateStrings: true,
    supportBigNumbers: true,
    bigNumberStrings: true,
    decimalNumbers: false,
    multipleStatements: false,
    connectTimeout: 10_000,
  }
  const conn = mysql.createConnection(config)
  const p = conn.promise()
  await p.connect()
  let broken: Error | null = null
  conn.on('error', (e) => (broken = e))
  if (opts.readOnly) await p.query('SET SESSION TRANSACTION READ ONLY')

  const rows = async <T>(sql: string, values: unknown[] = []): Promise<T[]> => {
    if (broken) throw broken
    const [r] = await p.query(sql, values)
    return r as T[]
  }

  const session: Session = {
    async schemas() {
      const list = (await rows<{ Database: string }>('SHOW DATABASES')).map((r) => r.Database)
      const current = (await rows<{ db: string | null }>('SELECT DATABASE() AS db'))[0].db
      // Systemschemas nur, wenn die Verbindung ausdrücklich darauf zeigt.
      return { schemas: list.filter((s) => !SYSTEM.has(s) || s === current), current }
    },

    async objects(schema) {
      const list = await rows<{ name: string; type: string }>(
        `SELECT TABLE_NAME AS name, TABLE_TYPE AS type FROM information_schema.TABLES
         WHERE TABLE_SCHEMA = ? ORDER BY TABLE_NAME`,
        [schema],
      )
      return list.map((r): DbObject => ({ name: r.name, kind: /VIEW/.test(r.type) ? 'view' : 'table' }))
    },

    async structure({ schema, table }, kind: ObjectKind) {
      const columns: ColumnInfo[] = (
        await rows<{
          name: string
          type: string
          nullable: string
          def: string | null
          ckey: string
          comment: string
          extra: string
        }>(
          `SELECT COLUMN_NAME AS name, COLUMN_TYPE AS type, IS_NULLABLE AS nullable, COLUMN_DEFAULT AS def,
                  COLUMN_KEY AS ckey, COLUMN_COMMENT AS comment, EXTRA AS extra
           FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ? ORDER BY ORDINAL_POSITION`,
          [schema, table],
        )
      ).map((c) => ({
        name: c.name,
        type: c.extra ? `${c.type} ${c.extra}` : c.type,
        nullable: c.nullable === 'YES',
        default: c.def,
        primaryKey: c.ckey === 'PRI',
        comment: c.comment || null,
      }))
      const idx = new Map<string, IndexInfo>()
      for (const r of await rows<{ name: string; nonunique: number | string; col: string | null }>(
        `SELECT INDEX_NAME AS name, NON_UNIQUE AS nonunique, COLUMN_NAME AS col FROM information_schema.STATISTICS
         WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ? ORDER BY INDEX_NAME = 'PRIMARY' DESC, INDEX_NAME, SEQ_IN_INDEX`,
        [schema, table],
      )) {
        const ix = idx.get(r.name) ?? {
          name: r.name,
          columns: [],
          unique: Number(r.nonunique) === 0,
          primary: r.name === 'PRIMARY',
        }
        ix.columns.push(r.col ?? '(expr)')
        idx.set(r.name, ix)
      }
      const fks = new Map<string, ForeignKeyInfo>()
      for (const r of await rows<{ name: string; col: string; rs: string; rt: string; rc: string }>(
        `SELECT CONSTRAINT_NAME AS name, COLUMN_NAME AS col, REFERENCED_TABLE_SCHEMA AS rs,
                REFERENCED_TABLE_NAME AS rt, REFERENCED_COLUMN_NAME AS rc
         FROM information_schema.KEY_COLUMN_USAGE
         WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ? AND REFERENCED_TABLE_NAME IS NOT NULL
         ORDER BY CONSTRAINT_NAME, ORDINAL_POSITION`,
        [schema, table],
      )) {
        const fk = fks.get(r.name) ?? {
          name: r.name,
          columns: [],
          refSchema: r.rs,
          refTable: r.rt,
          refColumns: [],
        }
        fk.columns.push(r.col)
        fk.refColumns.push(r.rc)
        fks.set(r.name, fk)
      }
      const name = `${quoteIdent('mysql', schema)}.${quoteIdent('mysql', table)}`
      const created = (
        await rows<Record<string, string>>(`SHOW CREATE ${kind === 'view' ? 'VIEW' : 'TABLE'} ${name}`)
      )[0]
      const ddl = (created?.['Create Table'] ?? created?.['Create View'] ?? '') + ';'
      const est = (
        await rows<{ n: number | string | null }>(
          'SELECT TABLE_ROWS AS n FROM information_schema.TABLES WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ?',
          [schema, table],
        )
      )[0]?.n
      return {
        columns,
        indexes: [...idx.values()],
        foreignKeys: [...fks.values()],
        ddl,
        estimatedRows: est == null ? null : Number(est),
      } satisfies TableStructure
    },

    async graph(schema) {
      const tables = new Map<string, SchemaGraph['tables'][number]>()
      for (const r of await rows<{ name: string; type: string; comment: string | null }>(
        `SELECT TABLE_NAME AS name, TABLE_TYPE AS type, TABLE_COMMENT AS comment FROM information_schema.TABLES
         WHERE TABLE_SCHEMA = ? ORDER BY TABLE_NAME`,
        [schema],
      ))
        tables.set(r.name, {
          name: r.name,
          kind: /VIEW/.test(r.type) ? 'view' : 'table',
          columns: [],
          comment: r.comment || null,
        })
      for (const c of await rows<{ t: string; name: string; type: string; nullable: string; ckey: string }>(
        `SELECT TABLE_NAME AS t, COLUMN_NAME AS name, COLUMN_TYPE AS type, IS_NULLABLE AS nullable,
                COLUMN_KEY AS ckey
         FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = ? ORDER BY TABLE_NAME, ORDINAL_POSITION`,
        [schema],
      ))
        tables.get(c.t)?.columns.push({
          name: c.name,
          type: c.type,
          nullable: c.nullable === 'YES',
          primaryKey: c.ckey === 'PRI',
        })
      const fks = new Map<string, SchemaGraph['foreignKeys'][number]>()
      for (const r of await rows<{
        name: string
        t: string
        col: string
        refschema: string
        reftable: string
        refcol: string
      }>(
        `SELECT CONSTRAINT_NAME AS name, TABLE_NAME AS t, COLUMN_NAME AS col,
                REFERENCED_TABLE_SCHEMA AS refschema, REFERENCED_TABLE_NAME AS reftable,
                REFERENCED_COLUMN_NAME AS refcol
         FROM information_schema.KEY_COLUMN_USAGE
         WHERE TABLE_SCHEMA = ? AND REFERENCED_TABLE_NAME IS NOT NULL
         ORDER BY TABLE_NAME, CONSTRAINT_NAME, ORDINAL_POSITION`,
        [schema],
      )) {
        const key = `${r.t}\0${r.name}`
        const fk = fks.get(key) ?? {
          name: r.name,
          table: r.t,
          columns: [],
          refSchema: r.refschema === schema ? null : r.refschema,
          refTable: r.reftable,
          refColumns: [],
        }
        fk.columns.push(r.col)
        fk.refColumns.push(r.refcol)
        fks.set(key, fk)
      }
      return { schema, tables: [...tables.values()], foreignKeys: [...fks.values()] } satisfies SchemaGraph
    },

    async completion() {
      const out: Record<string, Record<string, string[]>> = {}
      for (const r of await rows<{ s: string; t: string; c: string }>(
        `SELECT TABLE_SCHEMA AS s, TABLE_NAME AS t, COLUMN_NAME AS c FROM information_schema.COLUMNS
         WHERE TABLE_SCHEMA NOT IN ('information_schema', 'mysql', 'performance_schema', 'sys')
         ORDER BY TABLE_SCHEMA, TABLE_NAME, ORDINAL_POSITION LIMIT 20000`,
      ))
        ((out[r.s] ??= {})[r.t] ??= []).push(r.c)
      return out
    },

    query(sql, maxRows) {
      if (broken) return Promise.reject(broken)
      const start = performance.now()
      return new Promise<QueryResult>((resolve, reject) => {
        let fields: FieldPacket[] = []
        const got: Cell[][] = []
        let total = 0
        let header: ResultSetHeader | null = null
        // Ereignis-API: Zeilen über `maxRows` werden gezählt, aber nicht behalten.
        const q = conn.query({ sql, rowsAsArray: true })
        q.on('fields', (f: FieldPacket[] | undefined) => (fields = f ?? []))
        q.on('result', (row: unknown) => {
          if (Array.isArray(row)) {
            total++
            if (got.length < maxRows) got.push(row.map(mysqlCell))
          } else header = row as ResultSetHeader
        })
        q.on('error', reject)
        q.on('end', () =>
          resolve({
            columns: fields.map((f) => ({
              name: f.name,
              type: sqlType(typeName(f)),
              numeric: NUMERIC.has(typeName(f)),
            })),
            rows: got,
            rowCount: fields.length ? total : ((header as ResultSetHeader | null)?.affectedRows ?? null),
            more: total > got.length,
            command: firstKeyword(sql),
            durationMs: performance.now() - start,
          }),
        )
      })
    },

    async exec(sql, params) {
      if (broken) throw broken
      const [r] = await p.query(sql, params)
      return (r as ResultSetHeader).affectedRows
    },

    async useSchema(schema) {
      const target = schema ?? opts.database
      if (target) await p.query(`USE ${quoteIdent('mysql', target)}`)
    },

    async cancel() {
      const other = mysql.createConnection(config).promise()
      try {
        await other.connect()
        await other.query(`KILL QUERY ${Number(conn.threadId)}`)
      } finally {
        await other.end().catch(() => undefined)
      }
    },

    async close() {
      await p.end().catch(() => conn.destroy())
    },
  }
  return session
}
