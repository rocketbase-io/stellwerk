// Briefkasten für den Sync zwischen gekoppelten Geräten: Node ohne Pakete, gestartet mit `node server.ts`.
// Der Dienst kennt weder Konten noch Inhalte. Ein Briefkasten ist ein verschlüsselter Block unter einer zufälligen
// Kennung, dazu weitere Blöcke für Großes; wer das Zugriffswort kennt, darf lesen und schreiben. Protokoll und Schlüssel: `docs/sync-protocol.md`.
import { createHash, timingSafeEqual } from 'node:crypto'
import { createReadStream, existsSync, mkdirSync, readdirSync, renameSync, rmSync } from 'node:fs'
import { createServer, type IncomingMessage, type Server } from 'node:http'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { backup, DatabaseSync, type StatementSync } from 'node:sqlite'
import { createGunzip } from 'node:zlib'

export interface SyncOptions {
  /** Datei der Datenbank oder `:memory:`. */
  file: string
  /** Größter Inhalt eines Briefkastens in Bytes. */
  maxBytes?: number
  /** Obergrenze für alle Inhalte zusammen; danach gibt es keine neuen und keine wachsenden Briefkästen. */
  maxTotalBytes?: number
  /** Größter einzelner Block eines Briefkastens und alle seine Blöcke zusammen. */
  maxBlobBytes?: number
  maxBoxBytes?: number
  /** So lange ohne Zugriff, dann wird ein Briefkasten gelöscht. */
  keepDays?: number
  /** Blöcke sind groß und gehen früher; das Gerät lädt sie bei Bedarf neu hoch. */
  keepBlobDays?: number
  requestsPerMinute?: number
  /** So viel halten Uploads und noch nicht abgeholte Antworten zusammen höchstens im Speicher. */
  maxInFlight?: number
  /** Gleichzeitige Anfragen je Adresse; die App stellt ihre nacheinander. */
  maxParallel?: number
  /** Neue Briefkästen je Adresse und Tag. */
  createsPerDay?: number
  /** Damit liest man die gezählten Nutzungsdaten (`GET /v1/stats`); ohne gibt es sie nicht abzurufen. */
  statsToken?: string
  /**
   * Land zu einer Adresse (`loadCountries`), für die Nutzungsdaten: gezählt wird nur das Land, die Adresse wird dafür
   * weder gespeichert noch protokolliert. Ohne beides zählt der Dienst kein Land.
   */
  countryOf?: (ip: string) => string | null
  /** Stattdessen ein Kopf des Proxys mit dem Land als zwei Buchstaben (z. B. `cf-ipcountry`); gilt nur mit `trustProxy`. */
  countryHeader?: string
  /**
   * Ordner für tägliche Schnappschüsse der Datenbank (`boxes-JJJJ-MM-TT.db`), die ein Datei-Backup mitnehmen kann.
   * Die laufende Datenbank selbst zu kopieren ergäbe keinen sicheren Stand.
   */
  backupDir?: string
  /** So viele Schnappschüsse bleiben liegen. */
  backupKeep?: number
  /** Die Zähler öffentlich zeigen: `GET /v1/stats/public`, vergröbert (`publicStats`). */
  publicStats?: boolean
  /** Hinter einem Proxy: Adresse aus dem letzten Eintrag von `X-Forwarded-For`. */
  trustProxy?: boolean
  now?: () => number
}

const DAY = 86_400_000
const MINUTE = 60_000
/** Berichte je Adresse und Tag; verschiedene Werte je Woche (mehr wäre Unfug, kein Gebrauch). */
const REPORTS_PER_DAY = 20
const MAX_VALUES = 1000
const RANGE = /^(0|1-3|4-7|8-15|16-31|32\+)$/
/** Was je Angabe erlaubt ist; alles andere weist der Dienst ab. Nur `LISTS` darf mehrere Werte haben. */
const STATS: Record<string, RegExp> = {
  version: /^\d{1,3}\.\d{1,3}$/,
  arch: /^(arm64|x64)$/,
  platform: /^(macos|linux|windows)$/,
  // Betriebssystem mit Hauptversion: `macos-15`, `ubuntu-24`, `arch`, `other`.
  os: /^[a-z]{2,16}(-\d{1,3})?$/,
  pkg: /^(dmg|appimage|deb|nsis|other)$/,
  display: /^(wayland|x11)$/,
  lang: /^[a-z]{2}(-[A-Z][A-Za-z]{1,3})?$/,
  appearance: /^(system|light|dark)$/,
  projects: RANGE,
  tabs: RANGE,
  plugins: /^rocketbase\.[a-z]{1,20}$/,
  otherPlugins: RANGE,
  on: /^(notifications|liveLimits|groupSync|timeSummaries|devices|sync|runs)$/,
}
const LISTS = new Set(['plugins', 'on'])
/** Öffentlich steht ein Wert erst, wenn ihn so viele Berichte einer Woche nennen; darunter zählt er als `other`. */
export const PUBLIC_MIN = 5
const PUBLIC_WEEKS = 104

export interface PublicWeek {
  /** Montag der Woche. */
  week: string
  /** Die laufende Woche wird noch gezählt. */
  complete: boolean
  reports: number
  /** Angabe → Wert → Anzahl der Berichte. */
  counts: Record<string, Record<string, number>>
}

/**
 * Zähler für die Öffentlichkeit: je Woche und Angabe nur Werte, die mindestens `PUBLIC_MIN` Berichte nennen. Seltenere
 * gehen in `other` auf (bei Listen fallen sie weg, dort hat ein Bericht mehrere Werte) – eine einzelne Installation mit
 * seltener Kombination soll in der Auswertung nicht wiederzufinden sein.
 */
export function publicStats(
  rows: readonly { week: string; name: string; value: string; n: number }[],
  currentWeek: string,
): PublicWeek[] {
  const weeks = new Map<string, PublicWeek>()
  for (const r of rows) {
    let w = weeks.get(r.week)
    if (!w) weeks.set(r.week, (w = { week: r.week, complete: r.week < currentWeek, reports: 0, counts: {} }))
    if (r.name === 'reports') {
      w.reports = r.n
      continue
    }
    const values = (w.counts[r.name] ??= {})
    if (r.n >= PUBLIC_MIN) values[r.value] = (values[r.value] ?? 0) + r.n
    else if (!LISTS.has(r.name)) values.other = (values.other ?? 0) + r.n
  }
  return [...weeks.values()].sort((a, b) => a.week.localeCompare(b.week)).slice(-PUBLIC_WEEKS)
}

interface Box {
  auth: Uint8Array
  version: number
  data: Uint8Array
  seen: number
}

/** Zählt je Adresse in festen Zeitfenstern. Adressen stehen nur hier im Speicher, nie auf der Platte oder im Log. */
class Limit {
  private counts = new Map<string, number>()
  private window = 0
  private max: number
  private span: number
  // Ausgeschrieben statt `constructor(private …)`: Node entfernt nur Typen und kennt diese Kurzform nicht.
  constructor(max: number, span: number) {
    this.max = max
    this.span = span
  }
  /** Zählt mit; `false` = zu viele. */
  take(key: string, now: number): boolean {
    const window = Math.floor(now / this.span)
    if (window !== this.window) {
      this.window = window
      this.counts.clear()
    }
    const n = (this.counts.get(key) ?? 0) + 1
    this.counts.set(key, n)
    return n <= this.max
  }
}

/** Montag der Woche als Datum: genauer wird der Zeitpunkt nicht festgehalten. */
function weekOf(ms: number): string {
  const day = (new Date(ms).getUTCDay() + 6) % 7
  return new Date(ms - day * DAY).toISOString().slice(0, 10)
}

/** Bericht → einzelne Werte; `null`, wenn irgendetwas Unerwartetes darin steht. */
function statValues(body: Buffer): [string, string][] | null {
  let raw: unknown
  try {
    raw = JSON.parse(body.toString('utf8'))
  } catch {
    return null
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null
  const out: [string, string][] = [['reports', 'all']]
  for (const [name, v] of Object.entries(raw)) {
    const values: unknown[] = Array.isArray(v) ? v : [v]
    const form = Object.hasOwn(STATS, name) ? STATS[name] : null
    if (!form || values.length > 20 || (Array.isArray(v) && !LISTS.has(name))) return null
    for (const x of new Set(values)) {
      if (typeof x !== 'string' || !form.test(x)) return null
      out.push([name, x])
    }
  }
  return out
}

/** Adresse des Clients; hinter einem Proxy der letzte Eintrag von `X-Forwarded-For`. */
export function clientIp(req: IncomingMessage, trustProxy: boolean): string {
  const forwarded = trustProxy
    ? String(req.headers['x-forwarded-for'] ?? '')
        .split(',')
        .at(-1)
        ?.trim()
    : ''
  return (forwarded || req.socket.remoteAddress || '').replace(/^::ffff:/, '')
}

/** IPv6 nach /64: ein Anschluss hat darin beliebig viele Adressen. */
export function clientKey(req: IncomingMessage, trustProxy: boolean): string {
  const ip = clientIp(req, trustProxy)
  return ip.includes(':') ? ip.split('::')[0].split(':').slice(0, 4).join(':') : ip
}

/** IPv4 als Zahl; null = keine. */
export function ipv4Number(ip: string): number | null {
  const parts = ip.split('.')
  if (parts.length !== 4) return null
  let n = 0
  for (const p of parts) {
    if (!/^\d{1,3}$/.test(p) || Number(p) > 255) return null
    n = n * 256 + Number(p)
  }
  return n
}

/** Die vorderen 64 Bit einer IPv6-Adresse (das Netz; dahinter liegt das Gerät); null = keine. */
export function ipv6Net(ip: string): bigint | null {
  const [head, tail, more] = ip.split('::')
  if (more !== undefined || !ip.includes(':')) return null
  const left = head ? head.split(':') : []
  const right = tail ? tail.split(':') : []
  if (tail === undefined ? left.length !== 8 : left.length + right.length > 7) return null
  const groups = [...left, ...Array<string>(8 - left.length - right.length).fill('0'), ...right]
  let n = 0n
  for (const g of groups.slice(0, 4)) {
    if (!/^[0-9a-f]{1,4}$/i.test(g)) return null
    n = (n << 16n) | BigInt(Number.parseInt(g, 16))
  }
  return n
}

const COUNTRY = /^[A-Z]{2}$/

/**
 * Lädt Adressbereiche mit ihrem Land und gibt die Suche zurück. Die Datei hat je Zeile `Anfang,Ende,Land` (so liefert
 * DB-IP die freie Liste „IP to Country Lite“), IPv4 und IPv6 gemischt, aufsteigend sortiert, auch als `.gz`.
 */
export async function loadCountries(file: string): Promise<(ip: string) => string | null> {
  const v4: [number, number, string][] = []
  const v6: [bigint, bigint, string][] = []
  const raw = createReadStream(file)
  const lines = createInterface({ input: file.endsWith('.gz') ? raw.pipe(createGunzip()) : raw })
  for await (const line of lines) {
    const [from, to, country] = line.replace(/"/g, '').split(',')
    if (!COUNTRY.test(country ?? '') || country === 'ZZ') continue
    const a = ipv4Number(from)
    const b = ipv4Number(to)
    if (a !== null && b !== null) v4.push([a, b, country])
    else {
      const x = ipv6Net(from)
      const y = ipv6Net(to)
      if (x !== null && y !== null) v6.push([x, y, country])
    }
  }
  v4.sort((p, q) => p[0] - q[0])
  v6.sort((p, q) => (p[0] < q[0] ? -1 : p[0] > q[0] ? 1 : 0))
  // Kompakt halten: die Liste hat einige hunderttausend Zeilen.
  const starts4 = Uint32Array.from(v4, (r) => r[0])
  const ends4 = Uint32Array.from(v4, (r) => r[1])
  const starts6 = BigUint64Array.from(v6, (r) => r[0])
  const ends6 = BigUint64Array.from(v6, (r) => r[1])
  const names4 = v4.map((r) => r[2])
  const names6 = v6.map((r) => r[2])
  const find = <T extends number | bigint>(
    starts: ArrayLike<T>,
    ends: ArrayLike<T>,
    names: string[],
    x: T,
  ): string | null => {
    let lo = 0
    let hi = starts.length - 1
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1
      if (starts[mid] <= x) lo = mid
      else hi = mid - 1
    }
    return starts.length && starts[lo] <= x && x <= ends[lo] ? names[lo] : null
  }
  return (ip) => {
    const n = ipv4Number(ip)
    if (n !== null) return find(starts4, ends4, names4, n)
    const net = ipv6Net(ip)
    return net === null ? null : find(starts6, ends6, names6, net)
  }
}

export function createSyncServer(options: SyncOptions): Server {
  const {
    file,
    maxBytes = 256 * 1024,
    maxTotalBytes = 5 * 1024 * 1024 * 1024,
    maxBlobBytes = 4 * 1024 * 1024,
    maxBoxBytes = 200 * 1024 * 1024,
    keepDays = 180,
    keepBlobDays = 45,
    requestsPerMinute = 240,
    maxInFlight = 64 * 1024 * 1024,
    maxParallel = 6,
    createsPerDay = 5,
    trustProxy = false,
    statsToken,
    countryOf,
    countryHeader,
    backupDir,
    backupKeep = 7,
    publicStats: showStats = false,
    now = Date.now,
  } = options

  const db = new DatabaseSync(file)
  db.exec(`PRAGMA journal_mode = WAL; PRAGMA secure_delete = ON;
    CREATE TABLE IF NOT EXISTS box (
      id TEXT PRIMARY KEY, auth BLOB NOT NULL, version INTEGER NOT NULL, data BLOB NOT NULL, seen INTEGER NOT NULL
    ) STRICT, WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS box_seen ON box (seen);
    CREATE TABLE IF NOT EXISTS blob (
      box TEXT NOT NULL, id TEXT NOT NULL, size INTEGER NOT NULL, data BLOB NOT NULL, PRIMARY KEY (box, id)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS stat (
      week TEXT NOT NULL, name TEXT NOT NULL, value TEXT NOT NULL, n INTEGER NOT NULL, PRIMARY KEY (week, name, value)
    ) STRICT, WITHOUT ROWID;
    CREATE TRIGGER IF NOT EXISTS box_gone AFTER DELETE ON box BEGIN DELETE FROM blob WHERE box = old.id; END;`)
  const find = db.prepare('SELECT auth, version, data, seen FROM box WHERE id = ?')
  const insert = db.prepare('INSERT INTO box (id, auth, version, data, seen) VALUES (?, ?, 1, ?, ?)')
  const update = db.prepare('UPDATE box SET version = version + 1, data = ?, seen = ? WHERE id = ?')
  const touch = db.prepare('UPDATE box SET seen = ? WHERE id = ?')
  const remove = db.prepare('DELETE FROM box WHERE id = ?')
  const dropBlobs = db.prepare('DELETE FROM blob WHERE box = ?')
  // `size` steht als eigene Spalte da, damit das Zählen die Inhalte nicht liest.
  const sum = db.prepare(`SELECT (SELECT coalesce(sum(length(data)), 0) FROM box)
    + (SELECT coalesce(sum(size), 0) FROM blob) AS total`)
  const boxSum = db.prepare('SELECT coalesce(sum(size), 0) AS total FROM blob WHERE box = ?')
  const listBlobs = db.prepare('SELECT id FROM blob WHERE box = ? ORDER BY id')
  const findBlob = db.prepare('SELECT data FROM blob WHERE box = ? AND id = ?')
  const blobSize = db.prepare('SELECT size FROM blob WHERE box = ? AND id = ?')
  const insertBlob = db.prepare('INSERT INTO blob (box, id, size, data) VALUES (?, ?, ?, ?)')
  const removeBlob = db.prepare('DELETE FROM blob WHERE box = ? AND id = ?')

  const count = db.prepare(`INSERT INTO stat (week, name, value, n) VALUES (?, ?, ?, 1)
    ON CONFLICT DO UPDATE SET n = n + 1`)
  const known = db.prepare('SELECT 1 FROM stat WHERE week = ? AND name = ? AND value = ?')
  const distinct = db.prepare('SELECT count(*) AS n FROM stat WHERE week = ?')
  const allStats = db.prepare('SELECT week, name, value, n FROM stat ORDER BY week DESC, name, n DESC, value')

  const old = db.prepare('SELECT id FROM box WHERE seen < ?')
  const oldBlobs = db.prepare(
    'SELECT DISTINCT box.id FROM box JOIN blob ON blob.box = box.id WHERE box.seen < ?',
  )
  let total = Number((sum.get() as { total: number }).total)
  let sweeping = false
  /** Räumt Briefkasten für Briefkasten auf; dazwischen kommen Anfragen dran. */
  async function sweep(): Promise<void> {
    if (sweeping) return
    sweeping = true
    const ids = (rows: unknown[]): string[] => (rows as { id: string }[]).map((x) => x.id)
    const jobs: [string, StatementSync][] = [
      ...ids(old.all(now() - keepDays * DAY)).map((id): [string, StatementSync] => [id, remove]),
      ...ids(oldBlobs.all(now() - keepBlobDays * DAY)).map((id): [string, StatementSync] => [id, dropBlobs]),
    ]
    for (const [id, job] of jobs) {
      await new Promise((r) => setImmediate(r))
      if (!db.isOpen) return
      // Inzwischen vielleicht wieder benutzt.
      const box = find.get(id) as Box | undefined
      if (box && box.seen < now() - (job === remove ? keepDays : keepBlobDays) * DAY) job.run(id)
    }
    total = Number((sum.get() as { total: number }).total)
    sweeping = false
  }
  const SNAPSHOT = /^boxes-\d{4}-\d{2}-\d{2}\.db$/
  let saving = false
  /** Einmal am Tag ein Abbild der Datenbank; kopiert seitenweise, Anfragen laufen währenddessen weiter. */
  async function snapshot(): Promise<void> {
    if (!backupDir || saving) return
    const target = join(backupDir, `boxes-${new Date(now()).toISOString().slice(0, 10)}.db`)
    if (existsSync(target)) return
    saving = true
    try {
      mkdirSync(backupDir, { recursive: true })
      // Erst fertig schreiben, dann umbenennen: ein Backup soll nie ein halbes Abbild mitnehmen.
      const part = `${target}.part`
      rmSync(part, { force: true })
      await backup(db, part)
      renameSync(part, target)
      const all = readdirSync(backupDir)
        .filter((f) => SNAPSHOT.test(f))
        .sort()
      for (const old of all.slice(0, Math.max(0, all.length - backupKeep)))
        rmSync(join(backupDir, old), { force: true })
    } catch (e) {
      if (db.isOpen) console.error('snapshot failed:', e instanceof Error ? e.message : e)
    } finally {
      saving = false
    }
  }

  void sweep()
  void snapshot()
  const timer = setInterval(() => {
    void sweep()
    void snapshot()
  }, 60 * MINUTE)
  timer.unref()

  /** Bytes im Speicher: angekommene Uploads und Antworten, die der Empfänger noch nicht abgeholt hat. */
  let flying = 0

  /** Inhalt der Anfrage; `tooLarge` oder `busy` (gerade zu viel gleichzeitig). */
  async function readBody(req: IncomingMessage, max: number): Promise<Buffer | 'tooLarge' | 'busy'> {
    if (Number(req.headers['content-length'] ?? 0) > max) return 'tooLarge'
    const parts: Buffer[] = []
    let size = 0
    try {
      for await (const part of req as AsyncIterable<Buffer>) {
        size += part.length
        flying += part.length
        if (size > max) return 'tooLarge'
        if (flying > maxInFlight) return 'busy'
        parts.push(part)
      }
      return Buffer.concat(parts)
    } finally {
      flying -= size
    }
  }

  const requests = new Limit(requestsPerMinute, MINUTE)
  const creates = new Limit(createsPerDay, DAY)
  const reports = new Limit(REPORTS_PER_DAY, DAY)

  interface Answer {
    status: number
    version?: number
    body?: Uint8Array
    /** `Content-Type`; ohne Angabe sind es Bytes. */
    type?: string
    /** Öffentlich und für alle gleich: darf zwischengespeichert werden (Sekunden). */
    cache?: number
  }

  /** Zähler für alle: was die Website als Diagramme zeigt. */
  function publicAnswer(req: IncomingMessage): Answer {
    if (!showStats) return { status: 404 }
    if (req.method !== 'GET') return { status: 405 }
    const rows = allStats.all() as { week: string; name: string; value: string; n: number }[]
    const body = JSON.stringify({ minimum: PUBLIC_MIN, weeks: publicStats(rows, weekOf(now())) })
    return { status: 200, body: Buffer.from(body), type: 'application/json; charset=utf-8', cache: 600 }
  }

  const sizeOf = (box: string): number => Number((boxSum.get(box) as { total: number }).total)

  function listOf(method: string | undefined, box: string): Answer {
    if (method !== 'GET') return { status: 405 }
    const ids = (listBlobs.all(box) as { id: string }[]).map((x) => x.id)
    return { status: 200, body: Buffer.from(JSON.stringify(ids)) }
  }

  /** Blöcke ändern sich nie: ihre Kennung folgt aus dem Inhalt, derselbe noch einmal ist nur eine Bestätigung. */
  function handleBlob(method: string | undefined, box: string, id: string, body: Buffer): Answer {
    if (method === 'GET') {
      const bytes = (blobSize.get(box, id) as { size: number } | undefined)?.size ?? 0
      if (flying + bytes > maxInFlight) return { status: 503 }
      const found = findBlob.get(box, id) as { data: Uint8Array } | undefined
      return found ? { status: 200, body: found.data } : { status: 404 }
    }
    const size = (blobSize.get(box, id) as { size: number } | undefined)?.size
    if (method === 'PUT') {
      if (!body.length) return { status: 400 }
      if (size !== undefined) return { status: 200 }
      // Ein Zehntel bleibt den Briefkästen selbst: Einstellungen und Projekte gehen auch, wenn Sessions alles füllen.
      if (total + body.length > maxTotalBytes * 0.9 || sizeOf(box) + body.length > maxBoxBytes)
        return { status: 507 }
      insertBlob.run(box, id, body.length, body)
      total += body.length
      return { status: 201 }
    }
    if (method === 'DELETE') {
      if (size === undefined) return { status: 404 }
      removeBlob.run(box, id)
      total -= size
      return { status: 204 }
    }
    return { status: 405 }
  }

  async function handleStats(req: IncomingMessage, client: string): Promise<Answer> {
    if (req.method === 'GET') {
      const given = createHash('sha256')
        .update(req.headers.authorization ?? '')
        .digest()
      const wanted = createHash('sha256').update(`Bearer ${statsToken}`).digest()
      if (!statsToken || !timingSafeEqual(given, wanted)) return { status: 404 }
      return { status: 200, body: Buffer.from(JSON.stringify(allStats.all())) }
    }
    if (req.method !== 'POST') return { status: 405 }
    if (!reports.take(client, now())) return { status: 429 }
    const body = await readBody(req, 4096)
    if (typeof body === 'string') return { status: body === 'busy' ? 503 : 413 }
    const values = statValues(body)
    if (!values) return { status: 400 }
    // Das Land nennt nie der Bericht selbst: es kommt aus der Adresse und nur es wird gezählt.
    const header = countryHeader && trustProxy ? req.headers[countryHeader.toLowerCase()] : undefined
    const country = typeof header === 'string' ? header.toUpperCase() : countryOf?.(clientIp(req, trustProxy))
    if (country && COUNTRY.test(country) && country !== 'XX') values.push(['country', country])
    const week = weekOf(now())
    let left = MAX_VALUES - Number((distinct.get(week) as { n: number }).n)
    for (const [name, value] of values) {
      if (!known.get(week, name, value) && (left -= 1) < 0) continue
      count.run(week, name, value)
    }
    return { status: 204 }
  }

  async function handle(req: IncomingMessage): Promise<Answer> {
    if (req.url === '/health') return { status: 200 }
    const client = clientKey(req, trustProxy)
    if (!requests.take(client, now())) return { status: 429 }

    if (req.url === '/v1/stats') return handleStats(req, client)
    if (req.url === '/v1/stats/public') return publicAnswer(req)

    const path = /^\/v1\/box\/([a-f0-9]{32})(\/blobs|\/blob\/([a-f0-9]{32}))?$/.exec(req.url ?? '')
    if (!path) return { status: 404 }
    const [, id, sub, blob] = path
    const token = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(req.headers.authorization ?? '')?.[1]
    if (!token) return { status: 401 }
    const auth = createHash('sha256').update(token).digest()

    const lookup = (): Box | undefined => find.get(id) as Box | undefined
    const alive = (b: Box | undefined): Box | undefined =>
      b && b.seen >= now() - keepDays * DAY ? b : undefined
    // Falsches Zugriffswort sieht aus wie „gibt es nicht“.
    const denied = (b: Box | undefined): boolean => !!b && !timingSafeEqual(b.auth, auth)
    // Vor dem Inhalt prüfen: wer keinen Briefkasten hat, soll hier nichts abladen können.
    const before = alive(lookup())
    if (denied(before) || (sub && !before)) return { status: 404 }

    const body = req.method === 'PUT' ? await readBody(req, sub ? maxBlobBytes : maxBytes) : Buffer.alloc(0)
    if (typeof body === 'string') return { status: body === 'busy' ? 503 : 413 }

    // Ab hier ohne `await`: Prüfen und Schreiben sind damit ein Schritt.
    const box = lookup()
    const live = alive(box)
    if (denied(live)) return { status: 404 }

    if (sub) {
      if (!live) return { status: 404 }
      if (now() - live.seen > DAY) touch.run(now(), id)
      return blob ? handleBlob(req.method, id, blob, body) : listOf(req.method, id)
    }

    if (req.method === 'GET') {
      if (!live) return { status: 404 }
      if (now() - live.seen > DAY) touch.run(now(), id)
      return req.headers['if-none-match'] === `"${live.version}"`
        ? { status: 304, version: live.version }
        : { status: 200, version: live.version, body: live.data }
    }

    if (req.method === 'PUT') {
      if (!body.length) return { status: 400 }
      const match = req.headers['if-match']
      // Nie blind überschreiben: entweder auf dem gelesenen Stand aufbauen oder ausdrücklich neu anlegen.
      if (!match && req.headers['if-none-match'] !== '*') return { status: 428 }
      if (match ? match !== `"${live?.version}"` : live) return { status: 412, version: live?.version }
      const grow = body.length - (box?.data.length ?? 0)
      if (grow > 0 && total + grow > maxTotalBytes) return { status: 507 }
      if (live) update.run(body, now(), id)
      else {
        if (!creates.take(client, now())) return { status: 429 }
        total -= box ? sizeOf(id) : 0
        remove.run(id)
        insert.run(id, auth, body, now())
      }
      total += grow
      return { status: live ? 200 : 201, version: (live?.version ?? 0) + 1 }
    }

    if (req.method === 'DELETE') {
      if (!live) return { status: 404 }
      total -= live.data.length + sizeOf(id)
      remove.run(id)
      return { status: 204 }
    }
    return { status: 405 }
  }

  /** Laufende Anfragen je Anschluss. */
  const open = new Map<string, number>()
  const server = createServer((req, res) => {
    const client = clientKey(req, trustProxy)
    const mine = (open.get(client) ?? 0) + 1
    open.set(client, mine)
    let held = 0
    res.once('close', () => {
      flying -= held
      const left = (open.get(client) ?? 1) - 1
      if (left) open.set(client, left)
      else open.delete(client)
    })
    void (mine > maxParallel ? Promise.resolve<Answer>({ status: 503 }) : handle(req))
      .catch((e: unknown): Answer => {
        if (!req.destroyed) console.error('request failed:', e instanceof Error ? e.message : e)
        return { status: 500 }
      })
      .then(({ status, version, body, type, cache }) => {
        if (res.destroyed) return
        res.setHeader('Cache-Control', cache && status === 200 ? `public, max-age=${cache}` : 'no-store')
        // Die öffentlichen Zahlen ruft die Website von ihrer eigenen Adresse aus ab.
        if (type) res.setHeader('Access-Control-Allow-Origin', '*')
        res.setHeader('X-Content-Type-Options', 'nosniff')
        // Daran erkennt die App, dass wirklich der Dienst antwortet und keine Fehlerseite dazwischen.
        res.setHeader('X-Stellwerk-Sync', '1')
        if (version) res.setHeader('ETag', `"${version}"`)
        if (status === 429 || status === 503) res.setHeader('Retry-After', '60')
        // Nicht gelesener Rest (zu groß, abgewiesen): Verbindung schließen statt ihn abzuwarten.
        if (!req.complete) res.setHeader('Connection', 'close')
        if (body) res.setHeader('Content-Type', type ?? 'application/octet-stream')
        // Zählt mit, bis die Antwort ganz abgeholt ist.
        held = body?.length ?? 0
        flying += held
        res.writeHead(status).end(body)
      })
  })
  server.headersTimeout = 10_000
  server.requestTimeout = 120_000
  // Wer nichts mehr schickt oder abholt, fliegt raus.
  server.setTimeout(30_000)
  server.maxConnections = 1000
  server.on('close', () => {
    clearInterval(timer)
    db.close()
  })
  return server
}

if (import.meta.main) {
  const env = process.env
  const number = (name: string): number | undefined => {
    if (!env[name]) return undefined
    const n = Number(env[name])
    if (!Number.isFinite(n) || n <= 0) throw new Error(`${name} must be a positive number`)
    return n
  }
  const megabytes = number('MAX_TOTAL_MB')
  const boxMegabytes = number('MAX_BOX_MB')
  const dir = env.DATA_DIR ?? './data'
  mkdirSync(dir, { recursive: true })
  const countries = env.COUNTRY_DB ? await loadCountries(env.COUNTRY_DB) : undefined
  const server = createSyncServer({
    file: join(dir, 'boxes.db'),
    countryOf: countries,
    countryHeader: env.COUNTRY_HEADER || undefined,
    maxTotalBytes: megabytes && megabytes * 1024 * 1024,
    maxBoxBytes: boxMegabytes && boxMegabytes * 1024 * 1024,
    keepDays: number('KEEP_DAYS'),
    keepBlobDays: number('KEEP_BLOB_DAYS'),
    requestsPerMinute: number('REQUESTS_PER_MINUTE'),
    createsPerDay: number('CREATES_PER_DAY'),
    trustProxy: env.TRUST_PROXY === '1',
    statsToken: env.STATS_TOKEN || undefined,
    publicStats: env.PUBLIC_STATS === '1',
    backupDir: env.BACKUP_DIR || undefined,
    backupKeep: number('BACKUP_KEEP'),
  })
  const port = number('PORT') ?? 8787
  server.listen(port, () => console.log(`stellwerk sync on port ${port}`))
  for (const signal of ['SIGINT', 'SIGTERM'] as const)
    process.on(signal, () => {
      server.close()
      server.closeIdleConnections()
    })
}
