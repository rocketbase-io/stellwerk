import { readFile, rm } from 'node:fs/promises'
import { basename, join, relative, sep } from 'node:path'
import { parse } from 'yaml'
import type { PluginContext } from '../../../src/shared/plugin-api'
import en from '../locales/en.json'
import { readVars, runAsserts } from '../shared/assert'
import { BruError, pairsOf, parseBru, printSafely, withBlock, type Block } from '../shared/bru'
import { toCurl } from '../shared/curl'
import { importOpenApi, isOpenApi } from '../shared/openapi'
import type {
  Env,
  ImportResponse,
  Incoming,
  InitResponse,
  Outcome,
  Outgoing,
  Request,
  RunStep,
  Saved,
} from '../shared/protocol'
import {
  fill,
  fromRequest,
  prepare,
  PrepareError,
  toRequest,
  type Prepared,
  type RestRequest,
  type Vars,
} from '../shared/request'
import {
  browse,
  defaultsFor,
  dotEnv,
  fileName,
  findCollections,
  freePath,
  hashOf,
  inside,
  isBroad,
  loadCollection,
  readBlocks,
  requestName,
  walk,
  writeText,
} from './files'
import { chooseTransport, send, toData, type Transport } from './send'

const VIEW = 'rest'
const SHOWN = 2 * 1024 * 1024
const MAX_SPEC_BYTES = 20 * 1024 * 1024
/** Ordner einer neuen Sammlung im Projekt. */
const NEW_DIR = 'bruno'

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
  const rootOf = async (groupId: string | null, coll: string): Promise<string> =>
    inside(await projectDir(groupId), coll)

  const slot = (root: string, env: string | null): string => `${root}\n${env ?? ''}`
  /** Text für die Platte; wirft, wenn er sich nicht unverändert wieder lesen ließe. */
  const print = (blocks: readonly Block[]): string => {
    const text = printSafely(blocks)
    if (text === null) throw new Error(ctx.t('error.value'))
    return text
  }
  const secretKey = (root: string, env: string, name: string): string =>
    `env:${hashOf(root).slice(0, 16)}:${env}:${name}`
  const envFile = (root: string, name: string): Promise<string> =>
    inside(root, `environments/${fileName(name)}.bru`)
  const secretNames = async (root: string, env: string): Promise<string[]> => {
    const b = (await readBlocks(await envFile(root, env))).find((x) => x.name === 'vars:secret')
    return b?.kind === 'list' ? b.items.filter((x) => !x.startsWith('~')) : []
  }

  /** Umgebung mit allen, von denen sie erbt (`extends: Basis`), die unterste zuerst. */
  async function envChain(root: string, env: string): Promise<string[]> {
    const out = [env]
    for (;;) {
      const base = (await readBlocks(await envFile(root, out[0]))).find((b) => b.name === 'extends')
      if (base?.kind !== 'line' || out.includes(base.value) || out.length > 10) return out
      out.unshift(base.value)
    }
  }

  async function variables(
    root: string,
    path: string,
    request: RestRequest,
    env: string | null,
  ): Promise<Vars> {
    const { vars } = await defaultsFor(root, path)
    const out: Vars = await dotEnv(root)
    const add = (list: { name: string; value: string; enabled: boolean }[]): void => {
      for (const v of list) if (v.enabled && v.name) out[v.name.replace(/^@/, '')] = v.value
    }
    add(vars)
    // Geerbtes zuerst, die gewählte Umgebung überschreibt es.
    for (const name of env ? await envChain(root, env) : []) {
      add(pairsOf(await readBlocks(await envFile(root, name)), 'vars'))
      for (const key of await secretNames(root, name)) {
        const value = await ctx.secrets.get(secretKey(root, name, key))
        if (value !== null) out[key] = value
      }
    }
    add(request.varsBefore)
    return { ...out, ...remembered.get(slot(root, env)) }
  }

  function problem(e: unknown): string {
    if (e instanceof PrepareError) return ctx.t(`error.${e.code}`, { what: e.detail })
    if (e instanceof BruError) return ctx.t('error.syntax', { line: e.line })
    if (e instanceof Error && e.name === 'TimeoutError') return ctx.t('error.timeout')
    if (e instanceof Error && e.name === 'AbortError') return ctx.t('error.cancelled')
    if (e instanceof Error && e.message === 'path') return ctx.t('error.path')
    const cause = e instanceof Error && e.cause instanceof Error ? `: ${e.cause.message}` : ''
    return (e instanceof Error ? e.message : String(e)) + cause
  }

  async function build(
    root: string,
    path: string,
    request: RestRequest,
    env: string | null,
  ): Promise<{ prepared: Prepared; vars: Vars }> {
    const vars = await variables(root, path, request, env)
    return { prepared: prepare(request, vars, await defaultsFor(root, path)), vars }
  }

  async function execute(
    root: string,
    path: string,
    request: RestRequest,
    env: string | null,
    cancel: AbortSignal,
  ): Promise<Outcome> {
    try {
      const { prepared, vars } = await build(root, path, request, env)
      const seconds = Number((await ctx.settings.get()).timeout) || 30
      const signal = AbortSignal.any([cancel, AbortSignal.timeout(seconds * 1000)])
      transport ??= chooseTransport()
      const r = await send(await transport, prepared, signal, (file) =>
        inside(root, file.replace(/^\.\//, '')),
      )
      const data = toData(r)
      const found = readVars(request.varsAfter, data)
      if (Object.keys(found).length) {
        // Nie über die Umgebung hinaus: ein Token aus „Dev“ hat bei „Prod“ nichts zu suchen.
        const key = slot(root, env)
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

  async function newCollection(project: string, name: string): Promise<string> {
    for (let i = 1; ; i += 1) {
      const id = i > 1 ? `${NEW_DIR}-${i}` : NEW_DIR
      const dir = await inside(project, id)
      // Auch ein leerer oder fremder Ordner bleibt unangetastet.
      if ((await readFile(join(dir, 'bruno.json')).catch(() => null)) || (await exists(dir))) continue
      const config = { version: '1', name, type: 'collection', ignore: ['node_modules', '.git'] }
      await writeText(join(dir, 'bruno.json'), `${JSON.stringify(config, null, 2)}\n`)
      return id
    }
  }
  const exists = (dir: string): Promise<boolean> =>
    readFile(dir).then(
      () => true,
      (e: NodeJS.ErrnoException) => e.code !== 'ENOENT',
    )

  async function readSpec(project: string, source: string): Promise<unknown> {
    let text: string
    if (/^https?:\/\//i.test(source)) {
      transport ??= chooseTransport()
      const p: Prepared = { method: 'GET', url: source, headers: [], body: null, multipart: false }
      const r = await send(await transport, p, AbortSignal.timeout(30_000), () =>
        Promise.reject(new Error('path')),
      )
      if (r.status !== 200 || r.text === null) throw new Error(ctx.t('error.spec'))
      text = r.text
    } else text = await readFile(await inside(project, source), 'utf8')
    if (text.length > MAX_SPEC_BYTES) throw new Error(ctx.t('error.spec'))
    let doc: unknown
    try {
      doc = parse(text, { maxAliasCount: 1000 })
    } catch {
      doc = null
    }
    if (!isOpenApi(doc)) throw new Error(ctx.t('error.spec'))
    return doc
  }

  /** Vorhandene Anfragen (gleiche Methode und Adresse) bleiben, wie sie sind: noch einmal einlesen ergänzt nur Neues. */
  async function importSpec(project: string, coll: string | null, source: string): Promise<ImportResponse> {
    const spec = importOpenApi(await readSpec(project, source), source)
    const id = coll ?? (await newCollection(project, spec.title))
    const root = await inside(project, id)
    const info = await loadCollection(root, { id, name: '' })
    const key = (r: RestRequest): string => `${r.method} ${r.url.split('?')[0]}`
    const have = new Set<string>()
    for (const item of info.items) {
      const r = item.method ? toRequest(await readBlocks(await inside(root, item.path))) : null
      if (r) have.add(key(r))
    }
    let created = 0
    for (const { folder, request } of spec.requests) {
      if (have.has(key(request))) continue
      const path = await freePath(root, folder ? requestName(folder) : '', request.name)
      await writeText(await inside(root, path), print(fromRequest(request)))
      created += 1
    }
    if (!info.envs.length) {
      const env = [{ name: 'baseUrl', value: spec.baseUrl, enabled: true }]
      const used = JSON.stringify(spec.requests)
      const secrets = ['token', 'username', 'password', 'apiKey'].filter((n) => used.includes(`{{${n}}}`))
      const blocks = withBlock([{ name: 'vars', kind: 'pairs', pairs: env }], {
        name: 'vars:secret',
        kind: 'list',
        items: secrets,
      })
      await writeText(await envFile(root, 'Default'), print(blocks))
    }
    return { coll: id, created, skipped: spec.requests.length - created }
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
        return { texts, collections: await findCollections(await projectDir(groupId)) } satisfies InitResponse
      case 'load': {
        const root = await rootOf(groupId, req.coll)
        return loadCollection(root, { id: req.coll, name: '' })
      }
      case 'newCollection':
        return newCollection(await projectDir(groupId), req.name)
      case 'open': {
        const text = await readFile(await inside(await rootOf(groupId, req.coll), req.path), 'utf8')
        const request = toRequest(parseBru(text))
        if (!request) throw new Error(ctx.t('error.notHttp'))
        return { request, hash: hashOf(text) }
      }
      case 'save': {
        const file = await inside(await rootOf(groupId, req.coll), req.path)
        const text = await readFile(file, 'utf8')
        // Zwischendurch von außen geändert (Claude, Git, Bruno): nie überschreiben.
        if (hashOf(text) !== req.hash) return { ok: false, hash: hashOf(text) } satisfies Saved
        const next = print(fromRequest(req.request, parseBru(text)))
        await writeText(file, next)
        return { ok: true, hash: hashOf(next) } satisfies Saved
      }
      case 'create': {
        const root = await rootOf(groupId, req.coll)
        const path = await freePath(root, req.folder, req.request.name)
        await writeText(await inside(root, path), print(fromRequest(req.request)))
        return path
      }
      case 'remove': {
        const file = await inside(await rootOf(groupId, req.coll), req.path)
        if (!file.endsWith('.bru')) throw new Error(ctx.t('error.path'))
        const message = ctx.t('remove.ask', { name: basename(req.path, '.bru') })
        if (!(await ctx.ui.confirm({ message, detail: req.path, ok: ctx.t('remove.ok') }))) return false
        await rm(file)
        return true
      }
      case 'env': {
        const root = await rootOf(groupId, req.coll)
        const names = await secretNames(root, req.name)
        const text = await readFile(await envFile(root, req.name), 'utf8')
        return {
          name: req.name,
          hash: hashOf(text),
          vars: pairsOf(await readBlocks(await envFile(root, req.name)), 'vars'),
          secrets: await Promise.all(
            names.map(async (name) => ({
              name,
              isSet: (await ctx.secrets.get(secretKey(root, req.name, name))) !== null,
              value: null,
            })),
          ),
        } satisfies Env
      }
      case 'saveEnv': {
        const root = await rootOf(groupId, req.coll)
        const { vars, secrets, hash } = req.env
        // Ein Name für Datei, geheime Werte und Auswahl.
        const name = fileName(req.env.name)
        const file = await envFile(root, name)
        const there = await readFile(file, 'utf8').catch(() => null)
        if (hash === null && there !== null) throw new Error(ctx.t('error.exists', { name }))
        if (hash !== null && (there === null || hashOf(there) !== hash))
          throw new Error(ctx.t('error.changed'))
        let blocks = await readBlocks(file)
        blocks = withBlock(blocks, { name: 'vars', kind: 'pairs', pairs: vars.filter((v) => v.name) })
        const items = secrets.map((s) => s.name).filter((n) => /^[\w.-]+$/.test(n))
        const old = blocks.find((b) => b.name === 'vars:secret')
        const notes = old?.kind === 'list' ? old.notes : undefined
        // Ausgeschaltete (`~name`) zeigt der Dialog nicht, sie bleiben stehen.
        if (old?.kind === 'list') items.push(...old.items.filter((x) => x.startsWith('~')))
        blocks = withBlock(blocks, { name: 'vars:secret', kind: 'list', items, notes })
        await writeText(file, print(blocks.length ? blocks : [{ name: 'vars', kind: 'pairs', pairs: [] }]))
        // Erst die Datei: scheitert sie, bleiben auch die geheimen Werte, wie sie waren.
        for (const s of secrets)
          if (s.name && s.value !== null)
            await ctx.secrets.set(secretKey(root, name, s.name), s.value || null)
        return name
      }
      case 'send': {
        const root = await rootOf(groupId, req.coll)
        return exclusive(groupId, (signal) => execute(root, req.path, req.request, req.env, signal))
      }
      case 'cancel':
        running.get(groupId)?.abort()
        return null
      case 'curl': {
        const root = await rootOf(groupId, req.coll)
        return toCurl((await build(root, req.path, req.request, req.env)).prepared)
      }
      case 'run': {
        const root = await rootOf(groupId, req.coll)
        const info = await loadCollection(root, { id: req.coll, name: '' })
        const items = info.items
          .filter((x) => x.method && (!req.folder || x.path.startsWith(`${req.folder}/`)))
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
              const r = toRequest(parseBru(await readFile(await inside(root, item.path), 'utf8')))!
              outcome = await execute(root, item.path, r, req.env, signal)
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
        return importSpec(await projectDir(groupId), req.coll, req.source.trim())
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
function byPlace(a: { path: string; seq: number }, b: { path: string; seq: number }): number {
  const dir = (p: string): string => p.slice(0, p.lastIndexOf('/') + 1)
  return dir(a.path).localeCompare(dir(b.path)) || a.seq - b.seq || a.path.localeCompare(b.path)
}
