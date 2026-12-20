import { readFile, rm } from 'node:fs/promises'
import { pairsOf, parseBru, withBlock, type Block } from '../shared/bru'
import type { Collection } from '../shared/protocol'
import { AUTH_MODES, authFieldsOf, fromRequest, toRequest } from '../shared/request'
import { isSecretName, printBlocks, UserError, type Backend, type StoredEnv } from './backend'
import {
  defaultsFor,
  dotEnv,
  fileName,
  freePath,
  hashOf,
  inside,
  loadCollection,
  readBlocks,
  writeText,
} from './files'

/** Bruno-Sammlung, die schon im Projekt liegt. stellwerk legt selbst keine an. */
export function brunoBackend(root: string, coll: Collection): Backend {
  const envFile = (name: string): Promise<string> => inside(root, `environments/${fileName(name)}.bru`)
  const settingsFile = (): Promise<string> => inside(root, 'collection.bru')
  const textOf = (file: string): Promise<string | null> =>
    readFile(file, 'utf8').catch((e: NodeJS.ErrnoException) => {
      if (e.code === 'ENOENT') return null
      throw e
    })
  const readEnv = async (name: string): Promise<StoredEnv & { base: string | null }> => {
    const blocks = await readBlocks(await envFile(name))
    const secret = blocks.find((x) => x.name === 'vars:secret')
    const base = blocks.find((b) => b.name === 'extends')
    return {
      name,
      vars: pairsOf(blocks, 'vars'),
      secrets: secret?.kind === 'list' ? secret.items.filter((x) => !x.startsWith('~')) : [],
      base: base?.kind === 'line' ? base.value : null,
    }
  }

  return {
    key: root,
    files: root,
    load: () => loadCollection(root, coll),
    dotEnv: () => dotEnv(root),
    defaults: (path) => defaultsFor(root, path),
    async open(path) {
      const text = await readFile(await inside(root, path), 'utf8')
      const request = toRequest(parseBru(text))
      if (!request) throw new UserError('error.notHttp')
      return { request, hash: hashOf(text) }
    },
    async save(path, request, hash) {
      const file = await inside(root, path)
      const text = await readFile(file, 'utf8')
      // Zwischendurch von außen geändert (Claude, Git, Bruno): nie überschreiben.
      if (hashOf(text) !== hash) return { ok: false, hash: hashOf(text) }
      const next = printBlocks(fromRequest(request, parseBru(text)))
      await writeText(file, next)
      return { ok: true, hash: hashOf(next) }
    },
    async create(folder, request) {
      const path = await freePath(root, folder, request.name)
      await writeText(await inside(root, path), printBlocks(fromRequest(request)))
      return path
    },
    async remove(path) {
      const file = await inside(root, path)
      if (!file.endsWith('.bru')) throw new UserError('error.path')
      await rm(file)
    },
    async settings() {
      const text = (await textOf(await settingsFile())) ?? ''
      // Nur die Sammlung selbst, ohne Ordner.
      const { headers, auth, authFields, otherAuth } = await defaultsFor(root, '')
      const { name } = coll
      return { name, source: null, headers, auth, authFields, otherAuth, known: [], hash: hashOf(text) }
    },
    async saveSettings(next) {
      const file = await settingsFile()
      const text = (await textOf(file)) ?? ''
      if (hashOf(text) !== next.hash) throw new UserError('error.changed')
      let blocks: Block[] = parseBru(text)
      blocks = withBlock(blocks, {
        name: 'headers',
        kind: 'pairs',
        pairs: next.headers.filter((p) => p.name),
      })
      const set = (name: string, values: Record<string, string>): void => {
        const old = pairsOf(blocks, name)
        const pairs = Object.entries(values).map(([k, value]) => ({
          ...old.find((p) => p.name === k),
          name: k,
          value,
          enabled: true,
        }))
        blocks = withBlock(blocks, {
          name,
          kind: 'pairs',
          pairs: [...pairs, ...old.filter((p) => !Object.hasOwn(values, p.name))],
        })
      }
      // Eine Art, die stellwerk nicht kennt, bleibt stehen, solange niemand eine andere wählt.
      if (!(next.auth === 'none' && next.otherAuth)) {
        if (next.auth !== 'none' || blocks.some((b) => b.name === 'auth')) set('auth', { mode: next.auth })
        const fields = authFieldsOf(next.auth)
        if (fields.length && AUTH_MODES.includes(next.auth))
          set(`auth:${next.auth}`, Object.fromEntries(fields.map((f) => [f, next.authFields[f] ?? ''])))
      }
      if (blocks.length) await writeText(file, printBlocks(blocks))
      else await rm(file, { force: true })
    },
    async env(name) {
      const hash = hashOf(await readFile(await envFile(name), 'utf8'))
      const { vars, secrets } = await readEnv(name)
      return { name, vars, secrets, hash }
    },
    async envChain(name) {
      const out: StoredEnv[] = []
      for (let next: string | null = name; next !== null && out.length <= 10;) {
        const e = await readEnv(next)
        if (out.some((x) => x.name === e.name)) break
        out.unshift(e)
        next = e.base
      }
      return out
    },
    async saveEnv({ vars, secrets, hash, ...env }) {
      // Ein Name für Datei, geheime Werte und Auswahl.
      const name = fileName(env.name)
      const file = await envFile(name)
      const there = await textOf(file)
      if (hash === null && there !== null) throw new UserError('error.exists', { name })
      if (hash !== null && (there === null || hashOf(there) !== hash)) throw new UserError('error.changed')
      let blocks = await readBlocks(file)
      blocks = withBlock(blocks, { name: 'vars', kind: 'pairs', pairs: vars.filter((v) => v.name) })
      const items = secrets.map((s) => s.name).filter(isSecretName)
      const old = blocks.find((b) => b.name === 'vars:secret')
      const notes = old?.kind === 'list' ? old.notes : undefined
      // Ausgeschaltete (`~name`) zeigt der Dialog nicht, sie bleiben stehen.
      if (old?.kind === 'list') items.push(...old.items.filter((x) => x.startsWith('~')))
      blocks = withBlock(blocks, { name: 'vars:secret', kind: 'list', items, notes })
      await writeText(
        file,
        printBlocks(blocks.length ? blocks : [{ name: 'vars', kind: 'pairs', pairs: [] }]),
      )
      return name
    },
  }
}
