// Sync über den Briefkasten (`services/sync`): alle Projekte, Einstellungen und – beim aktiven Gerät – Tabs und
// Claude-Sessions, verschlüsselt mit einem gemeinsamen Schlüssel. Protokoll: `docs/sync-protocol.md`.

/** Voreingestellter Dienst; jeder kann einen eigenen betreiben. */
export const DEFAULT_SYNC_SERVER = 'https://sync.stellwerkide.app'

/** Im Store; der gemeinsame Schlüssel liegt über den Schlüsselbund verschlüsselt daneben. */
export interface SyncSettings {
  server: string
  /** Nur für den Sync vergeben, hat nichts mit der Kennung im WLAN zu tun. */
  deviceId: string
  /** Verschlüsselter Schlüssel (base64); null = Sync ist aus. */
  secret: string | null
}

const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

export function normalizeSync(raw: unknown): SyncSettings {
  const r = isObj(raw) ? raw : {}
  return {
    server: cleanServer(r.server) ?? DEFAULT_SYNC_SERVER,
    deviceId: typeof r.deviceId === 'string' && /^[\w-]{8,64}$/.test(r.deviceId) ? r.deviceId : '',
    secret: typeof r.secret === 'string' && r.secret ? r.secret : null,
  }
}

/** Adresse des Dienstes ohne Schrägstrich am Ende. Unverschlüsselt nur auf dem eigenen Rechner. */
export function cleanServer(v: unknown): string | null {
  if (typeof v !== 'string' || v.length > 300) return null
  try {
    const u = new URL(v.trim())
    const local = u.hostname === 'localhost' || u.hostname === '127.0.0.1'
    if (u.protocol !== 'https:' && !(u.protocol === 'http:' && local)) return null
    if (u.username || u.password || u.search || u.hash) return null
    return `${u.origin}${u.pathname}`.replace(/\/+$/, '')
  } catch {
    return null
  }
}

/**
 * Einstellungen, die der Renderer im localStorage hält und die mitkommen. Fenstermaße und offene Dateien bleiben
 * beim Gerät.
 */
export const SYNC_LOCAL_KEYS = [
  'stellwerk.editor.settings',
  'stellwerk.fontSize',
  'stellwerk.hiddenEntries',
  'stellwerk.git.view',
  'stellwerk.git.inline',
] as const
export type SyncLocalKey = (typeof SYNC_LOCAL_KEYS)[number]
export type SyncLocal = Partial<Record<SyncLocalKey, string>>

export function cleanLocal(raw: unknown): SyncLocal {
  const out: SyncLocal = {}
  if (!isObj(raw)) return out
  for (const k of SYNC_LOCAL_KEYS) {
    const v = raw[k]
    if (typeof v === 'string' && v.length <= 20_000) out[k] = v
  }
  return out
}

/** Projekt, dessen Ordner dieses Gerät nicht gefunden hat. */
export interface SyncMissing {
  id: string
  name: string
  /** Ordner auf dem Gerät, das es angelegt hat (`~/…`). */
  path: string
  /** `host/pfad` des Repos. */
  repo: string | null
}

/** `starting` = erster Abgleich läuft noch. */
export type SyncStatus = 'off' | 'starting' | 'ok' | 'offline' | 'error'

export interface SyncState {
  status: SyncStatus
  server: string
  /** Text zu `offline`/`error` oder zur letzten fehlgeschlagenen Aktion. */
  error: string | null
  /** Zeitpunkt des letzten geglückten Abgleichs. */
  at: number | null
  /** Gerät, auf dem gerade gearbeitet wird; null = noch keins. */
  active: { name: string; here: boolean } | null
  missing: SyncMissing[]
  /** Sessions werden gerade hochgeladen oder übernommen. */
  busy: 'upload' | 'take' | null
  /** Sessions, die zu groß für den Dienst sind oder keinen Platz mehr hatten. */
  skipped: number
}

export const EMPTY_SYNC: SyncState = {
  status: 'off',
  server: DEFAULT_SYNC_SERVER,
  error: null,
  at: null,
  active: null,
  missing: [],
  busy: null,
  skipped: 0,
}

export type SyncResult = { ok: true } | { ok: false; error: string }
/** Ergebnis von „Hier weitermachen“. */
export type SyncTakeResult = { ok: true; tabs: number; kept: number } | { ok: false; error: string }
