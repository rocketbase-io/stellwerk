// Verbindungen eines Projekts erkennen: Spring-Konfiguration, `.env`, docker-compose und SQLite-Dateien.
// Die Parser sind rein (testbar); `detectConnections` liest die Dateien.
import { closeSync, openSync, readdirSync, readFileSync, readSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, join, posix, relative, sep, win32 } from 'node:path'
import { parseAllDocuments } from 'yaml'
import type { ConnectionConfig, Dialect, DetectedConnection } from '../shared/protocol'

export type DetectedPart = Partial<
  Pick<ConnectionConfig, 'dialect' | 'host' | 'port' | 'database' | 'user' | 'file'>
> & {
  password?: string
}

const DEFAULT_PORT: Record<Dialect, number> = { postgres: 5432, mysql: 3306, sqlite: 0 }

const unquote = (v: string): string => v.trim().replace(/^(['"])(.*)\1$/, '$2')

/** `${VAR:default}` → Wert aus `env` oder die Vorgabe; ohne Vorgabe leer. */
export function resolvePlaceholders(v: string, env: Record<string, string | undefined>): string {
  return v.replace(
    /\$\{([A-Za-z0-9_.]+)(?::([^}]*))?\}/g,
    (_m, name: string, def?: string) => env[name] ?? def ?? '',
  )
}

const dialectOf = (scheme: string): Dialect | null =>
  /^postgres(ql)?$/.test(scheme)
    ? 'postgres'
    : /^(mysql2?|mariadb)$/.test(scheme)
      ? 'mysql'
      : /^sqlite3?$/.test(scheme)
        ? 'sqlite'
        : null

/**
 * Verbindungs-URL: `jdbc:postgresql://…`, `postgres://user:pass@host:port/db`, `jdbc:mysql://…`, `mariadb://…`,
 * `r2dbc:postgresql://…`, `jdbc:sqlite:pfad`, `sqlite:///pfad`.
 */
export function parseDbUrl(raw: string): DetectedPart | null {
  const url = unquote(raw).replace(/^(jdbc|r2dbc):/, '')
  const lite = /^(sqlite3?):(?:\/\/)?(.+)$/.exec(url)
  if (lite) return { dialect: 'sqlite', file: lite[2].replace(/\?.*$/, '') }
  const m = /^([a-z0-9]+):\/\/(?:([^:@/]*)(?::([^@/]*))?@)?([^:/?;,]+)(?::(\d+))?(?:\/([^?;]*))?/.exec(url)
  if (!m) return null
  const dialect = dialectOf(m[1])
  if (!dialect || dialect === 'sqlite') return null
  return {
    dialect,
    host: m[4],
    port: m[5] ? Number(m[5]) : DEFAULT_PORT[dialect],
    database: decodeURIComponent(m[6] ?? ''),
    ...(m[2] ? { user: decodeURIComponent(m[2]) } : {}),
    ...(m[3] ? { password: decodeURIComponent(m[3]) } : {}),
  }
}

/** `.env` als Schlüssel/Wert (ohne Shell-Auswertung). */
export function parseEnvFile(text: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const line of text.split('\n')) {
    const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line)
    if (m) out[m[1]] = unquote(m[2].replace(/\s+#.*$/, ''))
  }
  return out
}

/** Verbindungen aus `.env`: `*DATABASE_URL`/`*DB_URL`, sonst `DB_HOST`/`POSTGRES_HOST` & Co. (Laravel, Django …). */
export function fromEnv(env: Record<string, string>): DetectedPart[] {
  const out: DetectedPart[] = []
  for (const [k, v] of Object.entries(env))
    if (/(^|_)(DATABASE|DB|POSTGRES|PG|MYSQL|MARIADB)_URL$/.test(k)) {
      const c = parseDbUrl(v)
      if (c) out.push(c)
    }
  if (out.length) return out
  const pick = (...keys: string[]): string | undefined => keys.map((k) => env[k]).find((v) => v)
  const kind = (env.DB_CONNECTION ?? env.DB_ENGINE ?? env.DATABASE_ENGINE ?? '').toLowerCase()
  const pgVars = !!(env.POSTGRES_HOST || env.PGHOST)
  const dialect: Dialect | null = /sqlite/.test(kind)
    ? 'sqlite'
    : /pg|postgres/.test(kind) || pgVars
      ? 'postgres'
      : /mysql|maria/.test(kind) || env.MYSQL_HOST
        ? 'mysql'
        : env.DB_HOST
          ? 'postgres'
          : null
  if (!dialect) return out
  if (dialect === 'sqlite') {
    const file = pick('DB_DATABASE', 'DB_NAME', 'DATABASE_NAME')
    return file ? [{ dialect, file }] : []
  }
  const host = pick('DB_HOST', 'DATABASE_HOST', 'POSTGRES_HOST', 'PGHOST', 'MYSQL_HOST')
  if (!host) return out
  const port = pick('DB_PORT', 'DATABASE_PORT', 'POSTGRES_PORT', 'PGPORT', 'MYSQL_PORT')
  return [
    {
      dialect,
      host,
      port: port ? Number(port) : DEFAULT_PORT[dialect],
      database:
        pick('DB_DATABASE', 'DB_NAME', 'DATABASE_NAME', 'POSTGRES_DB', 'PGDATABASE', 'MYSQL_DATABASE') ?? '',
      user: pick('DB_USERNAME', 'DB_USER', 'DATABASE_USER', 'POSTGRES_USER', 'PGUSER', 'MYSQL_USER') ?? '',
      password:
        pick('DB_PASSWORD', 'DATABASE_PASSWORD', 'POSTGRES_PASSWORD', 'PGPASSWORD', 'MYSQL_PASSWORD') ?? '',
    },
  ]
}

type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v)

/** Wert eines Pfads in YAML (`spring.datasource.url`), auch wenn ein Teil als gepunkteter Schlüssel steht. */
function lookup(doc: unknown, path: string[]): unknown {
  if (!path.length) return doc
  if (!isObj(doc)) return undefined
  for (let i = path.length; i > 0; i--) {
    const key = path.slice(0, i).join('.')
    if (key in doc) {
      const v = lookup(doc[key], path.slice(i))
      if (v !== undefined) return v
    }
  }
  return undefined
}

function yamlDocs(text: string): unknown[] {
  try {
    return parseAllDocuments(text).map((d) => d.toJS() as unknown)
  } catch {
    return []
  }
}

/** Spring (`application*.yml` oder `.properties`): `spring.datasource.*`, sonst `spring.r2dbc.*`. */
export function fromSpring(
  text: string,
  yaml: boolean,
  env: Record<string, string | undefined>,
): DetectedPart[] {
  const values: Obj[] = []
  if (yaml) for (const d of yamlDocs(text)) values.push(d as Obj)
  else {
    const props: Obj = {}
    for (const line of text.split('\n')) {
      const m = /^\s*([\w.-]+)\s*[=:]\s*(.*?)\s*$/.exec(line)
      if (m && !line.trimStart().startsWith('#')) props[m[1]] = m[2]
    }
    values.push(props)
  }
  const out: DetectedPart[] = []
  for (const doc of values)
    for (const prefix of ['spring.datasource', 'spring.r2dbc']) {
      const get = (k: string): string | undefined => {
        const v = lookup(doc, [...prefix.split('.'), k])
        return v == null || typeof v === 'object' ? undefined : resolvePlaceholders(String(v), env)
      }
      const url = get('url')
      const c = url ? parseDbUrl(url) : null
      if (!c) continue
      const user = get('username')
      const password = get('password')
      out.push({ ...c, ...(user ? { user } : {}), ...(password ? { password } : {}) })
      break
    }
  return out
}

const IMAGES: [RegExp, Dialect][] = [
  [/(^|\/)(postgres|postgis|timescaledb|pgvector)/, 'postgres'],
  [/(^|\/)(mysql|mariadb|percona)/, 'mysql'],
]

/** docker-compose: Dienste mit Postgres-/MySQL-Image, Port nach außen, Zugang aus `environment`. */
export function fromCompose(
  text: string,
  env: Record<string, string | undefined>,
): (DetectedPart & { name: string })[] {
  // Compose/Shell schreiben Vorgaben als `${VAR:-wert}` (Spring: `${VAR:wert}`).
  const doc = yamlDocs(text.replace(/\$\{([A-Za-z0-9_.]+):-/g, '${$1:'))[0]
  const services = isObj(doc) && isObj(doc.services) ? doc.services : {}
  const out: (DetectedPart & { name: string })[] = []
  for (const [name, svc] of Object.entries(services)) {
    if (!isObj(svc) || typeof svc.image !== 'string') continue
    const image = resolvePlaceholders(svc.image, env)
    const dialect = IMAGES.find(([re]) => re.test(image))?.[1]
    if (!dialect) continue
    const e: Record<string, string> = {}
    if (Array.isArray(svc.environment))
      for (const item of svc.environment) {
        const [k, ...v] = String(item).split('=')
        e[k] = v.join('=')
      }
    else if (isObj(svc.environment))
      for (const [k, v] of Object.entries(svc.environment)) e[k] = v == null ? '' : String(v)
    for (const k of Object.keys(e)) e[k] = resolvePlaceholders(e[k], env)
    const inner = DEFAULT_PORT[dialect]
    let port: number | null = null
    for (const p of Array.isArray(svc.ports) ? svc.ports : []) {
      const spec =
        typeof p === 'object' && p
          ? `${(p as Obj).published}:${(p as Obj).target}`
          : resolvePlaceholders(String(p), env)
      const m = /(?:^|:)(\d+):(\d+)(?:\/tcp)?$/.exec(spec)
      if (m && Number(m[2]) === inner) port = Number(m[1])
    }
    if (port === null) continue
    if (dialect === 'postgres')
      out.push({
        name,
        dialect,
        host: 'localhost',
        port,
        user: e.POSTGRES_USER || 'postgres',
        password: e.POSTGRES_PASSWORD ?? '',
        database: e.POSTGRES_DB || e.POSTGRES_USER || 'postgres',
      })
    else {
      const user = e.MYSQL_USER || e.MARIADB_USER
      out.push({
        name,
        dialect,
        host: '127.0.0.1',
        port,
        user: user || 'root',
        password:
          (user
            ? e.MYSQL_PASSWORD || e.MARIADB_PASSWORD
            : e.MYSQL_ROOT_PASSWORD || e.MARIADB_ROOT_PASSWORD) ?? '',
        database: e.MYSQL_DATABASE || e.MARIADB_DATABASE || '',
      })
    }
  }
  return out
}

// ---------- Dateien lesen ----------

const SKIP = new Set([
  'node_modules',
  '.git',
  'target',
  'build',
  'dist',
  'out',
  '.idea',
  '.gradle',
  '.next',
  'vendor',
  '.venv',
])
/** Von macOS einzeln geschützte Ordner im Home: nie durchsuchen (sonst fragt das System nach). */
const PROTECTED = ['Desktop', 'Documents', 'Downloads', 'Library', 'Music', 'Pictures', 'Movies', 'Public']

/**
 * Ist der Ordner das Home selbst, liegt er darüber oder ist er die Wurzel eines Laufwerks (`D:\\`)? Dann wird nichts
 * durchsucht. Unter Windows zählen weder Großschreibung noch die Art des Trenners.
 */
export function isBroadRoot(folder: string, home = homedir(), platform: string = process.platform): boolean {
  const p = platform === 'win32' ? win32 : posix
  const f = p.resolve(folder)
  if (p.dirname(f) === f) return true
  const rel = p.relative(f, p.resolve(home))
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${p.sep}`) && !p.isAbsolute(rel))
}

const isSqliteFile = (path: string): boolean => {
  try {
    const fd = openSync(path, 'r')
    try {
      const buf = Buffer.alloc(16)
      readSync(fd, buf, 0, 16, 0)
      return buf.toString('latin1') === 'SQLite format 3\0'
    } finally {
      closeSync(fd)
    }
  } catch {
    return false
  }
}

interface Found {
  spring: string[]
  env: string[]
  compose: string[]
  sqlite: string[]
}

function scan(root: string): Found {
  const found: Found = { spring: [], env: [], compose: [], sqlite: [] }
  const home = homedir()
  const walk = (dir: string, depth: number): void => {
    if (depth > 6) return
    let names: string[]
    try {
      names = readdirSync(dir)
    } catch {
      return
    }
    for (const n of names) {
      if (SKIP.has(n)) continue
      const p = join(dir, n)
      if (dir === home && PROTECTED.includes(n)) continue
      if (/^application(-[\w-]+)?\.(ya?ml|properties)$/.test(n)) found.spring.push(p)
      else if (/^\.env(\.[\w-]+)?$/.test(n) && !/example|sample|template|dist/.test(n)) found.env.push(p)
      else if (depth <= 2 && /^(docker-)?compose(\.[\w-]+)?\.ya?ml$/.test(n)) found.compose.push(p)
      else if (depth <= 3 && /\.(sqlite3?|db|db3)$/.test(n)) {
        if (isSqliteFile(p)) found.sqlite.push(p)
      } else if (!n.startsWith('.'))
        try {
          if (statSync(p).isDirectory()) walk(p, depth + 1)
        } catch {
          // nicht lesbar
        }
    }
  }
  walk(root, 0)
  return found
}

const read = (p: string): string | null => {
  try {
    return readFileSync(p, 'utf8')
  } catch {
    return null
  }
}

/** Alle Vorschläge des Projekts, ohne doppelte (gleiche Datenbank, gleicher Nutzer). */
export function detectConnections(root: string): DetectedConnection[] {
  if (isBroadRoot(root)) return []
  const found = scan(root)
  const rel = (p: string): string => relative(root, p)
  // Angezeigte Herkunft wie im Dateibaum: immer mit `/`.
  const from = (p: string): string => rel(p).split(sep).join('/')
  // Werte aus `.env` gelten auch für Platzhalter in Spring und docker-compose.
  const env: Record<string, string | undefined> = { ...process.env }
  const envFiles = found.env.map((p) => ({ p, vars: parseEnvFile(read(p) ?? '') }))
  for (const f of envFiles) Object.assign(env, f.vars)

  const out: DetectedConnection[] = []
  const seen = new Set<string>()
  const add = (c: DetectedPart, source: string, label?: string): void => {
    if (!c.dialect) return
    const key =
      c.dialect === 'sqlite'
        ? `sqlite:${c.file}`
        : `${c.dialect}:${c.host}:${c.port}:${c.database}:${c.user ?? ''}`
    if (seen.has(key)) return
    seen.add(key)
    const name =
      label ?? (c.dialect === 'sqlite' ? basename(c.file ?? 'sqlite') : `${c.database || c.host}@${c.host}`)
    out.push({
      source,
      password: c.password ?? '',
      config: {
        name,
        dialect: c.dialect,
        host: c.host ?? '',
        port: c.port ?? DEFAULT_PORT[c.dialect],
        database: c.database ?? '',
        user: c.user ?? (c.dialect === 'postgres' ? 'postgres' : c.dialect === 'mysql' ? 'root' : ''),
        file: c.file ?? '',
        readOnly: false,
        production: false,
      },
    })
  }

  // Lokale Profile zuerst: sie zeigen meist auf die Datenbank, mit der man arbeitet.
  const rank = (p: string): number =>
    /application-(local|dev)/.test(p) ? 0 : /application\./.test(p) ? 1 : 2
  for (const p of [...found.spring].sort((a, b) => rank(a) - rank(b))) {
    const text = read(p)
    if (text) for (const c of fromSpring(text, /\.ya?ml$/.test(p), env)) add(c, from(p))
  }
  for (const f of envFiles) for (const c of fromEnv(f.vars)) add(c, from(f.p))
  for (const p of found.compose) {
    const text = read(p)
    if (text) for (const c of fromCompose(text, env)) add(c, from(p), `${c.name} (compose)`)
  }
  for (const p of found.sqlite) add({ dialect: 'sqlite', file: rel(p) }, from(p))
  return out
}
