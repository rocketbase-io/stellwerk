import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type {
  CollectionInfo,
  Env,
  InitResponse,
  Opened,
  Outcome,
  Outgoing,
  Request,
  Settings,
  TreeItem,
} from '../plugins/rest/shared/protocol'
import { isBroad } from '../plugins/rest/src/files'
import { activate } from '../plugins/rest/src/main'
import type { PluginContext } from '../src/shared/plugin-api'
import { parse } from 'yaml'
import { read, readVars, runAsserts, type ResponseData } from '../plugins/rest/shared/assert'
import { BruError, parseBru, printBru, type Pair } from '../plugins/rest/shared/bru'
import { formatJson, parseJson } from '../plugins/rest/shared/json'
import { parseCurl, toCurl, words } from '../plugins/rest/shared/curl'
import { importOpenApi, isOpenApi } from '../plugins/rest/shared/openapi'
import {
  emptyRequest,
  fromRequest,
  paramsFromUrl,
  prepare,
  PrepareError,
  toRequest,
  urlWithParams,
  type Defaults,
  type RestRequest,
} from '../plugins/rest/shared/request'

const on = (name: string, value: string, enabled = true) => ({ name, value, enabled })
const none: Defaults = { headers: [], auth: 'none', authFields: {}, otherAuth: '' }

const BRU = `meta {
  name: Nutzer anlegen
  type: http
  seq: 3
}

post {
  url: {{host}}/users/:id?x=1
  body: json
  auth: bearer
}

params:query {
  x: 1
  ~seite: 2
}

params:path {
  id: 7
}

headers {
  X-Zeit: 10:30
  "a b": c
}

auth:bearer {
  token: {{token}}
}

body:json {
  {
    "name": "Ada",

    "tags": ["a"]
  }
}

vars:post-response {
  userId: res.body.id
}

assert {
  res.status: eq 201
}

script:pre-request {
  const x = { a: 1 };
  if (x) {
    bru.setVar("a", 1);
  }
}

settings {
  encodeUrl: true
}
`

describe('.bru', () => {
  it('liest und schreibt unverändert zurück, auch Skripte und Unbekanntes', () => {
    const blocks = parseBru(BRU)
    expect(printBru(blocks)).toBe(BRU)
    const r = toRequest(blocks)!
    expect(r).toMatchObject({ method: 'post', body: 'json', auth: 'bearer', scripts: ['script:pre-request'] })
    expect(r.query).toEqual([on('x', '1'), on('seite', '2', false)])
    expect(r.headers).toEqual([on('X-Zeit', '10:30'), on('a b', 'c')])
    expect(printBru(fromRequest(r, blocks))).toBe(BRU)
  })
  it('ändert nur, was geändert wurde', () => {
    const blocks = parseBru(BRU)
    const r = { ...toRequest(blocks)!, method: 'put' as const, headers: [] }
    const text = printBru(fromRequest(r, blocks))
    expect(text).toBe(BRU.replace('post {', 'put {').replace(/headers \{[^}]*\}\n\n/, ''))
  })
  it('mehrzeilige Werte, leere Blöcke, Listen, Fehler mit Zeile', () => {
    const src = `vars {\n  host: http://x\n  pem: '''\n    a\n    b\n  '''\n}\n\nvars:secret [\n  token,\n  ~alt\n]\n`
    const blocks = parseBru(src)
    expect(blocks[0]).toMatchObject({ pairs: [on('host', 'http://x'), on('pem', 'a\nb')] })
    expect(blocks[1]).toMatchObject({ items: ['token', '~alt'] })
    expect(printBru(blocks)).toBe(src)
    expect(parseBru('headers {}\n')).toEqual([{ name: 'headers', kind: 'pairs', pairs: [] }])
    expect(() => parseBru('meta {\n  name: x\n')).toThrow(BruError)
    expect(() => parseBru('quatsch')).toThrow('line 1')
  })
})

describe('.bru aus der Praxis', () => {
  const same = (src: string): void => {
    expect(printBru(parseBru(src))).toBe(src)
    const r = toRequest(parseBru(src))
    if (r) expect(printBru(fromRequest(r, parseBru(src)))).toBe(src)
  }
  it('Anmerkungen, Listen, Beispiele, http-Block und fehlende Angaben bleiben, wie sie sind', () => {
    same(`meta {
  name: x
  type: http
  tags: [
    smoke
    api
  ]
}

http {
  method: POST
  url: {{host}}
}

headers {
  @description('''
    Zeile eins
    Zeile zwei
  ''')
  ~a: 1
  @description("hat ''' im Text")
  @number
  b: 2
}

body:multipart-form {
  text: '''
    eins
    zwei
  ''' @contentType(text/plain)
}

example {
  name: Beispiel

  response: {
    body: {
      {"a": 1}
    }
  }
}
`)
    same(`extends: Basis

vars {
  @number
  port: 1
}

vars:secret [
  @description('''
    Geheim
  ''')
  token,
  ~alt
]
`)
    expect(toRequest(parseBru('http {\n  method: POST\n  url: x\n}\n'))?.method).toBe('post')
    expect(toRequest(parseBru('http {\n  method: FOO\n  url: x\n}\n'))).toBeNull()
  })
})

describe('Anfrage', () => {
  it('Adresse und Parameter bleiben gleich', () => {
    expect(
      paramsFromUrl('{{host}}:8080/a/:id/b?q=a%20b&leer', [on('aus', '1', false)], [on('id', '5')]),
    ).toEqual({
      query: [on('q', 'a b'), on('leer', ''), on('aus', '1', false)],
      path: [on('id', '5')],
    })
    expect(urlWithParams('/a?alt=1#x', [on('q', 'a b&{{v}}'), on('aus', '1', false)])).toBe(
      '/a?q=a%20b%26{{v}}#x',
    )
  })
  it('setzt Variablen ein, erbt Anmeldung und Header, meldet Fehlendes', () => {
    const r = {
      ...toRequest(parseBru(BRU))!,
      path: [on('id', 'a/b')],
      headers: [on('accept', 'x')],
      auth: 'inherit' as const,
    }
    const defaults: Defaults = {
      headers: [on('Accept', 'json'), on('X-A', '{{a}}')],
      auth: 'basic',
      authFields: { username: 'ä', password: 'p' },
      otherAuth: '',
    }
    const p = prepare(r, { host: 'localhost:8080', a: '{{b}}', b: 'tief' }, defaults)
    expect(p.url).toBe('http://localhost:8080/users/a%2Fb?x=1')
    expect(Object.fromEntries(p.headers)).toEqual({
      accept: 'x',
      'X-A': 'tief',
      Authorization: `Basic ${Buffer.from('ä:p').toString('base64')}`,
      'Content-Type': 'application/json',
    })
    expect(() => prepare(r, {}, defaults)).toThrow(PrepareError)
    expect(() => prepare({ ...emptyRequest('x'), url: 'http://' }, {}, none)).toThrow('url')
  })
  it('Formulare, GraphQL und API-Schlüssel in der Adresse', () => {
    const base = { ...emptyRequest('x'), method: 'post' as const, url: 'https://x.de', auth: 'none' as const }
    const form = prepare(
      { ...base, body: 'formUrlEncoded', form: [on('a', 'b c'), on('n', '1', false)] },
      {},
      none,
    )
    expect(form.body).toBe('a=b+c')
    const gql = prepare(
      { ...base, body: 'graphql', texts: { graphql: '{a}', graphqlVars: '{"x":1}' } },
      {},
      none,
    )
    expect(JSON.parse(gql.body as string)).toEqual({ query: '{a}', variables: { x: 1 } })
    const twice = { ...base, headers: [on('X-A', '1'), on('x-a', '2'), on('Accept', 'a')] }
    const inherited = prepare(twice, {}, { ...none, headers: [on('accept', 'geerbt')] })
    expect(inherited.headers).toEqual([
      ['Accept', 'a'],
      ['x-a', '1, 2'],
    ])
    expect(() => prepare({ ...base, otherAuth: 'oauth2' }, {}, none)).toThrow('unsupported')
    expect(() => prepare({ ...base, otherBody: 'file' }, {}, none)).toThrow('unsupported')
    expect(() => prepare({ ...base, auth: 'inherit' }, {}, { ...none, otherAuth: 'digest' })).toThrow(
      'unsupported',
    )
    const key = { key: 'k', value: 'ü', placement: 'queryparams' }
    expect(prepare({ ...base, auth: 'apikey', authFields: key }, {}, none).url).toBe('https://x.de/?k=%C3%BC')
    const multipart = [on('f', '@file(a.png|b/c.png) @contentType(image/png)'), on('t', 'x')]
    const file = prepare({ ...base, body: 'multipartForm', multipart }, {}, none)
    expect(file.body).toEqual([
      { name: 'f', value: 'a.png', file: true, type: 'image/png' },
      { name: 'f', value: 'b/c.png', file: true, type: 'image/png' },
      { name: 't', value: 'x', file: false, type: null },
    ])
    expect(toCurl(file)).toContain("-F 'f=@a.png;type=image/png'")
  })
})

describe('Prüfungen', () => {
  const res: ResponseData = {
    status: 200,
    headers: { 'content-type': 'application/json' },
    body: { id: 'a1', items: [{ n: 1 }, { n: 2 }], leer: null, text: 'hallo welt' },
    responseTime: 12,
  }
  it('liest Pfade, nie Code', () => {
    expect(read(res, 'res.body.items[1].n')).toBe(2)
    expect(read(res, 'res.body.items.length')).toBe(2)
    expect(read(res, "res.headers['Content-Type']")).toBe('application/json')
    for (const bad of ['res.body.constructor', 'process.exit()', 'res.body.items.map(x=>x)', 'res.body.x.y'])
      expect(read(res, bad), bad).toBeUndefined()
  })
  it('wertet Brunos Operatoren aus', () => {
    const check = (name: string, value: string): boolean => runAsserts([on(name, value)], res, (s) => s)[0].ok
    for (const [name, value] of [
      ['res.status', 'eq 200'],
      ['res.status', '200'],
      ['res.status', 'in 200, 201'],
      ['res.status', 'between 200, 299'],
      ['res.body.id', 'eq a1'],
      ['res.body.id', 'matches ^a\\d$'],
      ['res.body.items', 'length 2'],
      ['res.body.items', 'contains {"n":2}'],
      ['res.body.leer', 'isNull'],
      ['res.body.fehlt', 'isUndefined'],
      ['res.body.text', 'startsWith hallo'],
      ['res.responseTime', 'lt 100'],
    ])
      expect(check(name, value), `${name} ${value}`).toBe(true)
    expect(check('res.status', 'eq 404')).toBe(false)
    expect(check('res.body.fehlt', 'gt 0')).toBe(false)
    expect(check('res.body.id', 'matches (')).toBe(false)
    expect(
      readVars([on('id', 'res.body.id'), on('x', 'res.body.fehlt'), on('o', 'res.body.items')], res),
    ).toEqual({
      id: 'a1',
      o: '[{"n":1},{"n":2}]',
    })
  })
})

describe('Große Zahlen', () => {
  const id = '1234567890123456789'
  it('bleiben beim Formatieren, Einfügen, Merken und Vergleichen genau', () => {
    expect(formatJson(`{"id":${id},"x":[1.0,{}],"t":"a{\\"b, c"}`)).toBe(
      `{\n  "id": ${id},\n  "x": [\n    1.0,\n    {}\n  ],\n  "t": "a{\\"b, c"\n}`,
    )
    expect(formatJson('{"a":')).toBe('{"a":')
    expect(parseCurl(`curl x.de -d '{"id":${id}}'`)?.texts.json).toContain(id)
    const res: ResponseData = {
      status: 200,
      headers: {},
      responseTime: 1,
      body: parseJson(`{"id":${id},"n":1.5}`),
    }
    expect(readVars([on('id', 'res.body.id')], res)).toEqual({ id })
    expect(
      runAsserts([on('res.body.id', `eq ${id}`), on('res.body.n', 'eq 1.5')], res, (x) => x).every(
        (a) => a.ok,
      ),
    ).toBe(true)
  })
})

describe('cURL', () => {
  it('liest, was der Browser kopiert', () => {
    const r = parseCurl(`curl 'https://api.x.de/a?b=1' \\
  -H 'authorization: Bearer abc' -H "accept: */*" --compressed -o out.json \\
  --data-raw $'{"t":"it\\'s \\u00fc"}'`)!
    expect(r).toMatchObject({ method: 'post', url: 'https://api.x.de/a?b=1', auth: 'bearer', body: 'json' })
    expect(r.authFields).toEqual({ token: 'abc' })
    expect(r.headers).toEqual([on('accept', '*/*')])
    expect(JSON.parse(r.texts.json!)).toEqual({ t: "it's ü" })
    expect(r.query).toEqual([on('b', '1')])
    expect(parseCurl('curl -XDELETE -u a:b:c localhost:1/x')).toMatchObject({
      method: 'delete',
      authFields: { username: 'a', password: 'b:c' },
    })
    expect(parseCurl('curl -G https://x.de -d a=1 -d b=2')).toMatchObject({
      method: 'get',
      url: 'https://x.de?a=1&b=2',
    })
    expect(parseCurl('rm -rf /')).toBeNull()
  })
  it('schreibt, was es selbst wieder liest', () => {
    const r = { ...emptyRequest('x'), method: 'post' as const, url: 'https://x.de', body: 'json' as const }
    const text = toCurl(prepare({ ...r, texts: { json: `{"a":"it's"}` } }, {}, none))
    expect(words(text).at(-1)).toBe(`{"a":"it's"}`)
  })
})

describe('OpenAPI', () => {
  const doc = parse(`
openapi: 3.0.1
info: { title: Laden }
servers: [{ url: 'https://{env}.x.de/v1/', variables: { env: { default: test } } }]
security: [{ jwt: [] }]
components:
  securitySchemes: { jwt: { type: http, scheme: bearer } }
  schemas:
    Item:
      type: object
      properties:
        id: { type: integer, readOnly: true }
        name: { type: string, example: Stuhl }
        parent: { $ref: '#/components/schemas/Item' }
paths:
  /items/{item-id}:
    parameters: [{ name: item-id, in: path, required: true, schema: { type: string, format: uuid } }]
    get:
      tags: [items]
      summary: Lesen
      parameters: [{ name: full, in: query, schema: { type: boolean } }]
      responses: { '200': {} }
    put:
      tags: [items]
      operationId: save
      security: []
      requestBody: { content: { application/json: { schema: { $ref: '#/components/schemas/Item' } } } }
      responses: { '204': {} }
`) as unknown
  it('macht aus jeder Operation eine Anfrage, auch bei Kreisen im Schema', () => {
    expect(isOpenApi(doc)).toBe(true)
    const r = importOpenApi(doc)
    expect([r.title, r.baseUrl]).toEqual(['Laden', 'https://test.x.de/v1'])
    const [get, put] = r.requests
    expect(get).toMatchObject({
      folder: 'items',
      request: { name: 'Lesen', method: 'get', auth: 'inherit', seq: 1 },
    })
    expect(r.auth).toEqual({ auth: 'bearer', authFields: { token: '{{token}}' } })
    expect(get.key).toBe('get /items/{item-id}')
    expect(get.request.url).toBe('{{baseUrl}}/items/:item-id')
    expect(get.request.query).toEqual([on('full', 'false', false)])
    expect(get.request.asserts).toEqual([on('res.status', 'eq 200')])
    expect(put.request).toMatchObject({ name: 'save', auth: 'none', body: 'json', seq: 2 })
    expect(JSON.parse(put.request.texts.json!)).toMatchObject({ name: 'Stuhl', parent: { name: 'Stuhl' } })
    const again = toRequest(parseBru(printBru(fromRequest(put.request))))!
    expect(again).toMatchObject({
      url: put.request.url,
      path: put.request.path,
      asserts: put.request.asserts,
    })
  })
  it('kann Swagger 2 und relative Server', () => {
    const two = importOpenApi({
      swagger: '2.0',
      info: { title: 'Alt' },
      host: 'x.de',
      basePath: '/api',
      schemes: ['http'],
      paths: {
        '/a': {
          post: {
            parameters: [{ in: 'body', name: 'b', schema: { type: 'array', items: { type: 'integer' } } }],
          },
        },
      },
    })
    expect(two.baseUrl).toBe('http://x.de/api')
    expect(JSON.parse(two.requests[0].request.texts.json!)).toEqual([0])
    const rel = { openapi: '3.1.0', servers: [{ url: '/api' }], paths: { '/a': { get: {} } } }
    expect(importOpenApi(rel, 'http://localhost:8080/v3/api-docs').baseUrl).toBe('http://localhost:8080/api')
    expect(importOpenApi(rel).baseUrl).toBe('')
    expect(isOpenApi({ name: 'package' })).toBe(false)
  })
})

describe('Plugin am Stück', () => {
  let dir = ''
  let data = ''
  let server: Server
  let base = ''
  const secrets = new Map<string, string>()
  const seen: {
    method?: string
    url?: string
    auth?: string
    headers: Record<string, unknown>
    body: string
  }[] = []
  let answer = true
  const posts: Outgoing[] = []
  let deliver: (m: { groupId: string | null; data: unknown }) => void = () => undefined
  let id = 0

  async function call<T>(req: Request): Promise<T> {
    const n = (id += 1)
    deliver({ groupId: 'g', data: { id: n, req } })
    const reply = await vi.waitFor(() => {
      const m = posts.find((x) => x.type === 'reply' && x.id === n)
      if (m?.type !== 'reply') throw new Error('offen')
      return m
    }, 4000)
    if (!reply.ok) throw new Error(reply.error)
    return reply.data as T
  }

  beforeAll(async () => {
    dir = realpathSync(mkdtempSync(join(tmpdir(), 'stellwerk-rest-')))
    data = realpathSync(mkdtempSync(join(tmpdir(), 'stellwerk-rest-data-')))
    server = createServer((req, res) => {
      let body = ''
      req.on('data', (d: Buffer) => (body += d.toString()))
      req.on('end', () => {
        seen.push({
          method: req.method,
          url: req.url,
          auth: req.headers.authorization,
          headers: req.headers,
          body,
        })
        if (req.url === '/langsam') return
        res.setHeader('Content-Type', 'application/json')
        res.statusCode = req.method === 'POST' ? 201 : 200
        res.end(JSON.stringify({ id: 'n1', token: 'aus-der-antwort' }))
      })
    })
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    activate({
      dataDir: data,
      t: (k: string, vars?: Record<string, string | number>) =>
        `${k} ${Object.values(vars ?? {}).join(' ')}`.trim(),
      projects: { get: async () => ({ folder: dir }) },
      settings: { get: async () => ({ timeout: 1 }) },
      secrets: {
        get: async (k: string) => secrets.get(k) ?? null,
        set: async (k: string, v: string | null) => void (v === null ? secrets.delete(k) : secrets.set(k, v)),
      },
      ui: { confirm: async () => answer },
      webview: {
        post: (_v: string, m: Outgoing) => void posts.push(m),
        onMessage: (_v: string, fn: typeof deliver) => (deliver = fn),
      },
    } as unknown as PluginContext)
  })
  afterAll(async () => {
    server.closeAllConnections()
    await new Promise((r) => server.close(r))
    for (const d of [dir, data]) rmSync(d, { recursive: true, force: true })
  })
  const stored = (): string =>
    readdirSync(join(data, 'collections'))
      .map((f) => readFileSync(join(data, 'collections', f), 'utf8'))
      .join()

  it('OpenAPI öffnen, Umgebung mit Geheimnis, senden, prüfen, Wert merken, laufen lassen', async () => {
    mkdirSync(join(dir, 'docs'))
    const spec = {
      openapi: '3.0.0',
      info: { title: 'Laden' },
      servers: [{ url: base }],
      components: { securitySchemes: { b: { type: 'http', scheme: 'bearer' } } },
      security: [{ b: [] }],
      paths: {
        '/items': {
          get: { tags: ['items'], summary: 'Alle', responses: { 200: {} } },
          post: {
            tags: ['items'],
            summary: 'Neu',
            requestBody: { content: { 'application/json': { example: { a: 1 } } } },
            responses: { 201: {} },
          },
        },
      },
    }
    writeFileSync(join(dir, 'docs/openapi.json'), JSON.stringify(spec))
    expect(await call({ type: 'specs' })).toEqual(['docs/openapi.json'])
    mkdirSync(join(dir, 'docs/v10'))
    mkdirSync(join(dir, 'docs/v2'))
    for (const f of ['petstore.YAML', 'notes.md']) writeFileSync(join(dir, 'docs', f), '')
    expect(await call({ type: 'browse', dir: 'docs' })).toEqual({
      dirs: ['v2', 'v10'],
      files: ['openapi.json', 'petstore.YAML'],
    })
    await expect(call({ type: 'browse', dir: '../' })).rejects.toThrow()

    const { coll, count } = await call<{ coll: string; count: number }>({
      type: 'import',
      source: 'docs/openapi.json',
    })
    expect(count).toBe(2)
    expect(await call({ type: 'import', source: 'docs/openapi.json' })).toEqual({ coll, count })
    const load = (): Promise<CollectionInfo> => call({ type: 'load', coll })
    expect(await load()).toMatchObject({ name: 'Laden', folders: ['items'], envs: ['Default'], note: null })
    const path = 'spec:post /items'
    const env = await call<Env>({ type: 'env', coll, name: 'Default' })
    expect(env).toMatchObject({ vars: [on('baseUrl', base)], secrets: [{ name: 'token', isSet: false }] })
    const { request, hash } = await call<Opened>({ type: 'open', coll, path })
    const send = { type: 'send', coll, path, request, env: 'Default' } as const

    // Ohne Token geht die Anfrage trotzdem raus, und die Antwort nennt, was fehlte.
    expect(await call(send)).toMatchObject({ ok: true, sent: { status: 201, skipped: ['token'] } })
    expect(seen.at(-1)).toMatchObject({ method: 'POST', url: '/items', auth: undefined })
    env.secrets[0].value = 'geheim!'
    await call({ type: 'saveEnv', coll, env })
    expect(stored()).not.toContain('geheim!')

    request.varsAfter = [on('token', 'res.body.token')]
    request.asserts.push(on('res.body.id', 'eq x'))
    const out = await call<Outcome>(send)
    expect(out).toMatchObject({
      ok: true,
      sent: {
        status: 201,
        skipped: [],
        vars: { token: 'aus-der-antwort' },
        asserts: [{ ok: true }, { ok: false, actual: 'n1' }],
      },
    })
    expect(seen.at(-1)).toMatchObject({ method: 'POST', url: '/items', auth: 'Bearer geheim!' })
    expect(JSON.parse(seen.at(-1)!.body)).toEqual({ a: 1 })

    expect(await call({ type: 'save', coll, path, request, hash })).toMatchObject({ ok: true })
    expect(await call({ type: 'save', coll, path, request, hash })).toMatchObject({ ok: false })
    answer = false
    const before = seen.length
    expect(await call({ type: 'run', coll, folder: '', env: 'Default' })).toBeNull()
    expect(await call({ type: 'remove', coll, path })).toBe(false)
    expect(seen).toHaveLength(before)
    answer = true
    expect(await call({ type: 'run', coll, folder: 'items', env: 'Default' })).toBe(2)
    const steps = posts.flatMap((m) => (m.type === 'step' ? [m.step] : []))
    expect(steps.map((s) => s.path)).toEqual(['spec:get /items', path])
    // Der gemerkte Wert gilt für folgende Anfragen.
    expect(seen.at(-2)?.auth).toBe('Bearer aus-der-antwort')

    // Alles liegt in den App-Daten: im Projekt steht nur, was der Test selbst angelegt hat.
    expect(readdirSync(dir)).toEqual(['docs'])
  })

  it('folgt der Beschreibung, behält Angepasstes und lässt sich zurücksetzen', async () => {
    const file = join(dir, 'docs/openapi.json')
    const original = readFileSync(file, 'utf8')
    const { collections } = await call<InitResponse>({ type: 'init' })
    const coll = collections[0].id
    const item = async (path: string): Promise<TreeItem | undefined> =>
      (await call<CollectionInfo>({ type: 'load', coll })).items.find((x) => x.path === path)
    const open = (path: string): Promise<Opened> => call({ type: 'open', coll, path })
    const post = 'spec:post /items'
    expect(await item(post)).toMatchObject({ changed: true, removable: false })

    // Neue Beschreibung: unveränderte Felder folgen ihr, das Angepasste bleibt.
    const spec = JSON.parse(original)
    spec.paths['/items'].post.description = 'neu beschrieben'
    spec.paths['/neu'] = { get: { responses: { 200: {} } } }
    writeFileSync(file, JSON.stringify(spec))
    const { request } = await open(post)
    expect([request.docs, request.varsAfter]).toEqual(['neu beschrieben', [on('token', 'res.body.token')]])
    expect(await item('spec:get /neu')).toMatchObject({ changed: false, removable: false })

    // Verschwindet die Operation, bleibt die angepasste Anfrage erhalten; die unberührte geht mit.
    delete spec.paths['/items']
    writeFileSync(file, JSON.stringify(spec))
    expect(await item('spec:get /items')).toBeUndefined()
    expect(await item(post)).toMatchObject({ name: 'Neu', folder: 'items', removable: true })
    expect((await open(post)).request).toMatchObject({ method: 'post', url: '{{baseUrl}}/items' })

    // Kaputt oder weg: letzter Stand mit Hinweis.
    writeFileSync(file, 'kaputt')
    const broken = await call<CollectionInfo>({ type: 'load', coll })
    expect([broken.note, broken.items.length]).toEqual(['source.old docs/openapi.json', 2])
    writeFileSync(file, `${original}\n`)

    expect(await call({ type: 'remove', coll, path: post })).toBe(true)
    expect(await item(post)).toMatchObject({ changed: false, removable: false })
    expect((await open(post)).request.varsAfter).toEqual([])
  })

  it('gemeinsame Header und Anmeldung, eigene Anfragen, Sammlung entfernen', async () => {
    const coll = await call<string>({ type: 'newCollection', name: 'Eigene' })
    const s = await call<Settings>({ type: 'settings', coll })
    const next: Settings = {
      ...s,
      headers: [on('X-Mandant', '7'), on('X-Fehlt', '{{fehlt}}'), on('X-Aus', '1', false)],
      auth: 'apikey',
      authFields: { key: 'X-Api-Token', value: '{{apiKey}}', placement: 'header' },
    }
    await call({ type: 'saveSettings', coll, settings: next })
    await expect(call({ type: 'saveSettings', coll, settings: next })).rejects.toThrow('error.changed')
    const env: Env = {
      name: 'Dev',
      hash: null,
      vars: [],
      secrets: [{ name: 'apiKey', isSet: false, value: 'k1' }],
    }
    await call({ type: 'saveEnv', coll, env })
    const request = { ...emptyRequest('Mein'), url: `${base}/mein` }
    const path = await call<string>({ type: 'create', coll, folder: 'a/b', request })
    expect((await call<CollectionInfo>({ type: 'load', coll })).folders).toEqual(['a', 'a/b'])
    expect(await call({ type: 'send', coll, path, request, env: 'Dev' })).toMatchObject({
      ok: true,
      sent: { skipped: ['fehlt'] },
    })
    expect(seen.at(-1)!.headers).toMatchObject({ 'x-mandant': '7', 'x-api-token': 'k1' })
    expect(Object.keys(seen.at(-1)!.headers)).not.toContain('x-aus')
    // Fehlt etwas in der Anfrage selbst, wird nicht gesendet.
    const bad = { ...request, url: `${base}/{{fehlt}}` }
    expect(await call({ type: 'send', coll, path, request: bad, env: 'Dev' })).toEqual({
      ok: false,
      error: 'error.missing fehlt',
    })
    const mine = (): string[] => [...secrets].filter(([, v]) => v === 'k1').map(([k]) => k)
    expect(mine()).toHaveLength(1)
    expect(await call({ type: 'removeCollection', coll })).toBe(true)
    expect(mine()).toEqual([])
    await expect(call({ type: 'load', coll })).rejects.toThrow('error.gone')
  })

  it('Beschreibung aus dem Netz: ohne Server gilt die gemerkte Fassung', async () => {
    const text = readFileSync(join(dir, 'docs/openapi.json'), 'utf8')
    const api = createServer((_req, res) => void res.end(text))
    await new Promise<void>((r) => api.listen(0, '127.0.0.1', r))
    const source = `http://127.0.0.1:${(api.address() as AddressInfo).port}/v3/api-docs`
    const { coll } = await call<{ coll: string }>({ type: 'import', source })
    api.closeAllConnections()
    await new Promise((r) => api.close(r))
    const info = (fresh: boolean): Promise<CollectionInfo> => call({ type: 'load', coll, fresh })
    expect([(await info(false)).items.length, (await info(false)).note]).toEqual([2, null])
    expect(await info(true)).toMatchObject({ note: `source.old ${source}`, items: [{}, {}] })
    await expect(call({ type: 'import', source: 'http://127.0.0.1:9/x' })).rejects.toThrow()
    await call({ type: 'removeCollection', coll })
  })

  it('überschreibt unlesbare Daten nie', async () => {
    const file = join(data, 'collections', readdirSync(join(data, 'collections'))[0])
    const before = readFileSync(file, 'utf8')
    writeFileSync(file, before.slice(0, 40))
    await expect(call({ type: 'newCollection', name: 'x' })).rejects.toThrow('error.data')
    expect(readFileSync(file, 'utf8')).toBe(before.slice(0, 40))
    writeFileSync(file, before)
  })

  it('arbeitet mit einer vorhandenen Bruno-Sammlung weiter', async () => {
    mkdirSync(join(dir, 'bruno/environments'), { recursive: true })
    writeFileSync(join(dir, 'bruno/bruno.json'), '{"version":"1","name":"Alt","type":"collection"}')
    writeFileSync(
      join(dir, 'bruno/environments/Default.bru'),
      `vars {\n  baseUrl: ${base}\n}\n\nvars:secret [\n  token\n]\n`,
    )
    const { collections } = await call<InitResponse>({ type: 'init' })
    expect(collections.at(-1)).toEqual({ id: 'bruno', name: 'Alt (Bruno)' })
    const coll = 'bruno'
    const path = await call<string>({
      type: 'create',
      coll,
      folder: 'items',
      request: { ...emptyRequest('Alle'), url: '{{baseUrl}}/alle' },
    })
    expect(path).toBe('items/Alle.bru')
    const s = await call<Settings>({ type: 'settings', coll })
    const next: Settings = {
      ...s,
      headers: [on('X-Mandant', '7')],
      auth: 'bearer',
      authFields: { token: '{{token}}' },
    }
    await call({ type: 'saveSettings', coll, settings: next })
    expect(readFileSync(join(dir, 'bruno/collection.bru'), 'utf8')).toBe(
      'headers {\n  X-Mandant: 7\n}\n\nauth {\n  mode: bearer\n}\n\nauth:bearer {\n  token: {{token}}\n}\n',
    )
    const env = await call<Env>({ type: 'env', coll, name: 'Default' })
    env.secrets[0].value = 'alt!'
    await call({ type: 'saveEnv', coll, env })
    expect(readFileSync(join(dir, 'bruno/environments/Default.bru'), 'utf8')).not.toContain('alt!')
    const { request } = await call<Opened>({ type: 'open', coll, path })
    await call({ type: 'send', coll, path, request, env: 'Default' })
    expect(seen.at(-1)).toMatchObject({ auth: 'Bearer alt!', headers: { 'x-mandant': '7' } })
  })

  it('Umgebungen erben voneinander, auch im Kreis', async () => {
    const env = (name: string, text: string): void =>
      writeFileSync(join(dir, `bruno/environments/${name}.bru`), text)
    env('Basis', `extends: Dev\n\nvars {\n  host: ${base}\n  pfad: basis\n}\n`)
    env('Dev', 'extends: Basis\n\nvars {\n  pfad: dev\n}\n')
    const request = { ...emptyRequest('x'), auth: 'none' as const, url: '{{host}}/{{pfad}}' }
    expect(await call({ type: 'send', coll: 'bruno', path: 'x.bru', request, env: 'Dev' })).toMatchObject({
      ok: true,
    })
    expect(seen.at(-1)?.url).toBe('/dev')
  })

  it('Zeitlimit, Abbrechen, nicht erreichbar', async () => {
    const request = { ...emptyRequest('x'), auth: 'none' as const, url: `${base}/langsam` }
    const send = { type: 'send', coll: 'bruno', path: 'x.bru', request, env: null } as const
    expect(await call(send)).toEqual({ ok: false, error: 'error.timeout' })
    const pending = call(send)
    await new Promise((r) => setTimeout(r, 100))
    await call({ type: 'cancel' })
    expect(await pending).toEqual({ ok: false, error: 'error.cancelled' })
    const dead = { ...send, request: { ...request, url: 'http://127.0.0.1:9/' } }
    expect(await call(dead)).toMatchObject({ ok: false })
  })

  it('hält Umgebungen auseinander und überschreibt keine aus Versehen', async () => {
    const path = 'x.bru'
    const request = {
      ...emptyRequest('x'),
      auth: 'none' as const,
      url: `${base}/login`,
      varsAfter: [on('token', 'res.body.token')],
    }
    await call({ type: 'send', coll: 'bruno', path, request, env: 'Dev' })
    const use = { ...request, varsAfter: [], url: `${base}/{{token}}` }
    await call({ type: 'send', coll: 'bruno', path, request: use, env: 'Dev' })
    expect(seen.at(-1)?.url).toBe('/aus-der-antwort')
    expect(await call({ type: 'send', coll: 'bruno', path, request: use, env: 'Basis' })).toMatchObject({
      ok: false,
    })

    const before = readFileSync(join(dir, 'bruno/environments/Dev.bru'), 'utf8')
    const env: Env = { name: 'Dev', hash: null, vars: [], secrets: [] }
    await expect(call({ type: 'saveEnv', coll: 'bruno', env })).rejects.toThrow('error.exists')
    await expect(call({ type: 'saveEnv', coll: 'bruno', env: { ...env, hash: 'alt' } })).rejects.toThrow(
      'error.changed',
    )
    expect(readFileSync(join(dir, 'bruno/environments/Dev.bru'), 'utf8')).toBe(before)
    const odd: Env = { ...env, name: 'a/b', secrets: [{ name: 'k', isSet: false, value: 'v' }] }
    expect(await call({ type: 'saveEnv', coll: 'bruno', env: odd })).toBe('a-b')
    expect((await call<Env>({ type: 'env', coll: 'bruno', name: 'a-b' })).secrets[0].isSet).toBe(true)
  })

  it('speichert nichts, was sich nicht wieder öffnen ließe, und meidet belegte Namen', async () => {
    const make = (name: string, value = 'x', header = 'h'): Promise<string> =>
      call({
        type: 'create',
        coll: 'bruno',
        folder: '',
        request: { ...emptyRequest(name), headers: [on(header, value)] },
      })
    const back = async (path: string): Promise<Pair[]> =>
      (await call<Opened>({ type: 'open', coll: 'bruno', path })).request.headers
    for (const [value, header] of [
      ['[', 'h'],
      ['a\n\n  b', 'h'],
      ['1', '@a(b)'],
      ['1', '~x y"'],
    ])
      expect(await back(await make('wert', value, header)), value).toEqual([on(header, value)])
    for (const value of ["'''a", "a\nb'''"])
      await expect(make('kaputt', value), value).rejects.toThrow('error.value')
    expect([await make('Collection'), await make('folder')]).toEqual(['Collection_.bru', 'folder_.bru'])
  })

  it('gibt bei Weiterleitungen keine Zugangsdaten an fremde Hosts', async () => {
    const got: Record<string, unknown>[] = []
    const other = createServer((req, res) => {
      got.push({ method: req.method, ...req.headers })
      res.end('da')
    })
    await new Promise<void>((r) => other.listen(0, '127.0.0.1', r))
    const target = `http://127.0.0.1:${(other.address() as AddressInfo).port}/ziel`
    const first = createServer((req, res) => {
      const same = req.url === '/selbst'
      res.writeHead(same ? 307 : 302, { Location: same ? '/weiter' : target }).end()
    })
    await new Promise<void>((r) => first.listen(0, '127.0.0.1', r))
    try {
      const request: RestRequest = {
        ...emptyRequest('x'),
        method: 'post',
        url: `http://127.0.0.1:${(first.address() as AddressInfo).port}/selbst`,
        headers: [on('X-Api-Key', 'GEHEIM'), on('Accept', 'text/x')],
        auth: 'bearer',
        authFields: { token: 'GEHEIM' },
        body: 'text',
        texts: { text: 'inhalt' },
      }
      const out = await call<Outcome>({ type: 'send', coll: 'bruno', path: 'x.bru', request, env: null })
      expect(out).toMatchObject({ ok: true, sent: { status: 200, url: target, text: 'da' } })
      expect(out.ok && out.sent.redirects).toHaveLength(2)
      expect(got[0]).toMatchObject({ method: 'GET', accept: 'text/x' })
      expect(JSON.stringify(got)).not.toContain('GEHEIM')
    } finally {
      for (const x of [first, other]) {
        x.closeAllConnections()
        x.close()
      }
    }
  })

  it('schickt Dateien der Sammlung mit, andere nie', async () => {
    writeFileSync(join(dir, 'bruno/bild.txt'), 'Inhalt der Datei')
    const upload = (value: string): Promise<Outcome> =>
      call({
        type: 'send',
        coll: 'bruno',
        path: 'x.bru',
        env: null,
        request: {
          ...emptyRequest('x'),
          method: 'post',
          auth: 'none',
          url: base,
          body: 'multipartForm',
          multipart: [on('a', '1'), on('datei', value)],
        },
      })
    expect(await upload('@file(./bild.txt)')).toMatchObject({ ok: true, sent: { status: 201 } })
    expect(seen.at(-1)!.body).toMatch(/name="datei"; filename="bild.txt"[\s\S]*Inhalt der Datei/)
    const before = seen.length
    expect(await upload('@file(fehlt.txt)')).toEqual({ ok: false, error: 'error.file fehlt.txt' })
    for (const bad of ['@file(../docs/openapi.json)', '@file(/etc/hosts)'])
      expect((await upload(bad)).ok, bad).toBe(false)
    expect(seen).toHaveLength(before)
  })

  it('verlässt die Sammlung nie, auch nicht über Links', async () => {
    writeFileSync(join(dir, 'geheim.bru'), 'get {\n  url: x\n}\n')
    symlinkSync(dir, join(dir, 'bruno/link'))
    for (const path of ['../geheim.bru', 'link/geheim.bru', '/../geheim.bru'])
      await expect(call({ type: 'open', coll: 'bruno', path }), path).rejects.toThrow('error.path')
    await expect(call({ type: 'load', coll: '../..' })).rejects.toThrow('error.path')
    expect(isBroad('/Users/a', '/Users/a')).toBe(true)
    expect(isBroad('/Users', '/Users/a')).toBe(true)
    expect(isBroad('/Users/a/dev', '/Users/a')).toBe(false)
  })
})
