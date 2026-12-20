import type { AuthChoice } from './protocol'
import { emptyRequest, METHODS, urlWithParams, type RestRequest } from './request'

// OpenAPI 3 und Swagger 2 → Anfragen: je Operation eine, je Tag ein Ordner, Beispielwerte aus den Schemata.

export interface Imported {
  title: string
  /** Adresse des ersten Servers, ohne Schrägstrich am Ende; '' = keine angegeben. */
  baseUrl: string
  /** Anmeldung für alle; Anfragen, für die sie gilt, erben sie. */
  auth: AuthChoice
  /** Alle Anmeldungen der Beschreibung, die stellwerk senden kann. */
  known: AuthChoice[]
  /** `key`: Methode und Pfad, bleibt über Änderungen der Beschreibung hinweg gleich. */
  requests: { key: string; folder: string; request: RestRequest }[]
}

type Obj = Record<string, unknown>
const obj = (v: unknown): Obj => (typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Obj) : {})
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : [])
const str = (v: unknown): string => (typeof v === 'string' ? v : '')

export const isOpenApi = (doc: unknown): boolean =>
  (/^3\./.test(str(obj(doc).openapi)) || String(obj(doc).swagger ?? '').startsWith('2')) &&
  Object.keys(obj(obj(doc).paths)).length > 0

export function importOpenApi(root: unknown, source = ''): Imported {
  const doc = obj(root)
  const deref = (v: unknown, depth = 0): Obj => {
    const o = obj(v)
    const ref = str(o.$ref)
    if (!ref.startsWith('#/') || depth > 10) return o
    let cur: unknown = doc
    for (const part of ref.slice(2).split('/')) {
      const key = decodeURIComponent(part).replace(/~1/g, '/').replace(/~0/g, '~')
      cur = Object.hasOwn(obj(cur), key) ? obj(cur)[key] : undefined
    }
    return deref(cur, depth + 1)
  }

  /** Beispielwert zu einem Schema; Kreise enden bei der Tiefe. */
  const sample = (schema: unknown, depth = 0): unknown => {
    const s = deref(schema)
    if (s.example !== undefined) return s.example
    if (arr(s.examples).length) return arr(s.examples)[0]
    if (s.default !== undefined) return s.default
    if (arr(s.enum).length) return arr(s.enum)[0]
    if (depth > 5) return null
    if (arr(s.allOf).length) {
      const parts = [...arr(s.allOf), { ...s, allOf: undefined }].map((x) => sample(x, depth + 1))
      return Object.assign({}, ...parts.map(obj))
    }
    const one = arr(s.oneOf)[0] ?? arr(s.anyOf)[0]
    if (one) return sample(one, depth + 1)
    const type = Array.isArray(s.type) ? s.type.find((t) => t !== 'null') : s.type
    if (type === 'object' || s.properties) {
      const out: Obj = {}
      for (const [k, v] of Object.entries(obj(s.properties)))
        if (deref(v).readOnly !== true && k !== '__proto__') out[k] = sample(v, depth + 1)
      return out
    }
    if (type === 'array') return [sample(s.items, depth + 1)]
    if (type === 'integer' || type === 'number') return 0
    if (type === 'boolean') return false
    const format = str(s.format)
    if (format === 'date-time') return '2026-01-01T00:00:00Z'
    if (format === 'date') return '2026-01-01'
    if (format === 'uuid') return '00000000-0000-0000-0000-000000000000'
    if (format === 'email') return 'user@example.com'
    return type === 'string' ? 'string' : null
  }
  const asText = (v: unknown): string =>
    v === null || v === undefined ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v)

  const schemes = obj(obj(doc.components).securitySchemes ?? doc.securityDefinitions)
  const none: AuthChoice = { auth: 'none', authFields: {} }
  const choice = (name: string | undefined): AuthChoice => {
    const s = name ? deref(schemes[name]) : {}
    if (s.type === 'apiKey' && s.in !== 'cookie') {
      const placement = s.in === 'query' ? 'queryparams' : 'header'
      return { auth: 'apikey', authFields: { key: str(s.name), value: '{{apiKey}}', placement } }
    }
    if (s.type === 'basic' || (s.type === 'http' && str(s.scheme).toLowerCase() === 'basic'))
      return { auth: 'basic', authFields: { username: '{{username}}', password: '{{password}}' } }
    if (['http', 'oauth2', 'openIdConnect'].includes(str(s.type)))
      return { auth: 'bearer', authFields: { token: '{{token}}' } }
    return none
  }
  const authOf = (security: unknown): AuthChoice =>
    choice(arr(security).flatMap((x) => Object.keys(obj(x)))[0])
  const operations = Object.values(obj(doc.paths)).flatMap((raw) => {
    const item = deref(raw)
    return METHODS.filter((m) => item[m]).map((m) => deref(item[m]))
  })
  // Steht die Anmeldung nur an den einzelnen Operationen, gilt die erste davon für alle, die sie nennen.
  const shared = doc.security
    ? authOf(doc.security)
    : (operations.map((op) => authOf(op.security)).find((c) => c.auth !== 'none') ?? none)
  const applyAuth = (r: RestRequest, op: Obj): void => {
    const own = authOf(op.security ?? doc.security)
    const same = JSON.stringify(own) === JSON.stringify(shared)
    Object.assign(r, same ? { auth: 'inherit', authFields: {} } : own)
  }

  const requests: Imported['requests'] = []
  for (const [path, raw] of Object.entries(obj(doc.paths))) {
    const item = deref(raw)
    for (const method of METHODS) {
      if (!item[method]) continue
      const op = deref(item[method])
      const r = emptyRequest(str(op.summary) || str(op.operationId) || `${method.toUpperCase()} ${path}`)
      r.method = method
      r.docs = str(op.description)
      // Angaben der Operation gehen denen des Pfads vor.
      const params = new Map<string, Obj>()
      for (const p of [...arr(item.parameters), ...arr(op.parameters)].map((x) => deref(x)))
        params.set(`${str(p.in)}:${str(p.name)}`, p)
      for (const p of params.values()) {
        const value = p.example ?? sample(p.schema ?? p)
        const pair = { name: str(p.name), value: asText(value), enabled: p.required === true }
        if (p.in === 'query') r.query.push(pair)
        else if (p.in === 'header') r.headers.push(pair)
        else if (p.in === 'path')
          r.path.push({ ...pair, name: pair.name.replace(/[^\w-]/g, '_'), enabled: true })
        else if (p.in === 'formData') {
          const multi = arr(op.consumes ?? doc.consumes).includes('multipart/form-data')
          r.body = multi ? 'multipartForm' : 'formUrlEncoded'
          ;(multi ? r.multipart : r.form).push(pair)
        } else if (p.in === 'body') {
          r.body = 'json'
          r.texts.json = JSON.stringify(sample(p.schema), null, 2)
        }
      }
      const content = obj(deref(op.requestBody).content)
      const type = Object.keys(content).find((k) => /json/.test(k)) ?? Object.keys(content)[0]
      if (type) {
        const media = obj(content[type])
        const example = deref(Object.values(obj(media.examples))[0]).value
        const value = media.example ?? example ?? sample(media.schema)
        const fields = Object.entries(obj(value)).map(([name, v]) => ({
          name,
          value: asText(v),
          enabled: true,
        }))
        if (/json/.test(type)) {
          r.body = 'json'
          r.texts.json = JSON.stringify(value, null, 2)
        } else if (type === 'application/x-www-form-urlencoded') {
          r.body = 'formUrlEncoded'
          r.form = fields
        } else if (type.startsWith('multipart/')) {
          r.body = 'multipartForm'
          r.multipart = fields
        } else {
          r.body = /xml/.test(type) ? 'xml' : 'text'
          r.texts[r.body as 'xml' | 'text'] = typeof value === 'string' ? value : ''
        }
      }
      const target = `{{baseUrl}}${path.replace(/\{([^}]+)\}/g, (_, n: string) => `:${n.replace(/[^\w-]/g, '_')}`)}`
      r.url = urlWithParams(target, r.query)
      applyAuth(r, op)
      const ok = Object.keys(obj(op.responses)).find((c) => /^2\d\d$/.test(c))
      if (ok) r.asserts.push({ name: 'res.status', value: `eq ${ok}`, enabled: true })
      const folder = folderOf(str(arr(op.tags)[0]))
      r.seq = requests.filter((x) => x.folder === folder).length + 1
      requests.push({ key: `${method} ${path}`, folder, request: r })
    }
  }
  const known = Object.keys(schemes)
    .map(choice)
    .filter((c) => c.auth !== 'none')
  return {
    title: str(obj(doc.info).title) || 'API',
    baseUrl: serverOf(doc, source),
    auth: shared,
    known,
    requests,
  }
}

/** Tag als Ordner; `a/b` wird zu zwei Ebenen. */
const folderOf = (tag: string): string =>
  tag
    .split('/')
    .map((x) => x.trim())
    .filter(Boolean)
    .join('/')

function serverOf(doc: Obj, source: string): string {
  const s = obj(arr(doc.servers)[0])
  let url = str(s.url).replace(/\{([^}]+)\}/g, (_, n: string) =>
    String(obj(obj(s.variables)[n]).default ?? ''),
  )
  if (doc.swagger) {
    const scheme = arr(doc.schemes).includes('http') && !arr(doc.schemes).includes('https') ? 'http' : 'https'
    url = doc.host ? `${scheme}://${str(doc.host)}${str(doc.basePath)}` : str(doc.basePath)
  }
  try {
    // Relative Angaben gelten ab der Adresse, von der die Beschreibung kam.
    return new URL(url || '/', /^https?:/.test(source) ? source : undefined).href.replace(/\/+$/, '')
  } catch {
    return ''
  }
}
