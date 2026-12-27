// Postgres-Verbindung eines Projekts erkennen (für SQL-Vervollständigung mit Tabellen und Spalten), wie es
// IntelliJ mit „Data Sources“ aus der Spring-Konfiguration tut. Rein bis auf `findDatasource` – testbar.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { toPosix } from '@shared/paths'

export interface PgConnection {
  host: string
  port: number
  database: string
  username: string
  password: string
  /** Datei, aus der die Verbindung stammt (relativ zum Projekt). */
  source: string
}

/** `${VAR:default}` → Wert aus der Umgebung oder der Vorgabe; ohne Vorgabe leer. */
export function resolvePlaceholders(v: string, env: NodeJS.ProcessEnv = {}): string {
  return v.replace(
    /\$\{([A-Za-z0-9_.]+)(?::([^}]*))?\}/g,
    (_m, name: string, def?: string) => env[name] ?? def ?? '',
  )
}

const unquote = (v: string): string => v.trim().replace(/^(['"])(.*)\1$/, '$2')

/** `jdbc:postgresql://host:port/db?…` oder `postgres(ql)://user:pass@host:port/db`. */
export function parsePgUrl(url: string): Partial<PgConnection> | null {
  const m = /^(?:jdbc:)?postgres(?:ql)?:\/\/(?:([^:@/]+)(?::([^@/]*))?@)?([^:/?]+)(?::(\d+))?\/([^?;]+)/.exec(
    url.trim(),
  )
  if (!m) return null
  return {
    ...(m[1] ? { username: decodeURIComponent(m[1]) } : {}),
    ...(m[2] ? { password: decodeURIComponent(m[2]) } : {}),
    host: m[3],
    port: m[4] ? Number(m[4]) : 5432,
    database: m[5],
  }
}

/**
 * Spring-Konfiguration (YAML oder Properties): `spring.datasource.url/username/password`. In YAML reicht ein
 * `datasource:`-Block mit diesen Schlüsseln (Einrückung wird nicht streng geprüft).
 */
export function parseSpringDatasource(
  text: string,
  env: NodeJS.ProcessEnv = {},
): Partial<PgConnection> | null {
  const get = (key: string): string | undefined => {
    const prop = new RegExp(`^\\s*spring\\.datasource\\.${key}\\s*[=:]\\s*(.+)$`, 'm').exec(text)
    if (prop) return unquote(prop[1])
    const block = /^(\s*)datasource:\s*$/m.exec(text)
    if (!block) return undefined
    const rest = text.slice(block.index + block[0].length)
    // Nur innerhalb des Blocks suchen: bis zur nächsten Zeile mit gleicher oder kleinerer Einrückung.
    const indent = block[1].length
    const lines: string[] = []
    for (const line of rest.split('\n').slice(1)) {
      if (line.trim() && line.length - line.trimStart().length <= indent) break
      lines.push(line)
    }
    const m = new RegExp(`^\\s*${key}:\\s*(.+?)\\s*(#.*)?$`, 'm').exec(lines.join('\n'))
    return m ? unquote(m[1]) : undefined
  }
  const url = get('url')
  if (!url) return null
  const parsed = parsePgUrl(resolvePlaceholders(url, env))
  if (!parsed) return null
  const user = get('username')
  const pass = get('password')
  return {
    ...parsed,
    ...(user ? { username: resolvePlaceholders(user, env) } : {}),
    ...(pass ? { password: resolvePlaceholders(pass, env) } : {}),
  }
}

/** `.env`: `DATABASE_URL=postgres://…` */
export function parseDotEnv(text: string): Partial<PgConnection> | null {
  const m = /^\s*(?:export\s+)?(?:DATABASE_URL|POSTGRES_URL|PG_URL)\s*=\s*(.+)$/m.exec(text)
  return m ? parsePgUrl(unquote(m[1])) : null
}

const SKIP = new Set(['node_modules', '.git', 'target', 'build', 'dist', 'out', '.idea', '.gradle', '.next'])

/** Kandidaten bis Tiefe 6; Spring „local“/„dev“-Profile zuerst, dann die Grundkonfiguration, dann `.env`. */
function candidates(root: string): string[] {
  const found: string[] = []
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
      if (/^application(-[\w-]+)?\.(ya?ml|properties)$/.test(n) || /^\.env(\.local|\.development)?$/.test(n))
        found.push(p)
      else if (!n.startsWith('.') || n === '.config')
        try {
          if (statSync(p).isDirectory()) walk(p, depth + 1)
        } catch {
          // nicht lesbar
        }
    }
  }
  walk(root, 0)
  const rank = (p: string): number =>
    /application-(local|dev)\./.test(p) ? 0 : /application\./.test(p) ? 1 : /\.env/.test(p) ? 2 : 3
  return found.sort((a, b) => rank(a) - rank(b))
}

/** Erste vollständige Postgres-Verbindung im Projekt; fehlende Felder kommen aus der Grundkonfiguration. */
export function findDatasource(root: string, env: NodeJS.ProcessEnv = process.env): PgConnection | null {
  let merged: Partial<PgConnection> = {}
  for (const file of candidates(root)) {
    let text: string
    try {
      text = readFileSync(file, 'utf8')
    } catch {
      continue
    }
    const part = file.includes('.env') ? parseDotEnv(text) : parseSpringDatasource(text, env)
    if (!part) continue
    // Spätere (allgemeinere) Dateien füllen nur Lücken.
    merged = { ...part, ...Object.fromEntries(Object.entries(merged).filter(([, v]) => v)) }
    // Mit `/` wie alle Pfade im Projekt, auch unter Windows.
    merged.source ??= toPosix(relative(root, file))
  }
  if (!merged.host || !merged.database) return null
  return {
    host: merged.host,
    port: merged.port ?? 5432,
    database: merged.database,
    username: merged.username ?? 'postgres',
    password: merged.password ?? '',
    source: merged.source ?? '',
  }
}

/** Eigene Konfiguration des Projekts hat Vorrang (dann schreibt stellwerk keine). */
export const projectHasPgConfig = (root: string): boolean =>
  existsSync(join(root, 'postgres-language-server.jsonc')) || existsSync(join(root, 'postgrestools.jsonc'))
