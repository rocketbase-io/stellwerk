import { randomUUID } from 'node:crypto'
import { readFile, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { parse } from 'yaml'
import type { Pair } from '../shared/bru'
import { importOpenApi, isOpenApi, type Imported } from '../shared/openapi'
import type { AuthChoice, Collection, Opened, TreeItem } from '../shared/protocol'
import { emptyRequest, type Method, type RestRequest } from '../shared/request'
import { isSecretName, UserError, type Backend, type StoredEnv } from './backend'
import { hashOf, inside, writeText } from './files'

// Sammlungen in den App-Daten: Die Anfragen kommen bei jedem Laden frisch aus der OpenAPI-Beschreibung, gespeichert
// wird nur, was davon abweicht oder neu ist. Ins Projekt schreibt hier nichts.

const MAX_SPEC_BYTES = 20 * 1024 * 1024
const SPEC = 'spec:'
const OWN = 'own:'

interface Changed {
  /** Nur die Felder, die von der Beschreibung abweichen: alles andere folgt ihr weiter. */
  patch: Partial<RestRequest>
  /** Wie die Anfrage zuletzt aussah – verschwindet sie aus der Beschreibung, geht die Anpassung nicht verloren. */
  was: { name: string; method: Method; url: string; folder: string; seq: number }
}
interface Local extends AuthChoice {
  id: string
  name: string
  source: string | null
  headers: Pair[]
  envs: StoredEnv[]
  changed: Record<string, Changed>
  own: { id: string; folder: string; request: RestRequest }[]
}
interface ProjectFile {
  folder: string
  collections: Local[]
}

interface Spec {
  imported: Imported | null
  note: { key: 'source.old' | 'source.none'; what: string } | null
}

const isUrl = (s: string): boolean => /^https?:\/\//i.test(s)

export interface LocalDeps {
  dataDir: string
  /** Text unter einer Adresse; wirft bei allem außer 200. */
  fetchText(url: string): Promise<string>
  t(key: string, vars?: Record<string, string>): string
}

export class LocalStore {
  private chains = new Map<string, Promise<unknown>>()
  /** Zuletzt gelesene Beschreibung je Quelle; `stamp` = Stand der Datei. */
  private specs = new Map<string, { stamp: string; imported: Imported }>()

  constructor(private deps: LocalDeps) {}

  private file = (project: string): string =>
    join(this.deps.dataDir, 'collections', `${hashOf(project).slice(0, 24)}.json`)

  private async read(project: string): Promise<ProjectFile> {
    let text: string
    try {
      text = await readFile(this.file(project), 'utf8')
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return { folder: project, collections: [] }
      throw e
    }
    try {
      const raw = JSON.parse(text) as ProjectFile
      if (Array.isArray(raw.collections)) return raw
    } catch {
      // unten
    }
    // Nie mit einem leeren Stand überschreiben.
    throw new UserError('error.data', { what: this.file(project) })
  }

  /** Lesen, ändern, schreiben – je Projekt nacheinander. */
  private change<T>(project: string, fn: (f: ProjectFile) => T): Promise<T> {
    const next = (this.chains.get(project) ?? Promise.resolve())
      .catch(() => undefined)
      .then(async () => {
        const f = await this.read(project)
        const out = fn(f)
        await writeText(this.file(project), JSON.stringify(f))
        return out
      })
    this.chains.set(project, next)
    return next
  }

  async list(project: string): Promise<Collection[]> {
    return (await this.read(project)).collections.map(({ id, name }) => ({ id, name }))
  }

  // ---------- Beschreibung ----------

  private parseSpec(text: string, source: string): Imported {
    let doc: unknown = null
    try {
      if (text.length <= MAX_SPEC_BYTES) doc = parse(text, { maxAliasCount: 1000 })
    } catch {
      // unten
    }
    if (!isOpenApi(doc)) throw new UserError('error.spec')
    return importOpenApi(doc, source)
  }

  private async readSpec(project: string, source: string, fresh: boolean): Promise<Imported> {
    const key = `${isUrl(source) ? '' : project}\n${source}`
    const hit = this.specs.get(key)
    const keep = (stamp: string, text: string): Imported => {
      const imported = this.parseSpec(text, source)
      this.specs.set(key, { stamp, imported })
      return imported
    }
    if (!isUrl(source)) {
      const file = await inside(project, source)
      const s = await stat(file)
      const stamp = `${s.mtimeMs}:${s.size}`
      return hit?.stamp === stamp ? hit.imported : keep(stamp, await readFile(file, 'utf8'))
    }
    if (hit && !fresh) return hit.imported
    // Die letzte Fassung liegt daneben: der Server (oft der eigene, lokale) muss zum Ansehen nicht laufen.
    const copy = join(this.deps.dataDir, 'specs', hashOf(source).slice(0, 24))
    const saved = fresh ? null : await readFile(copy, 'utf8').catch(() => null)
    if (saved !== null) return keep('', saved)
    const text = await this.deps.fetchText(source)
    const imported = keep('', text)
    await writeText(copy, text)
    return imported
  }

  /** Beschreibung zum Anzeigen: Ist sie nicht lesbar, gilt der letzte Stand, und ein Hinweis sagt es. */
  private async spec(project: string, source: string | null, fresh = false): Promise<Spec> {
    if (source === null) return { imported: null, note: null }
    try {
      return { imported: await this.readSpec(project, source, fresh), note: null }
    } catch {
      const old = this.specs.get(`${isUrl(source) ? '' : project}\n${source}`)?.imported
      const saved =
        old ?? (isUrl(source) && fresh ? await this.readSpec(project, source, false).catch(() => null) : null)
      return { imported: saved, note: { key: saved ? 'source.old' : 'source.none', what: source } }
    }
  }

  // ---------- Sammlungen ----------

  private async add(project: string, c: Partial<Local>): Promise<string> {
    const id = `local:${randomUUID().slice(0, 8)}`
    const base: Local = {
      id,
      name: 'API',
      source: null,
      headers: [],
      auth: 'none',
      authFields: {},
      envs: [],
      changed: {},
      own: [],
    }
    await this.change(project, (f) => void f.collections.push({ ...base, ...c, id }))
    return id
  }

  create(project: string, name: string): Promise<string> {
    return this.add(project, { name })
  }

  /** Beschreibung als Sammlung; dieselbe Quelle ein zweites Mal öffnet die vorhandene. */
  async import(project: string, source: string): Promise<{ coll: string; count: number }> {
    const spec = await this.readSpec(project, source, true)
    const count = spec.requests.length
    const there = (await this.read(project)).collections.find((c) => c.source === source)
    if (there) return { coll: there.id, count }
    const used = JSON.stringify([spec.auth, spec.requests])
    const env: StoredEnv = {
      name: 'Default',
      vars: [{ name: 'baseUrl', value: spec.baseUrl, enabled: true }],
      secrets: ['token', 'username', 'password', 'apiKey'].filter((n) => used.includes(`{{${n}}}`)),
    }
    return { coll: await this.add(project, { name: spec.title, source, ...spec.auth, envs: [env] }), count }
  }

  /** Entfernt die Sammlung und liefert ihre Umgebungen, damit auch die geheimen Werte verschwinden. */
  remove(project: string, id: string): Promise<StoredEnv[]> {
    return this.change(project, (f) => {
      const c = f.collections.find((x) => x.id === id)
      f.collections = f.collections.filter((x) => x.id !== id)
      // Die Kopie einer Beschreibung aus dem Netz nicht liegen lassen; andere holen sie sich bei Bedarf neu.
      if (c?.source && isUrl(c.source))
        void rm(join(this.deps.dataDir, 'specs', hashOf(c.source).slice(0, 24)), { force: true })
      return c?.envs ?? []
    })
  }

  async backend(project: string, id: string): Promise<Backend> {
    const find = (f: ProjectFile): Local => {
      const c = f.collections.find((x) => x.id === id)
      if (!c) throw new UserError('error.gone')
      return c
    }
    const get = async (): Promise<Local> => find(await this.read(project))
    const change = <T>(fn: (c: Local) => T): Promise<T> => this.change(project, (f) => fn(find(f)))
    await get()

    type Base = { folder: string; request: RestRequest } | null
    const bases = async (c: Local): Promise<Map<string, NonNullable<Base>>> =>
      new Map(((await this.spec(project, c.source)).imported?.requests ?? []).map((r) => [r.key, r]))
    /** Ohne Beschreibung (verschwunden oder nicht lesbar) trägt der letzte bekannte Stand. */
    const merged = (base: Base, ch: Changed | undefined): RestRequest | null => {
      if (!base && !ch) return null
      const { name = '', method = 'get', url = '', seq = 1 } = ch?.was ?? {}
      return { ...(base?.request ?? { ...emptyRequest(name, seq), method, url }), ...ch?.patch }
    }
    const hash = (r: unknown): string => hashOf(JSON.stringify(r))
    const read = async (c: Local, path: string): Promise<Opened & { base: Base }> => {
      const own = c.own.find((x) => path === OWN + x.id)
      const key = path.slice(SPEC.length)
      const base = own ? null : ((await bases(c)).get(key) ?? null)
      const request = own?.request ?? (path.startsWith(SPEC) ? merged(base, c.changed[key]) : null)
      if (!request) throw new UserError('error.gone')
      return { request, hash: hash(request), base }
    }
    const envHash = (e: StoredEnv): string => hash([e.vars, e.secrets])
    const settingsHash = (c: Local): string => hash([c.name, c.headers, c.auth, c.authFields])

    return {
      key: id,
      files: project,
      dotEnv: async () => ({}),
      load: async (fresh) => {
        const c = await get()
        const { imported, note } = await this.spec(project, c.source, fresh)
        const items: TreeItem[] = []
        const seen = new Set<string>()
        for (const { key, folder, request } of imported?.requests ?? []) {
          seen.add(key)
          const r = merged({ folder, request }, c.changed[key])!
          const { method, seq } = r
          const changed = Object.hasOwn(c.changed, key)
          items.push({ path: SPEC + key, folder, name: r.name, method, seq, changed, removable: false })
        }
        for (const [key, ch] of Object.entries(c.changed))
          if (!seen.has(key)) {
            const { name, folder, method, seq } = ch.was
            items.push({ path: SPEC + key, folder, name, method, seq, changed: false, removable: true })
          }
        for (const { id: own, folder, request: r } of c.own)
          items.push({
            path: OWN + own,
            folder,
            name: r.name,
            method: r.method,
            seq: r.seq,
            changed: false,
            removable: true,
          })
        // Auch die Ordner über einem Ordner, in denen selbst nichts liegt.
        const folders = new Set(
          items.flatMap(({ folder }) => {
            const parts = folder ? folder.split('/') : []
            return parts.map((_, i) => parts.slice(0, i + 1).join('/'))
          }),
        )
        return {
          id,
          name: c.name,
          folders: [...folders].sort((a, b) => a.localeCompare(b)),
          items,
          envs: c.envs.map((e) => e.name),
          note: note && this.deps.t(note.key, { what: note.what }),
        }
      },
      open: async (path) => {
        const { request, hash: h } = await read(await get(), path)
        // Kopie: das Original ist die gemerkte Beschreibung.
        return { request: structuredClone(request), hash: h }
      },
      save: async (path, request, expected) => {
        const { base } = await read(await get(), path)
        return change((c) => {
          const own = c.own.find((x) => path === OWN + x.id)
          const key = path.slice(SPEC.length)
          const now = hash(own?.request ?? merged(base, c.changed[key]))
          if (now !== expected) return { ok: false as const, hash: now }
          if (own) {
            own.request = request
            return { ok: true as const, hash: hash(request) }
          }
          const from = base?.request ?? merged(null, { patch: {}, was: c.changed[key].was })!
          const patch = Object.fromEntries(
            Object.entries(request).filter(
              ([k, v]) => JSON.stringify(v) !== JSON.stringify(from[k as keyof RestRequest]),
            ),
          )
          const { name, method, url, seq } = from
          if (Object.keys(patch).length || !base)
            c.changed[key] = {
              patch,
              was: { name, method, url, seq, folder: base?.folder ?? c.changed[key].was.folder },
            }
          else delete c.changed[key]
          return { ok: true as const, hash: hash(merged(base, c.changed[key])) }
        })
      },
      create: (folder, request) =>
        change((c) => {
          const own = randomUUID().slice(0, 8)
          c.own.push({ id: own, folder, request })
          return OWN + own
        }),
      remove: (path) =>
        change((c) => {
          c.own = c.own.filter((x) => path !== OWN + x.id)
          if (path.startsWith(SPEC)) delete c.changed[path.slice(SPEC.length)]
        }),
      settings: async () => {
        const c = await get()
        const { imported } = await this.spec(project, c.source)
        const { name, source, headers, auth, authFields } = c
        const known = imported?.known ?? []
        return { name, source, headers, auth, authFields, otherAuth: '', known, hash: settingsHash(c) }
      },
      saveSettings: (next) =>
        change((c) => {
          if (settingsHash(c) !== next.hash) throw new UserError('error.changed')
          c.name = next.name.trim() || c.name
          c.headers = next.headers.filter((p) => p.name)
          c.auth = next.auth
          c.authFields = next.authFields
        }),
      defaults: async () => {
        const { headers, auth, authFields } = await get()
        return { headers, auth, authFields, otherAuth: '', vars: [] }
      },
      env: async (name) => {
        const e = (await get()).envs.find((x) => x.name === name)
        if (!e) throw new UserError('error.gone')
        return { ...e, hash: envHash(e) }
      },
      envChain: async (name) => (await get()).envs.filter((x) => x.name === name),
      saveEnv: (env) =>
        change((c) => {
          const name = env.name.trim()
          const old = c.envs.find((x) => x.name === name)
          if (env.hash === null && old) throw new UserError('error.exists', { name })
          if (env.hash !== null && (!old || envHash(old) !== env.hash)) throw new UserError('error.changed')
          const next: StoredEnv = {
            name,
            vars: env.vars.filter((v) => v.name),
            secrets: env.secrets.map((s) => s.name).filter(isSecretName),
          }
          if (old) Object.assign(old, next)
          else c.envs.push(next)
          return name
        }),
    }
  }
}
