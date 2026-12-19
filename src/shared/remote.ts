// Geräte im lokalen Netz: Tabs eines anderen stellwerk lesen, fernsteuern, übernehmen (`main/remote/`).
// Das Protokoll steht in `docs/remote-protocol.md` – Server-Weg und iOS-App sprechen später dasselbe.

export const REMOTE_PROTOCOL = 1
/** Bonjour-Dienst `_stellwerk._tcp`. */
export const REMOTE_SERVICE = 'stellwerk'

const ID_RE = /^[a-f0-9]{32}$/
const TAB_RE = /^[A-Za-z0-9-]{1,64}$/

export const isDeviceId = (v: unknown): v is string => typeof v === 'string' && ID_RE.test(v)
export const isTabId = (v: unknown): v is string => typeof v === 'string' && TAB_RE.test(v)

/** Kennung eines Tabs auf einem anderen Gerät; läuft durch dieselben Wege wie ein eigenes Terminal. */
export const remoteId = (deviceId: string, tabId: string): string => `remote:${deviceId}:${tabId}`
export const isRemoteId = (id: string): boolean => id.startsWith('remote:')
export function parseRemoteId(id: string): { deviceId: string; tabId: string } | null {
  const m = /^remote:([a-f0-9]{32}):([A-Za-z0-9-]{1,64})$/.exec(id)
  return m ? { deviceId: m[1], tabId: m[2] } : null
}

/** Gekoppeltes Gerät. `key` ist sein öffentlicher Schlüssel (base64) – kein Geheimnis. */
export interface RemotePeer {
  id: string
  name: string
  key: string
  addedAt: number
}

/** Im Store; der eigene geheime Schlüssel liegt verschlüsselt daneben (`secret`). */
export interface RemoteSettings {
  enabled: boolean
  deviceId: string
  /** '' = Name des Rechners. */
  deviceName: string
  peers: RemotePeer[]
  /** Eigener geheimer Schlüssel, über den Schlüsselbund verschlüsselt (base64); null = noch keiner. */
  secret: string | null
}

export const MAX_DEVICE_NAME = 60
export const cleanDeviceName = (v: unknown): string =>
  typeof v === 'string'
    ? v
        // Steuer- und unsichtbare Zeichen (Schreibrichtung, Nullbreite): der Name steht in Rückfragen.
        .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, MAX_DEVICE_NAME)
    : ''

export function normalizeRemote(raw: unknown): RemoteSettings {
  const r = typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : {}
  const peers: RemotePeer[] = []
  if (Array.isArray(r.peers))
    for (const p of r.peers as unknown[]) {
      if (typeof p !== 'object' || p === null) continue
      const { id, name, key, addedAt } = p as Record<string, unknown>
      if (!isDeviceId(id) || !isKey(key) || peers.some((x) => x.id === id)) continue
      peers.push({
        id,
        name: cleanDeviceName(name) || id.slice(0, 8),
        key,
        addedAt: typeof addedAt === 'number' ? addedAt : 0,
      })
    }
  return {
    enabled: r.enabled === true,
    deviceId: isDeviceId(r.deviceId) ? r.deviceId : '',
    deviceName: cleanDeviceName(r.deviceName),
    peers,
    secret: typeof r.secret === 'string' && r.secret ? r.secret : null,
  }
}

/** Kennung einer Claude-Session (UUID). Streng, weil sie vom anderen Gerät kommt und in einem Befehl landet. */
export const isSessionId = (v: unknown): v is string =>
  typeof v === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(v)

/** 32 Bytes in base64. */
export const isKey = (v: unknown): v is string => typeof v === 'string' && /^[A-Za-z0-9+/]{43}=$/.test(v)

export type RemoteMode = 'read' | 'control'
export const isRemoteMode = (v: unknown): v is RemoteMode => v === 'read' || v === 'control'

export interface TermSize {
  cols: number
  rows: number
}

export function cleanSize(cols: unknown, rows: unknown): TermSize | null {
  if (typeof cols !== 'number' || typeof rows !== 'number') return null
  const c = Math.floor(cols)
  const r = Math.floor(rows)
  return c >= 2 && c <= 1000 && r >= 2 && r <= 500 ? { cols: c, rows: r } : null
}

/** Tab, wie ihn ein Gerät den gekoppelten Geräten meldet. */
export interface WireTab {
  id: string
  name: string
  /** Name des Projekts (Gruppe); null = ohne Gruppe. */
  project: string | null
  /** Schlüssel des Repos (`host/pfad` von `origin`) – darüber finden sich Projekte auf zwei Geräten. */
  repo: string | null
  /** Ordnername des Arbeitsordners. */
  folder: string
  branch: string | null
  /** `claude`, `none`, … */
  tool: string
  claudeStatus: string | null
  /** Claude-Session des Tabs (zum Übernehmen); null = keine. */
  sessionId: string | null
}

const text = (v: unknown, max: number): string =>
  typeof v === 'string' ? v.replace(/\p{Cc}/gu, ' ').slice(0, max) : ''
const textOrNull = (v: unknown, max: number): string | null => text(v, max) || null

export const MAX_WIRE_TABS = 200

/** Tabs aus einer Nachricht: alles Unbekannte fällt weg, Texte sind begrenzt und ohne Steuerzeichen. */
export function cleanWireTabs(raw: unknown): WireTab[] {
  if (!Array.isArray(raw)) return []
  const out: WireTab[] = []
  for (const t of raw as unknown[]) {
    if (typeof t !== 'object' || t === null) continue
    const o = t as Record<string, unknown>
    if (!isTabId(o.id) || out.some((x) => x.id === o.id)) continue
    out.push({
      id: o.id,
      name: text(o.name, 200) || '–',
      project: textOrNull(o.project, 200),
      repo: textOrNull(o.repo, 300),
      folder: text(o.folder, 200),
      branch: textOrNull(o.branch, 200),
      tool: text(o.tool, 40) || 'none',
      claudeStatus: textOrNull(o.claudeStatus, 40),
      sessionId: isSessionId(o.sessionId) ? o.sessionId : null,
    })
    if (out.length >= MAX_WIRE_TABS) break
  }
  return out
}

/** Schlüssel eines Repos aus Host und Pfad der Remote-Adresse; Groß-/Kleinschreibung zählt nicht. */
export const repoKey = (host: string, path: string): string => `${host}/${path}`.toLowerCase()

// ---------- Zustand für die Oberfläche ----------

export type DeviceStatus = 'offline' | 'connecting' | 'online'

export interface RemoteDevice {
  id: string
  name: string
  paired: boolean
  status: DeviceStatus
  /** Im Netz gefunden (Bonjour) oder von Hand verbunden. */
  visible: boolean
}

/** Tab eines anderen Geräts. */
export interface RemoteTab extends WireTab {
  /** `remote:<gerät>:<tab>`. */
  remoteId: string
  deviceId: string
  deviceName: string
  /** Eigenes Projekt mit demselben Repo; null = keins. */
  groupId: string | null
}

/** Jemand schaut auf einen eigenen Tab oder steuert ihn. */
export interface RemoteWatcher {
  tabId: string
  deviceId: string
  deviceName: string
  mode: RemoteMode
}

/** Ein entfernter Tab, den dieses Gerät gerade offen hat. */
export interface RemoteSession {
  remoteId: string
  mode: RemoteMode
  /** Größe des Terminals am Ursprung (beim Lesen gilt sie auch hier). */
  size: TermSize | null
  /** Vom Ursprungsgerät getrennt oder Tab geschlossen. */
  ended: boolean
}

export interface PairingInfo {
  deviceId: string
  deviceName: string
  /** Sechs Ziffern, auf beiden Geräten gleich. */
  code: string
  /** Dieses Gerät hat bestätigt und wartet auf das andere. */
  confirmed: boolean
}

export interface RemoteState {
  enabled: boolean
  deviceId: string
  deviceName: string
  /** Port, auf dem dieses Gerät lauscht; null = aus. */
  port: number | null
  /** Eigene Adressen im lokalen Netz (zum Verbinden von Hand). */
  addresses: string[]
  devices: RemoteDevice[]
  tabs: RemoteTab[]
  watchers: RemoteWatcher[]
  sessions: RemoteSession[]
  pairing: PairingInfo | null
  /** Letzter Fehler (Text für die Oberfläche); null = keiner. */
  error: string | null
}

export const EMPTY_REMOTE: RemoteState = {
  enabled: false,
  deviceId: '',
  deviceName: '',
  port: null,
  addresses: [],
  devices: [],
  tabs: [],
  watchers: [],
  sessions: [],
  pairing: null,
  error: null,
}

// ---------- Übernehmen ----------

/** Warum der Code-Stand nicht automatisch mitkommen kann. */
export type CodeBlock =
  | 'dirtyHere'
  | 'busyHere'
  | 'notAhead'
  | 'detached'
  | 'tooLarge'
  | 'special'
  | 'conflict'
  | 'noRepo'
  | 'busyThere'
  /** Commits bzw. Branch sind angekommen, die offenen Änderungen nicht vollständig. */
  | 'partial'
  | 'failed'

const CODE_BLOCKS: readonly string[] = [
  'dirtyHere',
  'busyHere',
  'notAhead',
  'detached',
  'tooLarge',
  'special',
  'conflict',
  'noRepo',
  'busyThere',
  'partial',
  'failed',
]
export const isCodeBlock = (v: unknown): v is CodeBlock => typeof v === 'string' && CODE_BLOCKS.includes(v)

/** Was vor dem Übernehmen über beide Seiten bekannt ist (für die Rückfrage). */
export type TakeOverPlan =
  | {
      ok: true
      device: string
      project: string
      name: string
      there: { branch: string | null; head: string | null; changes: number }
      here: { branch: string | null; head: string | null }
      /** `needed: false` = beide stehen schon gleich, es gibt nichts mitzunehmen. */
      code: { ok: true; needed: boolean } | { ok: false; reason: CodeBlock }
    }
  | { ok: false; error: string }

export type TakeOverResult =
  { ok: true; tabId: string; codeError: CodeBlock | null } | { ok: false; error: string }

// ---------- Netz ----------

/** Adresse im lokalen Netz (privat, link-local, loopback)? Nur solche Gegenstellen nimmt der Dienst an. */
export function isLocalAddress(address: string): boolean {
  let a = address.trim().toLowerCase()
  if (a.startsWith('[') && a.endsWith(']')) a = a.slice(1, -1)
  a = a.replace(/%.*$/, '') // Zonenangabe
  if (a.startsWith('::ffff:')) a = a.slice(7)
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(a)
  if (v4) {
    const [p, q] = [Number(v4[1]), Number(v4[2])]
    // Führende Nullen liest ein URL-Parser oktal (`010.1.1.1` = 8.1.1.1).
    if (v4.slice(1).some((x) => Number(x) > 255 || (x.length > 1 && x.startsWith('0')))) return false
    return (
      p === 10 ||
      p === 127 ||
      (p === 172 && q >= 16 && q <= 31) ||
      (p === 192 && q === 168) ||
      (p === 169 && q === 254)
    )
  }
  if (!a.includes(':')) return false
  if (a === '::1') return true
  return /^fe[89ab][0-9a-f]:/.test(a) || /^f[cd][0-9a-f]{2}:/.test(a)
}

/** Eingabe `host:port` bzw. `[v6]:port`; null = keine brauchbare Adresse im lokalen Netz. */
export function parseAddress(input: string): { host: string; port: number } | null {
  const m = /^\s*(\[[0-9a-fA-F:%.]+\]|[0-9.]+)\s*:\s*(\d{1,5})\s*$/.exec(input)
  if (!m) return null
  const port = Number(m[2])
  const host = m[1].replace(/^\[|\]$/g, '')
  return port >= 1 && port <= 65535 && isLocalAddress(host) ? { host, port } : null
}
