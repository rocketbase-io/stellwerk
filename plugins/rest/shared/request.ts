import { pairsOf, textOf, valueOf, withBlock, type Block, type Pair } from './bru'

// Eine Anfrage in der Form, in der die Oberfläche sie bearbeitet, und ihr Weg aus und nach `.bru`.

export const METHODS = ['get', 'post', 'put', 'patch', 'delete', 'head', 'options'] as const
export type Method = (typeof METHODS)[number]
export const BODY_MODES = [
  'none',
  'json',
  'text',
  'xml',
  'graphql',
  'formUrlEncoded',
  'multipartForm',
] as const
export type BodyMode = (typeof BODY_MODES)[number]
export const AUTH_MODES = ['inherit', 'none', 'bearer', 'basic', 'apikey'] as const
export type AuthMode = (typeof AUTH_MODES)[number]

export interface RestRequest {
  name: string
  seq: number
  method: Method
  url: string
  query: Pair[]
  path: Pair[]
  headers: Pair[]
  body: BodyMode
  /** Text je Art, damit ein Wechsel nichts verliert. */
  texts: Partial<Record<'json' | 'text' | 'xml' | 'graphql' | 'graphqlVars', string>>
  form: Pair[]
  multipart: Pair[]
  auth: AuthMode
  authFields: Record<string, string>
  /** Art von Anmeldung bzw. Body, die stellwerk nicht kennt (`oauth2`, `file`); '' = keine. */
  otherAuth: string
  otherBody: string
  varsBefore: Pair[]
  varsAfter: Pair[]
  asserts: Pair[]
  docs: string
  /** Blöcke, die stellwerk nicht ausführt oder nicht kennt (nur Namen, für den Hinweis). */
  scripts: string[]
}

const BODY_BLOCK = { json: 'body:json', text: 'body:text', xml: 'body:xml', graphql: 'body:graphql' } as const
const FORM = 'body:form-urlencoded'
const MULTIPART = 'body:multipart-form'
const AUTH_FIELDS: Record<string, string[]> = {
  bearer: ['token'],
  basic: ['username', 'password'],
  apikey: ['key', 'value', 'placement'],
}
export const authFieldsOf = (mode: AuthMode): string[] => AUTH_FIELDS[mode] ?? []

export const emptyRequest = (name: string, seq = 1): RestRequest => ({
  name,
  seq,
  method: 'get',
  url: '',
  query: [],
  path: [],
  headers: [],
  body: 'none',
  texts: {},
  form: [],
  multipart: [],
  auth: 'inherit',
  authFields: {},
  otherAuth: '',
  otherBody: '',
  varsBefore: [],
  varsAfter: [],
  asserts: [],
  docs: '',
  scripts: [],
})

const oneOf = <T extends string>(list: readonly T[], v: string, fallback: T): T =>
  (list as readonly string[]).includes(v) ? (v as T) : fallback

export const unknownMode = (value: string, known: readonly string[]): string =>
  value && !known.includes(value) ? value : ''

/** Block mit Adresse und Methode: `get { … }` oder neuer `http { method: GET … }`. */
const httpOf = (blocks: readonly Block[]): (Block & { kind: 'pairs' }) | null => {
  const b = blocks.find((x) => x.name === 'http' || (METHODS as readonly string[]).includes(x.name))
  return b?.kind === 'pairs' ? b : null
}
/** null = keine HTTP-Anfrage oder eine Methode, die stellwerk nicht anbietet. */
export function methodOf(blocks: readonly Block[]): Method | null {
  const b = httpOf(blocks)
  const m = b?.name === 'http' ? valueOf(b.pairs, 'method').toLowerCase() : b?.name
  return METHODS.find((x) => x === m) ?? null
}

/** null = keine HTTP-Anfrage (WebSocket, gRPC, Ordner). */
export function toRequest(blocks: readonly Block[]): RestRequest | null {
  const http = httpOf(blocks)
  const method = methodOf(blocks)
  if (!http || !method) return null
  const meta = pairsOf(blocks, 'meta')
  const auth = oneOf(AUTH_MODES, valueOf(http.pairs, 'auth'), 'none')
  const body = valueOf(http.pairs, 'body')
  return {
    name: valueOf(meta, 'name'),
    seq: Number(valueOf(meta, 'seq')) || 1,
    method,
    url: valueOf(http.pairs, 'url'),
    // `query` hieß der Block in alten Fassungen.
    query: pairsOf(blocks, 'params:query').length
      ? pairsOf(blocks, 'params:query')
      : pairsOf(blocks, 'query'),
    path: pairsOf(blocks, 'params:path'),
    headers: pairsOf(blocks, 'headers'),
    body: oneOf(BODY_MODES, body, 'none'),
    texts: {
      json: textOf(blocks, 'body:json') || textOf(blocks, 'body'),
      text: textOf(blocks, 'body:text'),
      xml: textOf(blocks, 'body:xml'),
      graphql: textOf(blocks, 'body:graphql'),
      graphqlVars: textOf(blocks, 'body:graphql:vars'),
    },
    form: pairsOf(blocks, FORM),
    multipart: pairsOf(blocks, MULTIPART),
    auth,
    authFields: Object.fromEntries(
      authFieldsOf(auth).map((f) => [f, valueOf(pairsOf(blocks, `auth:${auth}`), f)]),
    ),
    otherAuth: unknownMode(valueOf(http.pairs, 'auth'), AUTH_MODES),
    otherBody: unknownMode(body, BODY_MODES),
    varsBefore: pairsOf(blocks, 'vars:pre-request'),
    varsAfter: pairsOf(blocks, 'vars:post-response'),
    asserts: pairsOf(blocks, 'assert'),
    docs: textOf(blocks, 'docs'),
    scripts: blocks.filter((b) => b.name.startsWith('script:') || b.name === 'tests').map((b) => b.name),
  }
}

/** Arbeitet die Anfrage in die vorhandenen Blöcke ein; was die Oberfläche nicht zeigt, bleibt stehen. */
export function fromRequest(r: RestRequest, blocks: readonly Block[] = []): Block[] {
  const on = (name: string, value: string): Pair => ({ name, value, enabled: true })
  const keep = (from: readonly Pair[], own: string[]): Pair[] => from.filter((p) => !own.includes(p.name))
  const old = httpOf(blocks)
  const named = old?.name === 'http'
  /** Angaben, die fehlen dürfen, nur schreiben, wenn sie dastanden oder etwas sagen. */
  const mode = (key: string, value: string): Pair[] =>
    !old || value !== 'none' || old.pairs.some((p) => p.name === key) ? [on(key, value)] : []
  const http: Block = {
    name: named ? 'http' : r.method,
    kind: 'pairs',
    pairs: [
      ...(named ? [on('method', r.method.toUpperCase())] : []),
      on('url', r.url),
      // Arten, die stellwerk nicht kennt (z. B. `sparql`), nicht auf `none` setzen.
      ...mode('body', r.body === 'none' && r.otherBody ? r.otherBody : r.body),
      ...mode('auth', r.auth === 'none' && r.otherAuth ? r.otherAuth : r.auth),
      ...(old ? keep(old.pairs, ['method', 'url', 'body', 'auth']) : []),
    ],
  }
  let out: Block[] = [...blocks]
  const meta0 = pairsOf(blocks, 'meta')
  const meta: Block = {
    name: 'meta',
    kind: 'pairs',
    pairs: [
      on('name', r.name),
      on('type', valueOf(meta0, 'type') || (r.body === 'graphql' ? 'graphql' : 'http')),
      ...(blocks.length && !valueOf(meta0, 'seq') ? [] : [on('seq', String(r.seq))]),
      ...keep(meta0, ['name', 'type', 'seq']),
    ],
  }
  out = withBlock(out, meta)
  out = old ? out.map((b) => (b === old ? http : b)) : [...out, http]
  const pairs = (name: string, list: Pair[]): void => {
    out = withBlock(out, { name, kind: 'pairs', pairs: list.filter((p) => p.name || p.value) })
  }
  const text = (name: string, value: string | undefined): void => {
    out = withBlock(out, { name, kind: 'text', text: value ?? '' })
  }
  // `query` hieß der Block in alten Fassungen; er behält seinen Namen.
  pairs(blocks.some((b) => b.name === 'query') ? 'query' : 'params:query', r.query)
  pairs('params:path', r.path)
  pairs('headers', r.headers)
  const fields = authFieldsOf(r.auth)
  const authBlock = `auth:${r.auth}`
  // Ein fehlender Block bleibt weg, solange nichts darin stünde.
  if (fields.length && (blocks.some((b) => b.name === authBlock) || fields.some((f) => r.authFields[f]))) {
    const before = pairsOf(blocks, authBlock)
    pairs(authBlock, [
      ...fields.map((f) => ({ ...before.find((p) => p.name === f), ...on(f, r.authFields[f] ?? '') })),
      ...keep(before, fields),
    ])
  }
  if (out.some((b) => b.name === 'body') && r.texts.json) out = out.filter((b) => b.name !== 'body')
  for (const [k, name] of Object.entries(BODY_BLOCK)) text(name, r.texts[k as keyof typeof BODY_BLOCK])
  text('body:graphql:vars', r.texts.graphqlVars)
  pairs(FORM, r.form)
  pairs(MULTIPART, r.multipart)
  pairs('vars:pre-request', r.varsBefore)
  pairs('vars:post-response', r.varsAfter)
  pairs('assert', r.asserts)
  text('docs', r.docs)
  return out
}

// ---------- Adresse und Parameter ----------

const decode = (s: string): string => {
  try {
    return decodeURIComponent(s.replace(/\+/g, ' '))
  } catch {
    return s
  }
}
/** Kodiert, lässt aber `{{variablen}}` lesbar. */
const encode = (s: string): string =>
  s
    .split(/(\{\{[^}]*\}\})/)
    .map((x) => (x.startsWith('{{') ? x : encodeURIComponent(x)))
    .join('')

/** Nach einer Änderung an der Adresse: eingeschaltete Parameter daraus, ausgeschaltete bleiben. */
export function paramsFromUrl(
  url: string,
  query: readonly Pair[],
  path: readonly Pair[],
): { query: Pair[]; path: Pair[] } {
  const [base, search] = splitUrl(url)
  const fromUrl = search
    ? search.split('&').flatMap((p): Pair[] => {
        if (!p) return []
        const at = p.indexOf('=')
        return [
          {
            name: decode(at < 0 ? p : p.slice(0, at)),
            value: at < 0 ? '' : decode(p.slice(at + 1)),
            enabled: true,
          },
        ]
      })
    : []
  const names = pathNames(base)
  return {
    // Anmerkungen hängen am Namen, die Adresse kennt sie nicht.
    query: [
      ...fromUrl.map((p) => {
        const notes = query.find((q) => q.name === p.name && q.notes)?.notes
        return notes ? { ...p, notes } : p
      }),
      ...query.filter((p) => !p.enabled),
    ],
    path: names.map((n) => path.find((p) => p.name === n) ?? { name: n, value: '', enabled: true }),
  }
}

/** Nach einer Änderung an den Parametern: Adresse mit den eingeschalteten. */
export function urlWithParams(url: string, query: readonly Pair[]): string {
  const [base, , hash] = splitUrl(url)
  const search = query
    .filter((p) => p.enabled && p.name)
    .map((p) => `${encode(p.name)}=${encode(p.value)}`)
    .join('&')
  return base + (search ? `?${search}` : '') + hash
}

function splitUrl(url: string): [string, string, string] {
  const h = url.indexOf('#')
  const hash = h < 0 ? '' : url.slice(h)
  const rest = h < 0 ? url : url.slice(0, h)
  const q = rest.indexOf('?')
  return q < 0 ? [rest, '', hash] : [rest.slice(0, q), rest.slice(q + 1), hash]
}

/** `:id`-Platzhalter im Pfad (nicht der Port). */
const pathNames = (base: string): string[] => [
  ...new Set([...base.replace(/^\w+:\/\//, '').matchAll(/\/:([A-Za-z_][\w-]*)/g)].map((m) => m[1])),
]

// ---------- Variablen ----------

export type Vars = Record<string, string>

const dynamic: Record<string, () => string> = {
  $guid: () => crypto.randomUUID(),
  $randomUUID: () => crypto.randomUUID(),
  $timestamp: () => String(Math.floor(Date.now() / 1000)),
  $isoTimestamp: () => new Date().toISOString(),
  $randomInt: () => String(Math.floor(Math.random() * 1000)),
}

/** Setzt `{{name}}` ein; Fehlendes landet in `missing`. Werte dürfen selbst Variablen enthalten. */
export function fill(text: string, vars: Vars, missing: Set<string>, depth = 0): string {
  return text.replace(/\{\{\s*([^{}]+?)\s*\}\}/g, (all, name: string) => {
    if (name in dynamic) return dynamic[name]()
    if (!Object.hasOwn(vars, name)) {
      missing.add(name)
      return all
    }
    return depth < 5 ? fill(vars[name], vars, missing, depth + 1) : vars[name]
  })
}

// ---------- Senden ----------

/** Formularfeld; bei `file` ist `value` der Pfad in der Sammlung. */
export interface Field {
  name: string
  value: string
  file: boolean
  type: string | null
}

export interface Prepared {
  method: string
  url: string
  headers: [string, string][]
  body: string | Field[] | null
  /** `multipart`: `body` sind Felder eines Formulars. */
  multipart: boolean
  /** Variablen ohne Wert, deretwegen Anmeldung oder gemeinsame Header fehlen. */
  skipped: string[]
}

export interface Defaults {
  headers: Pair[]
  auth: AuthMode
  authFields: Record<string, string>
  otherAuth: string
}

const isJson = (text: string): boolean => {
  try {
    JSON.parse(text)
    return true
  } catch {
    return false
  }
}

export class PrepareError extends Error {
  constructor(
    readonly code: 'missing' | 'url' | 'file' | 'fileSize' | 'unsupported',
    readonly detail: string,
  ) {
    super(code)
  }
}

/** Baut die fertige Anfrage; `defaults` kommen aus `collection.bru` und `folder.bru`. Wirft `PrepareError`. */
export function prepare(r: RestRequest, vars: Vars, defaults: Defaults): Prepared {
  const missing = new Set<string>()
  const f = (s: string): string => fill(s, vars, missing)
  const active = (list: readonly Pair[]): [string, string][] =>
    list.filter((p) => p.enabled && p.name).map((p) => [f(p.name), f(p.value)])

  const [base, search, hash] = splitUrl(r.url.trim())
  const path = base.replace(/\/:([A-Za-z_][\w-]*)/g, (all, name: string) => {
    const p = r.path.find((x) => x.name === name)
    return p ? `/${encodeURIComponent(f(p.value))}` : all
  })
  let url = f(path + (search ? `?${search}` : '') + hash)
  const headers = new Map<string, [string, string]>()
  const set = (k: string, v: string): void => void headers.set(k.toLowerCase(), [k, v])
  // Fehlt ein Wert für Anmeldung oder gemeinsame Header, geht die Anfrage ohne sie raus und die Antwort sagt es dazu.
  const skipped = new Set<string>()
  const optional = (texts: string[], use: (values: string[]) => void): void => {
    const gaps = new Set<string>()
    const values = texts.map((s) => fill(s, vars, gaps))
    if (gaps.size) for (const n of gaps) skipped.add(n)
    else use(values)
  }
  for (const p of defaults.headers)
    if (p.enabled && p.name) optional([p.name, p.value], ([k, v]) => set(k, v))
  // Eigene überschreiben geerbte; derselbe Name mehrmals wird wie in HTTP üblich zusammengefasst.
  const own = new Set<string>()
  for (const [k, v] of active(r.headers)) {
    const key = k.toLowerCase()
    set(k, own.has(key) ? `${headers.get(key)![1]}${key === 'cookie' ? '; ' : ', '}${v}` : v)
    own.add(key)
  }

  const inherits = r.auth === 'inherit'
  const auth = inherits ? defaults.auth : r.auth
  const fields = inherits ? defaults.authFields : r.authFields
  // Nie still ohne Anmeldung oder Body senden, wenn in der Datei etwas anderes steht.
  const other = inherits ? defaults.otherAuth : r.otherAuth
  if (auth === 'none' && other) throw new PrepareError('unsupported', other)
  if (r.body === 'none' && r.otherBody) throw new PrepareError('unsupported', r.otherBody)
  const login = (names: string[], use: (values: string[]) => void): void =>
    optional(
      names.map((n) => fields[n] ?? ''),
      use,
    )
  if (auth === 'bearer') login(['token'], ([token]) => set('Authorization', `Bearer ${token}`))
  if (auth === 'basic')
    login(['username', 'password'], ([user, password]) => {
      const bytes = new TextEncoder().encode(`${user}:${password}`)
      set('Authorization', `Basic ${btoa(String.fromCharCode(...bytes))}`)
    })
  if (auth === 'apikey' && fields.key)
    login(['key', 'value'], ([key, value]) => {
      if (fields.placement === 'queryparams')
        url += `${url.includes('?') ? '&' : '?'}${encodeURIComponent(key)}=${encodeURIComponent(value)}`
      else set(key, value)
    })

  let body: Prepared['body'] = null
  const type = (v: string): void => {
    if (!headers.has('content-type')) set('Content-Type', v)
  }
  if (r.method !== 'get' && r.method !== 'head') {
    if (r.body === 'json' || r.body === 'text' || r.body === 'xml') {
      body = f(r.texts[r.body] ?? '')
      type({ json: 'application/json', text: 'text/plain', xml: 'application/xml' }[r.body])
    } else if (r.body === 'graphql') {
      // Als Text einsetzen: Zerlegen und neu Schreiben veränderte große Zahlen.
      const variables = f(r.texts.graphqlVars?.trim() || '{}')
      body = `{"query":${JSON.stringify(f(r.texts.graphql ?? ''))},"variables":${isJson(variables) ? variables : '{}'}}`
      type('application/json')
    } else if (r.body === 'formUrlEncoded') {
      body = new URLSearchParams(active(r.form)).toString()
      type('application/x-www-form-urlencoded')
    } else if (r.body === 'multipartForm') {
      body = active(r.multipart).flatMap(([name, text]): Field[] => {
        // Bruno hängt die Art des Inhalts an: `@file(bild.png) @contentType(image/png)`; mehrere Dateien trennt `|`.
        const m = /^(.*?)(?:\s*@contentType\(([^)]*)\))?$/s.exec(text)!
        const type = m[2]?.trim() || null
        const files = /^@file\((.*)\)$/s.exec(m[1].trim())?.[1]
        if (files === undefined) return [{ name, value: m[1], file: false, type }]
        return files
          .split('|')
          .filter((x) => x.trim())
          .map((x) => ({ name, value: x.trim(), file: true, type }))
      })
      // Die Grenze zwischen den Teilen setzt erst `fetch`.
      headers.delete('content-type')
    }
  }
  if (missing.size) throw new PrepareError('missing', [...missing].join(', '))
  if (!/^https?:\/\//i.test(url)) url = `http://${url}`
  try {
    url = new URL(url).href
  } catch {
    throw new PrepareError('url', url)
  }
  return {
    method: r.method.toUpperCase(),
    url,
    headers: [...headers.values()],
    body,
    multipart: r.body === 'multipartForm' && body !== null,
    skipped: [...skipped],
  }
}
