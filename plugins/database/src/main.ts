import { existsSync } from 'node:fs'
import type { PluginContext } from '../../../src/shared/plugin-api'
import en from '../locales/en.json'
import { detectConnections } from './detect'
import { openSession, sqlitePath, type Session } from './drivers'
import type {
  ConnectionConfig,
  Incoming,
  InitResponse,
  Outgoing,
  Request,
  RunResponse,
  StatementResult,
  TableRef,
} from '../shared/protocol'
import { buildEdits, preview, type RowEdit, type Statement } from '../shared/edit'
import { dataQuery, isSafeFilter, isUnboundedWrite, isWrite } from '../shared/sql'

const VIEW = 'db'
const HISTORY_MAX = 30
const HISTORY_CHARS = 2000

/** Verbindungen je Projektordner. */
type Store = Record<string, ConnectionConfig[]>

export function activate(ctx: PluginContext): void {
  const sessions = new Map<string, Promise<Session>>()
  const schemaOf = new Map<string, string | null>()
  const texts = Object.fromEntries(Object.keys(en).map((k) => [k, ctx.t(k)]))

  const folderOf = async (groupId: string | null): Promise<string | null> =>
    groupId ? ((await ctx.projects.get(groupId))?.folder ?? null) : null

  const loadStore = async (): Promise<Store> => ((await ctx.storage.get('connections')) as Store | null) ?? {}

  const connectionsOf = async (groupId: string | null): Promise<ConnectionConfig[]> => {
    const folder = await folderOf(groupId)
    return folder ? ((await loadStore())[folder] ?? []) : []
  }

  const find = async (groupId: string | null, connId: string): Promise<ConnectionConfig> => {
    const c = (await connectionsOf(groupId)).find((x) => x.id === connId)
    if (!c) throw new Error(ctx.t('error.unknownConnection'))
    return c
  }

  const broadcast = (msg: Outgoing): void => ctx.webview.post(VIEW, msg)

  const open = async (
    config: ConnectionConfig,
    password: string | null,
    folder: string | null,
  ): Promise<Session> => {
    if (config.dialect === 'sqlite' && !config.readOnly && !existsSync(sqlitePath(config.file, folder)))
      throw new Error(ctx.t('error.noFile', { file: config.file }))
    return openSession(config, password ?? (await ctx.secrets.get(`pw:${config.id}`)) ?? '', folder)
  }

  const session = async (groupId: string | null, connId: string): Promise<Session> => {
    let s = sessions.get(connId)
    if (!s) {
      const config = await find(groupId, connId)
      s = open(config, null, await folderOf(groupId))
      sessions.set(connId, s)
      s.then(
        () => broadcast({ type: 'state', connId, state: 'connected' }),
        () => sessions.delete(connId),
      )
    }
    return s
  }

  const disconnect = async (connId: string): Promise<void> => {
    const s = sessions.get(connId)
    sessions.delete(connId)
    schemaOf.delete(connId)
    if (s) await (await s.catch(() => null))?.close()
    broadcast({ type: 'state', connId, state: 'disconnected' })
  }

  /** Abgebrochene Verbindung (Server weg, Netz weg): Sitzung verwerfen, damit der nächste Versuch neu verbindet. */
  const guard = async <T>(connId: string, work: () => Promise<T>): Promise<T> => {
    try {
      return await work()
    } catch (e) {
      const code = (e as { code?: string }).code
      if (code && /ECONNRESET|EPIPE|ETIMEDOUT|PROTOCOL_CONNECTION_LOST|57P01/.test(code))
        void disconnect(connId)
      else if (/Connection terminated|not queryable|closed state/i.test(String((e as Error).message)))
        void disconnect(connId)
      throw e
    }
  }

  const settings = async (): Promise<{ pageSize: number; maxRows: number }> => {
    const s = await ctx.settings.get()
    const n = (v: unknown, d: number, max: number): number =>
      Math.min(max, Math.max(10, Math.round(Number(v) || d)))
    return { pageSize: n(s.pageSize, 200, 5000), maxRows: n(s.maxRows, 1000, 50000) }
  }

  const remember = async (connId: string, statements: string[]): Promise<void> => {
    const all = ((await ctx.storage.get('history')) as Record<string, string[]> | null) ?? {}
    const list = all[connId] ?? []
    for (const sql of statements) {
      const s = sql.slice(0, HISTORY_CHARS)
      const i = list.indexOf(s)
      if (i >= 0) list.splice(i, 1)
      list.unshift(s)
    }
    all[connId] = list.slice(0, HISTORY_MAX)
    await ctx.storage.set('history', all)
  }

  const run = async (
    groupId: string | null,
    connId: string,
    statements: string[],
    schema: string | null,
  ): Promise<RunResponse> => {
    const config = await find(groupId, connId)
    const writes = statements.filter(isWrite)
    if (config.readOnly && writes.length) throw new Error(ctx.t('error.readOnly'))
    const unbounded = statements.find(isUnboundedWrite)
    if (
      unbounded &&
      !(await ctx.ui.confirm({
        message: ctx.t('confirm.unbounded'),
        detail: unbounded,
        ok: ctx.t('confirm.run'),
      }))
    )
      return { results: [] }
    if (
      !unbounded &&
      config.production &&
      writes.length &&
      !(await ctx.ui.confirm({
        message: ctx.t('confirm.production', { name: config.name }),
        detail: writes.join(';\n\n'),
        ok: ctx.t('confirm.run'),
      }))
    )
      return { results: [] }
    const s = await session(groupId, connId)
    if (schemaOf.get(connId) !== schema) {
      await guard(connId, () => s.useSchema(schema))
      schemaOf.set(connId, schema)
    }
    void remember(connId, statements)
    const { maxRows } = await settings()
    const results: StatementResult[] = []
    for (const sql of statements) {
      try {
        results.push({ sql, result: await guard(connId, () => s.query(sql, maxRows)) })
      } catch (e) {
        results.push({ sql, error: describe(e, (k) => ctx.t(k)) })
        break
      }
    }
    return { results }
  }

  /** Anweisungen für Änderungen aus dem Grid; der Primärschlüssel kommt frisch aus der Datenbank. */
  const prepareEdits = async (
    groupId: string | null,
    connId: string,
    ref: TableRef,
    edits: RowEdit[],
  ): Promise<{ config: ConnectionConfig; statements: Statement[] }> => {
    const config = await find(groupId, connId)
    const s = await session(groupId, connId)
    const st = await guard(connId, () => s.structure(ref, 'table'))
    const pk = st.columns.filter((c) => c.primaryKey).map((c) => c.name)
    if (!pk.length) throw new Error(ctx.t('error.noPrimaryKey'))
    const columns = st.columns.map((c) => c.name)
    return { config, statements: buildEdits(config.dialect, ref.schema, ref.table, pk, columns, edits) }
  }

  /**
   * Änderungen in einer Transaktion über eine eigene Verbindung (stört keine offene Transaktion der Konsole). Trifft
   * eine Anweisung nicht genau eine Zeile, wird alles zurückgerollt.
   */
  const applyEdits = async (
    groupId: string | null,
    connId: string,
    ref: TableRef,
    edits: RowEdit[],
  ): Promise<{ applied: number }> => {
    const { config, statements } = await prepareEdits(groupId, connId, ref, edits)
    if (config.readOnly) throw new Error(ctx.t('error.readOnly'))
    if (!statements.length) return { applied: 0 }
    if (
      config.production &&
      !(await ctx.ui.confirm({
        message: ctx.t('confirm.production', { name: config.name }),
        detail: statements.map((x) => preview(config.dialect, x)).join('\n'),
        ok: ctx.t('confirm.apply'),
      }))
    )
      return { applied: 0 }
    const s = await open(config, null, await folderOf(groupId))
    const d = config.dialect
    try {
      if (d === 'mysql') await s.exec('SET SESSION innodb_lock_wait_timeout = 5', [])
      await s.exec(d === 'mysql' ? 'START TRANSACTION' : 'BEGIN', [])
      if (d === 'postgres') await s.exec("SET LOCAL lock_timeout = '5s'", [])
      for (const x of statements) {
        const n = await s.exec(x.sql, x.params)
        if (n !== x.expect) throw new Error(ctx.t('error.rowCount', { n, sql: preview(d, x) }))
      }
      await s.exec('COMMIT', [])
      return { applied: statements.length }
    } catch (e) {
      await s.exec('ROLLBACK', []).catch(() => undefined)
      throw e
    } finally {
      await s.close()
    }
  }

  const handle = async (groupId: string | null, req: Request): Promise<unknown> => {
    switch (req.type) {
      case 'init': {
        const conns = await connectionsOf(groupId)
        const p = groupId ? await ctx.projects.get(groupId) : null
        return {
          connections: conns,
          texts,
          project: p ? { name: p.name, folder: p.folder } : null,
          ...(await settings()),
        } satisfies InitResponse
      }
      case 'hasPassword':
        // Erst hier, nicht beim Start: der Schlüsselbund fragt sonst, bevor die Ansicht steht.
        return !!(await ctx.secrets.get(`pw:${req.connId}`))
      case 'detect': {
        const folder = await folderOf(groupId)
        return folder ? detectConnections(folder) : []
      }
      case 'save': {
        const folder = await folderOf(groupId)
        if (!folder) throw new Error(ctx.t('error.noProject'))
        const store = await loadStore()
        const list = store[folder] ?? []
        const i = list.findIndex((c) => c.id === req.config.id)
        if (i >= 0) list[i] = req.config
        else list.push(req.config)
        store[folder] = list
        await ctx.storage.set('connections', store)
        if (req.password !== null) await ctx.secrets.set(`pw:${req.config.id}`, req.password || null)
        await disconnect(req.config.id)
        return list
      }
      case 'remove': {
        const folder = await folderOf(groupId)
        if (!folder) throw new Error(ctx.t('error.noProject'))
        await disconnect(req.connId)
        const store = await loadStore()
        store[folder] = (store[folder] ?? []).filter((c) => c.id !== req.connId)
        await ctx.storage.set('connections', store)
        await ctx.secrets.set(`pw:${req.connId}`, null)
        const history = ((await ctx.storage.get('history')) as Record<string, string[]> | null) ?? {}
        delete history[req.connId]
        await ctx.storage.set('history', history)
        return store[folder]
      }
      case 'test': {
        const s = await open(req.config, req.password, await folderOf(groupId))
        try {
          const r = await s.query('SELECT 1', 1)
          return { ms: Math.round(r.durationMs) }
        } finally {
          await s.close()
        }
      }
      case 'connect':
        await session(groupId, req.connId)
        return null
      case 'disconnect':
        await disconnect(req.connId)
        return null
      case 'schemas':
        return guard(req.connId, async () => (await session(groupId, req.connId)).schemas())
      case 'objects':
        return guard(req.connId, async () => (await session(groupId, req.connId)).objects(req.schema))
      case 'structure':
        return guard(req.connId, async () =>
          (await session(groupId, req.connId)).structure(req.ref, req.kind),
        )
      case 'completion':
        return guard(req.connId, async () => (await session(groupId, req.connId)).completion())
      case 'graph':
        return guard(req.connId, async () => (await session(groupId, req.connId)).graph(req.schema))
      case 'saveFile':
        return ctx.ui.saveFile({ name: req.name, data: req.data, encoding: req.encoding, groupId })
      case 'data': {
        const config = await find(groupId, req.connId)
        if (!isSafeFilter(req.req.where, config.dialect)) throw new Error(ctx.t('error.filter'))
        const sql = dataQuery(config.dialect, req.req.schema, req.req.table, {
          where: req.req.where,
          orderBy: req.req.orderBy,
          limit: req.req.limit + 1,
          offset: req.req.offset,
        })
        const s = await session(groupId, req.connId)
        return guard(req.connId, () => s.query(sql, req.req.limit))
      }
      case 'run':
        return run(groupId, req.connId, req.statements, req.schema)
      case 'cancel': {
        const s = sessions.get(req.connId)
        if (s) await (await s).cancel()
        return null
      }
      case 'history':
        return (
          (((await ctx.storage.get('history')) as Record<string, string[]> | null) ?? {})[req.connId] ?? []
        )
      case 'confirm':
        return ctx.ui.confirm({ message: req.message, detail: req.detail, ok: req.ok })
      case 'previewEdits': {
        const { config, statements } = await prepareEdits(groupId, req.connId, req.ref, req.edits)
        return statements.map((x) => preview(config.dialect, x))
      }
      case 'applyEdits':
        return applyEdits(groupId, req.connId, req.ref, req.edits)
    }
  }

  ctx.webview.onMessage(VIEW, ({ groupId, data }) => {
    const { id, req } = data as Incoming
    if (typeof id !== 'number' || !req) return
    handle(groupId, req).then(
      (result) =>
        ctx.webview.post(VIEW, { type: 'reply', id, ok: true, data: result } satisfies Outgoing, groupId),
      (e) => {
        ctx.webview.post(
          VIEW,
          { type: 'reply', id, ok: false, error: describe(e, (k) => ctx.t(k)) } satisfies Outgoing,
          groupId,
        )
      },
    )
  })
}

/** Fehlermeldung samt Detail/Hinweis von Postgres bzw. Code von MySQL. */
function describe(e: unknown, t?: (key: string) => string): string {
  if (!(e instanceof Error)) return String(e)
  if ((e as { code?: string }).code === 'CANCELLED' && t) return t('error.cancelled')
  if (e instanceof AggregateError && e.errors.length) return describe(e.errors[0])
  const x = e as Error & { detail?: string; hint?: string; code?: string }
  const parts = [x.message || x.code || 'Error']
  if (x.detail) parts.push(x.detail)
  if (x.hint) parts.push(`Hint: ${x.hint}`)
  return parts.join('\n')
}
