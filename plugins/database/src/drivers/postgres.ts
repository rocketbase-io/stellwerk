// PostgreSQL über `pg`. Ergebnisse der Konsole laufen über einen Cursor (nur so viele Zeilen wie angezeigt) und
// kommen als Text der Datenbank an – Zeitstempel, numeric usw. erscheinen genau so, wie Postgres sie ausgibt.
import pg from 'pg'
import Cursor from 'pg-cursor'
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
import { firstKeyword, qualified, quoteIdent } from '../../shared/sql'
import type { ConnectOptions, Session } from './types'

const RAW: pg.CustomTypesConfig = { getTypeParser: () => (v: string) => v }

/** Häufige Typen ohne Rückfrage; übrige liest `typeNames` aus `pg_type`. */
const KNOWN: Record<number, string> = {
  16: 'bool',
  17: 'bytea',
  20: 'int8',
  21: 'int2',
  23: 'int4',
  25: 'text',
  114: 'json',
  700: 'float4',
  701: 'float8',
  1042: 'bpchar',
  1043: 'varchar',
  1082: 'date',
  1083: 'time',
  1114: 'timestamp',
  1184: 'timestamptz',
  1186: 'interval',
  1700: 'numeric',
  2950: 'uuid',
  3802: 'jsonb',
}
const NUMERIC = new Set(['int2', 'int4', 'int8', 'float4', 'float8', 'numeric', 'oid', 'money'])

const KINDS: Record<string, ObjectKind> = { r: 'table', p: 'table', v: 'view', m: 'matview', f: 'foreign' }

export async function openPostgres(opts: ConnectOptions): Promise<Session> {
  const config: pg.ClientConfig = {
    host: opts.host,
    port: opts.port,
    database: opts.database || undefined,
    user: opts.user || undefined,
    password: opts.password,
    application_name: 'stellwerk',
    connectionTimeoutMillis: 10_000,
    ...(opts.readOnly ? { options: '-c default_transaction_read_only=on' } : {}),
  }
  const client = new pg.Client(config)
  await client.connect()
  let broken: Error | null = null
  client.on('error', (e) => (broken = e))
  const pid = (client as unknown as { processID: number | null }).processID
  const types = new Map<number, string>(Object.entries(KNOWN).map(([k, v]) => [Number(k), v]))
  const startPath = (await client.query<{ search_path: string }>('SHOW search_path')).rows[0].search_path

  // Eine Abfrage zur Zeit: Baum, Daten und Konsole fragen gleichzeitig, `pg` reiht ab Version 9 nicht mehr selbst ein.
  let chain: Promise<unknown> = Promise.resolve()
  const serial = <T>(work: () => Promise<T>): Promise<T> => {
    const run = chain.then(work, work)
    chain = run.catch(() => undefined)
    return run
  }
  /** Nur innerhalb von `serial` aufrufen. */
  const rawRows = async <T extends pg.QueryResultRow>(text: string, values: unknown[] = []): Promise<T[]> => {
    if (broken) throw broken
    return (await client.query<T>(text, values)).rows
  }
  const rows = <T extends pg.QueryResultRow>(text: string, values: unknown[] = []): Promise<T[]> =>
    serial(() => rawRows<T>(text, values))

  const typeNames = async (oids: number[]): Promise<void> => {
    const missing = [...new Set(oids)].filter((o) => !types.has(o))
    if (!missing.length) return
    for (const r of await rawRows<{ oid: number; typname: string }>(
      'SELECT oid::int, typname FROM pg_type WHERE oid = ANY($1::oid[])',
      [missing],
    ))
      types.set(r.oid, r.typname)
  }

  const relation = async (
    schema: string,
    table: string,
  ): Promise<{ oid: number; reltuples: number } | null> =>
    (
      await rows<{ oid: number; reltuples: number }>(
        `SELECT c.oid::int, c.reltuples::float8 AS reltuples FROM pg_class c
         JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = $1 AND c.relname = $2`,
        [schema, table],
      )
    )[0] ?? null

  const session: Session = {
    async schemas() {
      const list = await rows<{ nspname: string }>(
        `SELECT nspname FROM pg_namespace
         WHERE nspname NOT LIKE 'pg\\_%' AND nspname <> 'information_schema' ORDER BY nspname`,
      )
      const current = (await rows<{ s: string | null }>('SELECT current_schema() AS s'))[0].s
      return { schemas: list.map((r) => r.nspname), current }
    },

    async objects(schema) {
      const list = await rows<{ relname: string; relkind: string }>(
        `SELECT c.relname, c.relkind FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
         WHERE n.nspname = $1 AND c.relkind IN ('r','p','v','m','f') AND NOT c.relispartition
         ORDER BY c.relname`,
        [schema],
      )
      return list.map((r): DbObject => ({ name: r.relname, kind: KINDS[r.relkind] ?? 'table' }))
    },

    async structure({ schema, table }, kind) {
      const rel = await relation(schema, table)
      if (!rel) throw new Error(`${schema}.${table} not found`)
      const columns: ColumnInfo[] = (
        await rows<{
          name: string
          type: string
          notnull: boolean
          def: string | null
          pk: boolean
          comment: string | null
        }>(
          `SELECT a.attname AS name, format_type(a.atttypid, a.atttypmod) AS type, a.attnotnull AS notnull,
                  pg_get_expr(d.adbin, d.adrelid) AS def, col_description(a.attrelid, a.attnum) AS comment,
                  EXISTS (SELECT 1 FROM pg_index i WHERE i.indrelid = a.attrelid AND i.indisprimary
                          AND a.attnum = ANY(i.indkey)) AS pk
           FROM pg_attribute a LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
           WHERE a.attrelid = $1 AND a.attnum > 0 AND NOT a.attisdropped ORDER BY a.attnum`,
          [rel.oid],
        )
      ).map((c) => ({
        name: c.name,
        type: c.type,
        nullable: !c.notnull,
        default: c.def,
        primaryKey: c.pk,
        comment: c.comment,
      }))
      const indexes: IndexInfo[] = (
        await rows<{ name: string; uniq: boolean; prim: boolean; def: string; cols: string[]; con: boolean }>(
          `SELECT ic.relname AS name, i.indisunique AS uniq, i.indisprimary AS prim,
                  pg_get_indexdef(i.indexrelid) AS def,
                  EXISTS (SELECT 1 FROM pg_constraint c WHERE c.conindid = i.indexrelid) AS con,
                  array(SELECT a.attname::text FROM unnest(i.indkey) WITH ORDINALITY k(n, o)
                        JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = k.n ORDER BY k.o) AS cols
           FROM pg_index i JOIN pg_class ic ON ic.oid = i.indexrelid
           WHERE i.indrelid = $1 ORDER BY i.indisprimary DESC, ic.relname`,
          [rel.oid],
        )
      ).map((r) => ({ name: r.name, unique: r.uniq, primary: r.prim, columns: r.cols, definition: r.def }))
      const foreignKeys: ForeignKeyInfo[] = (
        await rows<{ name: string; refschema: string; reftable: string; cols: string[]; refcols: string[] }>(
          `SELECT con.conname AS name, fn.nspname AS refschema, fc.relname AS reftable,
                  array(SELECT a.attname::text FROM unnest(con.conkey) WITH ORDINALITY k(n, o)
                        JOIN pg_attribute a ON a.attrelid = con.conrelid AND a.attnum = k.n ORDER BY k.o) AS cols,
                  array(SELECT a.attname::text FROM unnest(con.confkey) WITH ORDINALITY k(n, o)
                        JOIN pg_attribute a ON a.attrelid = con.confrelid AND a.attnum = k.n ORDER BY k.o) AS refcols
           FROM pg_constraint con JOIN pg_class fc ON fc.oid = con.confrelid
           JOIN pg_namespace fn ON fn.oid = fc.relnamespace
           WHERE con.contype = 'f' AND con.conrelid = $1 ORDER BY con.conname`,
          [rel.oid],
        )
      ).map((r) => ({
        name: r.name,
        columns: r.cols,
        refSchema: r.refschema,
        refTable: r.reftable,
        refColumns: r.refcols,
      }))
      const ddl =
        kind === 'view' || kind === 'matview'
          ? `CREATE ${kind === 'matview' ? 'MATERIALIZED ' : ''}VIEW ${qualified('postgres', schema, table)} AS\n${
              (await rows<{ def: string }>('SELECT pg_get_viewdef($1::oid, true) AS def', [rel.oid]))[0].def
            }`
          : await tableDdl(rel.oid, schema, table, columns, indexes)
      return {
        columns,
        indexes,
        foreignKeys,
        ddl,
        estimatedRows: rel.reltuples >= 0 ? Math.round(rel.reltuples) : null,
      } satisfies TableStructure
    },

    async completion() {
      const out: Record<string, Record<string, string[]>> = {}
      for (const r of await rows<{ s: string; t: string; c: string }>(
        `SELECT table_schema AS s, table_name AS t, column_name AS c FROM information_schema.columns
         WHERE table_schema NOT IN ('pg_catalog', 'information_schema') AND table_schema NOT LIKE 'pg\\_toast%'
         ORDER BY table_schema, table_name, ordinal_position LIMIT 20000`,
      ))
        ((out[r.s] ??= {})[r.t] ??= []).push(r.c)
      return out
    },

    async graph(schema) {
      const cols = await rows<{
        rel: string
        kind: string
        comment: string | null
        name: string | null
        type: string | null
        notnull: boolean | null
        pk: boolean | null
      }>(
        `SELECT c.relname AS rel, c.relkind AS kind, obj_description(c.oid, 'pg_class') AS comment,
                a.attname AS name, format_type(a.atttypid, a.atttypmod) AS type, a.attnotnull AS notnull,
                EXISTS (SELECT 1 FROM pg_index i WHERE i.indrelid = c.oid AND i.indisprimary
                        AND a.attnum = ANY(i.indkey)) AS pk
         FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
         LEFT JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
         WHERE n.nspname = $1 AND c.relkind IN ('r','p','v','m','f') AND NOT c.relispartition
         ORDER BY c.relname, a.attnum`,
        [schema],
      )
      const tables = new Map<string, SchemaGraph['tables'][number]>()
      for (const r of cols) {
        let t = tables.get(r.rel)
        if (!t) {
          t = { name: r.rel, kind: KINDS[r.kind] ?? 'table', columns: [], comment: r.comment }
          tables.set(r.rel, t)
        }
        if (r.name)
          t.columns.push({ name: r.name, type: r.type ?? '', nullable: !r.notnull, primaryKey: !!r.pk })
      }
      const fks = await rows<{
        name: string
        rel: string
        refschema: string
        reftable: string
        cols: string[]
        refcols: string[]
      }>(
        `SELECT con.conname AS name, c.relname AS rel, fn.nspname AS refschema, fc.relname AS reftable,
                array(SELECT a.attname::text FROM unnest(con.conkey) WITH ORDINALITY k(n, o)
                      JOIN pg_attribute a ON a.attrelid = con.conrelid AND a.attnum = k.n ORDER BY k.o) AS cols,
                array(SELECT a.attname::text FROM unnest(con.confkey) WITH ORDINALITY k(n, o)
                      JOIN pg_attribute a ON a.attrelid = con.confrelid AND a.attnum = k.n ORDER BY k.o) AS refcols
         FROM pg_constraint con JOIN pg_class c ON c.oid = con.conrelid
         JOIN pg_namespace n ON n.oid = c.relnamespace
         JOIN pg_class fc ON fc.oid = con.confrelid JOIN pg_namespace fn ON fn.oid = fc.relnamespace
         WHERE con.contype = 'f' AND n.nspname = $1 AND NOT c.relispartition
         ORDER BY c.relname, con.conname`,
        [schema],
      )
      return {
        schema,
        tables: [...tables.values()],
        foreignKeys: fks.map((r) => ({
          name: r.name,
          table: r.rel,
          columns: r.cols,
          refSchema: r.refschema === schema ? null : r.refschema,
          refTable: r.reftable,
          refColumns: r.refcols,
        })),
      } satisfies SchemaGraph
    },

    query(sql, maxRows) {
      return serial(async () => {
        if (broken) throw broken
        const start = performance.now()
        const cursor = client.query(new Cursor(sql, [], { rowMode: 'array', types: RAW }))
        let read: { rows: unknown[][]; result: pg.QueryResult }
        try {
          read = await new Promise((resolve, reject) =>
            cursor.read(maxRows + 1, (err, r, res) =>
              err ? reject(err) : resolve({ rows: r as unknown[][], result: res }),
            ),
          )
        } finally {
          // Erst schließen, dann weiter abfragen: Ist der Cursor nicht ausgelesen (mehr Zeilen als gelesen), stellt
          // `pg` jede weitere Abfrage hinter ihn – `typeNames` und alles danach warteten dann für immer.
          await cursor.close().catch(() => undefined)
        }
        const { rows: got, result } = read
        const fields = (result.fields ?? []) as pg.FieldDef[]
        await typeNames(fields.map((f) => f.dataTypeID))
        const more = got.length > maxRows
        const columns = fields.map((f) => {
          const type = types.get(f.dataTypeID) ?? String(f.dataTypeID)
          return { name: f.name, type, numeric: NUMERIC.has(type) }
        })
        return {
          columns,
          rows: got
            .slice(0, maxRows)
            .map((r) =>
              r.map((v, i): Cell => (v == null ? null : columns[i]?.type === 'bool' ? v === 't' : String(v))),
            ),
          rowCount: fields.length ? (more ? null : got.length) : (result.rowCount ?? null),
          more,
          command: result.command || firstKeyword(sql),
          durationMs: performance.now() - start,
        } satisfies QueryResult
      })
    },

    exec(sql, params) {
      return serial(async () => {
        if (broken) throw broken
        return (await client.query(sql, params)).rowCount ?? 0
      })
    },

    async useSchema(schema) {
      await serial(() =>
        client.query(
          schema ? `SET search_path TO ${quoteIdent('postgres', schema)}` : `SET search_path TO ${startPath}`,
        ),
      )
    },

    async cancel() {
      if (!pid) return
      const other = new pg.Client(config)
      try {
        await other.connect()
        await other.query('SELECT pg_cancel_backend($1)', [pid])
      } finally {
        await other.end().catch(() => undefined)
      }
    },

    async close() {
      await client.end().catch(() => undefined)
    },
  }

  async function tableDdl(
    oid: number,
    schema: string,
    table: string,
    columns: ColumnInfo[],
    indexes: IndexInfo[],
  ): Promise<string> {
    const cons = await rows<{ name: string; def: string }>(
      `SELECT conname AS name, pg_get_constraintdef(oid, true) AS def FROM pg_constraint
       WHERE conrelid = $1 AND contype IN ('p','u','c','f','x') ORDER BY contype = 'p' DESC, contype, conname`,
      [oid],
    )
    const q = (s: string): string => quoteIdent('postgres', s)
    const lines = [
      ...columns.map(
        (c) =>
          `  ${q(c.name)} ${c.type}${c.default != null ? ` DEFAULT ${c.default}` : ''}${c.nullable ? '' : ' NOT NULL'}`,
      ),
      ...cons.map((c) => `  CONSTRAINT ${q(c.name)} ${c.def}`),
    ]
    const name = qualified('postgres', schema, table)
    const parts = [`CREATE TABLE ${name} (\n${lines.join(',\n')}\n);`]
    const constraintIndexes = new Set(cons.map((c) => c.name))
    for (const ix of indexes)
      if (!constraintIndexes.has(ix.name) && ix.definition) parts.push(`${ix.definition};`)
    for (const c of columns)
      if (c.comment)
        parts.push(`COMMENT ON COLUMN ${name}.${q(c.name)} IS '${c.comment.replace(/'/g, "''")}';`)
    return parts.join('\n\n')
  }

  return session
}
