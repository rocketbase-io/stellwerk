import { join, relative, sep } from 'node:path'
import type { PluginContext } from '../../../src/shared/plugin-api'
import en from '../locales/en.json'
import { readVars, runAsserts } from '../shared/assert'
import { BruError } from '../shared/bru'
import { toCurl } from '../shared/curl'
import {
  isLocal,
  type Collection,
  type Env,
  type ImportResponse,
  type Incoming,
  type InitResponse,
  type Outcome,
  type Outgoing,
  type Request,
  type RunStep,
  type TreeItem,
} from '../shared/protocol'
import { fill, prepare, PrepareError, type Prepared, type RestRequest, type Vars } from '../shared/request'
import { UserError, type Backend } from './backend'
import { brunoBackend } from './bruno'
import { browse, findCollections, hashOf, inside, isBroad, walk } from './files'
import { LocalStore } from './local'
import { chooseTransport, send, toData, type Transport } from './send'

const VIEW = 'rest'
const SHOWN = 2 * 1024 * 1024

export function activate(ctx: PluginContext): void {
  const texts = Object.fromEntries(Object.keys(en).map((k) => [k, ctx.t(k)]))
  /** Aus Antworten gemerkte Variablen je Sammlung und Umgebung; gelten, bis stellwerk endet. */
  const remembered = new Map<string, Vars>()
  const running = new Map<string | null, AbortController>()
  let transport: Promise<Transport> | null = null

  async function projectDir(groupId: string | null): Promise<string> {
    const p = groupId ? await ctx.projects.get(groupId) : null
    if (!p) throw new Error(ctx.t('error.noProject'))
    if (isBroad(p.folder)) throw new Error(ctx.t('error.broad'))
    return p.folder
  }
  const local = new LocalStore({ dataDir: ctx.dataDir, fetchText, t: (k, vars) => ctx.t(k, vars) })
  async function backend(groupId: string | null, coll: string): Promise<Backend> {
    const project = await projectDir(groupId)
    if (isLocal(coll)) return local.backend(project, coll)
    return brunoBackend(await inside(project, coll), {
      id: coll,
      name: coll.slice(coll.lastIndexOf('/') + 1),
    })
  }
  async function collections(project: string): Promise<Collection[]> {
    const bruno = (await findCollections(project)).map((c) => ({ ...c, name: `${c.name} (Bruno)` }))
    return [...(await local.list(project)), ...bruno]
  }

  async function fetchText(url: string): Promise<string> {
    transport ??= chooseTransport()
    const p: Prepared = { method: 'GET', url, headers: [], body: null, multipart: false, skipped: [] }
    const r = await send(await transport, p, AbortSignal.timeout(30_000), () =>
      Promise.reject(new Error('path')),
    )
    if (r.status !== 200 || r.text === null) throw new UserError('error.spec')
    return r.text
  }

  const slot = (key: string, env: string | null): string => `${key}\n${env ?? ''}`
  const secretKey = (key: string, env: string, name: string): string =>
    `env:${hashOf(key).slice(0, 16)}:${env}:${name}`

  async function variables(
    b: Backend,
    inherited: { name: string; value: string; enabled: boolean }[],
    request: RestRequest,
    env: string | null,
  ): Promise<Vars> {
    const out: Vars = await b.dotEnv()
    const add = (list: typeof inherited): void => {
      for (const v of list) if (v.enabled && v.name) out[v.name.replace(/^@/, '')] = v.value
    }
    add(inherited)
    // Geerbtes zuerst, die gewählte Umgebung überschreibt es.
    for (const e of env ? await b.envChain(env) : []) {
      add(e.vars)
      for (const key of e.secrets) {
        const value = await ctx.secrets.get(secretKey(b.key, e.name, key))
        if (value !== null) out[key] = value
      }
    }
    add(request.varsBefore)
    return { ...out, ...remembered.get(slot(b.key, env)) }
  }

  function problem(e: unknown): string {
    if (e instanceof UserError) return ctx.t(e.text, e.vars)
    if (e instanceof PrepareError) return ctx.t(`error.${e.code}`, { what: e.detail })
    if (e instanceof BruError) return ctx.t('error.syntax', { line: e.line })
    if (e instanceof Error && e.name === 'TimeoutError') return ctx.t('error.timeout')
    if (e instanceof Error && e.name === 'AbortError') return ctx.t('error.cancelled')
    if (e instanceof Error && e.message === 'path') return ctx.t('error.path')
    const cause = e instanceof Error && e.cause instanceof Error ? `: ${e.cause.message}` : ''
    return (e instanceof Error ? e.message : String(e)) + cause
  }

  async function build(
    b: Backend,
    path: string,
    request: RestRequest,
    env: string | null,
  ): Promise<{ prepared: Prepared; vars: Vars }> {
    const defaults = await b.defaults(path)
    const vars = await variables(b, defaults.vars, request, env)
    return { prepared: prepare(request, vars, defaults), vars }
  }

  async function execute(
    b: Backend,
    path: string,
    request: RestRequest,
    env: string | null,
    cancel: AbortSignal,
  ): Promise<Outcome> {
    try {
      const { prepared, vars } = await build(b, path, request, env)
      const seconds = Number((await ctx.settings.get()).timeout) || 30
      const signal = AbortSignal.any([cancel, AbortSignal.timeout(seconds * 1000)])
      transport ??= chooseTransport()
      const r = await send(await transport, prepared, signal, (file) =>
        inside(b.files, file.replace(/^\.\//, '')),
      )
      const data = toData(r)
      const found = readVars(request.varsAfter, data)
      if (Object.keys(found).length) {
        // Nie über die Umgebung hinaus: ein Token aus „Dev“ hat bei „Prod“ nichts zu suchen.
        const key = slot(b.key, env)
        remembered.set(key, { ...remembered.get(key), ...found })
      }
      const asserts = runAsserts(request.asserts, data, (s) => fill(s, { ...vars, ...found }, new Set()))
      const cut = r.text !== null && r.text.length > SHOWN
      return {
        ok: true,
        sent: {
          ...r,
          text: cut ? r.text!.slice(0, SHOWN) : r.text,
          truncated: r.truncated || cut,
          asserts,
          skipped: prepared.skipped,
          vars: found,
        },
      }
    } catch (e) {
      return { ok: false, error: problem(e) }
    }
  }

  /** Eine Anfrage oder ein Lauf je Projekt; ein neuer bricht den alten ab. */
  async function exclusive<T>(groupId: string | null, fn: (signal: AbortSignal) => Promise<T>): Promise<T> {
    running.get(groupId)?.abort()
    const c = new AbortController()
    running.set(groupId, c)
    try {
      return await fn(c.signal)
    } finally {
      if (running.get(groupId) === c) running.delete(groupId)
    }
  }

  async function findSpecs(project: string): Promise<string[]> {
    const out: string[] = []
    await walk(project, (dir, files) => {
      for (const f of files)
        if (/(openapi|swagger|api-docs).*\.(ya?ml|json)$/i.test(f) && out.length < 50)
          out.push(relative(project, join(dir, f)).split(sep).join('/'))
    })
    return out
  }

  async function handle(groupId: string | null, req: Request): Promise<unknown> {
    switch (req.type) {
      case 'init':
        return { texts, collections: await collections(await projectDir(groupId)) } satisfies InitResponse
      case 'load':
        return (await backend(groupId, req.coll)).load(req.fresh === true)
      case 'newCollection':
        return local.create(await projectDir(groupId), req.name)
      case 'removeCollection': {
        const project = await projectDir(groupId)
        const { name, key } = await local.backend(project, req.coll).then(async (b) => ({
          name: (await b.settings()).name,
          key: b.key,
        }))
        const message = ctx.t('coll.removeAsk', { name })
        const detail = ctx.t('coll.removeDetail')
        if (!(await ctx.ui.confirm({ message, detail, ok: ctx.t('coll.removeOk') }))) return false
        for (const e of await local.remove(project, req.coll))
          for (const s of e.secrets) await ctx.secrets.set(secretKey(key, e.name, s), null)
        return true
      }
      case 'settings':
        return (await backend(groupId, req.coll)).settings()
      case 'saveSettings':
        return (await backend(groupId, req.coll)).saveSettings(req.settings)
      case 'open':
        return (await backend(groupId, req.coll)).open(req.path)
      case 'save':
        return (await backend(groupId, req.coll)).save(req.path, req.request, req.hash)
      case 'create':
        return (await backend(groupId, req.coll)).create(req.folder, req.request)
      case 'remove': {
        const b = await backend(groupId, req.coll)
        const item = (await b.load(false)).items.find((x) => x.path === req.path)
        if (!item) throw new UserError('error.gone')
        const what = item.removable ? 'remove' : 'reset'
        const message = ctx.t(`${what}.ask`, { name: item.name })
        if (!(await ctx.ui.confirm({ message, ok: ctx.t(`${what}.ok`) }))) return false
        await b.remove(req.path)
        return true
      }
      case 'env': {
        const b = await backend(groupId, req.coll)
        const e = await b.env(req.name)
        const secrets = await Promise.all(
          e.secrets.map(async (name) => ({
            name,
            isSet: (await ctx.secrets.get(secretKey(b.key, req.name, name))) !== null,
            value: null,
          })),
        )
        return { name: e.name, hash: e.hash, vars: e.vars, secrets } satisfies Env
      }
      case 'saveEnv': {
        const b = await backend(groupId, req.coll)
        const gone = req.env.hash === null ? [] : (await b.env(req.env.name)).secrets
        const name = await b.saveEnv(req.env)
        // Erst die Umgebung: scheitert sie, bleiben auch die geheimen Werte, wie sie waren.
        for (const s of req.env.secrets)
          if (s.name && s.value !== null)
            await ctx.secrets.set(secretKey(b.key, name, s.name), s.value || null)
        for (const n of gone)
          if (!req.env.secrets.some((s) => s.name === n))
            await ctx.secrets.set(secretKey(b.key, name, n), null)
        return name
      }
      case 'send': {
        const b = await backend(groupId, req.coll)
        return exclusive(groupId, (signal) => execute(b, req.path, req.request, req.env, signal))
      }
      case 'cancel':
        running.get(groupId)?.abort()
        return null
      case 'curl': {
        const b = await backend(groupId, req.coll)
        return toCurl((await build(b, req.path, req.request, req.env)).prepared)
      }
      case 'run': {
        const b = await backend(groupId, req.coll)
        const items = (await b.load(false)).items
          .filter((x) => x.method && (!req.folder || `${x.folder}/`.startsWith(`${req.folder}/`)))
          .sort(byPlace)
        if (!items.length) return 0
        const ok = await ctx.ui.confirm({
          message: ctx.t('run.ask', { count: items.length }),
          detail: ctx.t('run.detail', { env: req.env ?? '–' }),
          ok: ctx.t('run.ok'),
        })
        if (!ok) return null
        return exclusive(groupId, async (signal) => {
          for (const item of items) {
            if (signal.aborted) break
            let outcome: Outcome
            try {
              outcome = await execute(b, item.path, (await b.open(item.path)).request, req.env, signal)
              if (outcome.ok) outcome.sent.text = null
            } catch (e) {
              outcome = { ok: false, error: problem(e) }
            }
            const step: RunStep = { path: item.path, outcome }
            ctx.webview.post(VIEW, { type: 'step', step } satisfies Outgoing, groupId)
          }
          return items.length
        })
      }
      case 'browse':
        return browse(await inside(await projectDir(groupId), req.dir))
      case 'specs':
        return findSpecs(await projectDir(groupId))
      case 'import':
        return local.import(await projectDir(groupId), req.source.trim()) satisfies Promise<ImportResponse>
    }
  }

  ctx.webview.onMessage(VIEW, ({ groupId, data }) => {
    const { id, req } = data as Incoming
    const reply = (m: Outgoing): void => ctx.webview.post(VIEW, m, groupId)
    handle(groupId, req).then(
      (r) => reply({ type: 'reply', id, ok: true, data: r }),
      (e: unknown) => reply({ type: 'reply', id, ok: false, error: problem(e) }),
    )
  })
}

/** Reihenfolge des Laufs: Ordner für Ordner, darin nach `seq` wie in Bruno. */
const byPlace = (a: TreeItem, b: TreeItem): number =>
  a.folder.localeCompare(b.folder) || a.seq - b.seq || a.path.localeCompare(b.path)
