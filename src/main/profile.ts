import { cpSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { normalizeSync } from '@shared/sync'
import { normalizeStore, type StoreData } from './store'

// Die installierte App und der Dev-Modus laufen nebeneinander. Jede Instanz hat eigene App-Daten,
// Claudes `settings.json` ändert nur die installierte.

const APP_DIR = 'stellwerk'
const DEV_DIR = 'stellwerk-dev'
/** App-Daten aus der Zeit, als die App noch „pitstop“ hieß: neuer Ordner ← alter Ordner. */
const LEGACY_DIRS: Record<string, string> = { [APP_DIR]: 'pitstop', [DEV_DIR]: 'pitstop-dev' }
export const STATE_NAME = 'state.json'
export const TIME_DIR_NAME = 'time'

export interface Profile {
  /** App-Daten dieser Instanz. */
  userData: string
  /** App-Daten, zu denen die Einträge in Claudes `settings.json` gehören. */
  claudeData: string
  /** Darf diese Instanz Statusline und Hook in Claudes `settings.json` ein- und austragen? */
  ownsClaudeSettings: boolean
  /** Vor dem Start aus diesen App-Daten übernehmen (`pnpm dev:sync`); null = nicht. */
  syncFrom: string | null
}

export function resolveProfile(
  appData: string,
  isPackaged: boolean,
  env: Record<string, string | undefined>,
): Profile {
  const stable = join(appData, APP_DIR)
  const userData = env.STELLWERK_USER_DATA || (isPackaged ? stable : join(appData, DEV_DIR))
  // Testinstanz mit eigenen App-Daten und eigenem Claude-Ordner: dort darf auch Dev eintragen.
  const isolated = Boolean(env.STELLWERK_USER_DATA && env.CLAUDE_CONFIG_DIR)
  const ownsClaudeSettings = isPackaged || isolated
  const sync = !isPackaged && env.STELLWERK_DEV_SYNC === '1' && resolve(userData) !== resolve(stable)
  return {
    userData,
    claudeData: ownsClaudeSettings ? userData : stable,
    ownsClaudeSettings,
    syncFrom: sync ? stable : null,
  }
}

/**
 * Stand der installierten App für den Dev-Modus: gleiche Gruppen, Tabs und Zeiten, aber ohne die offenen
 * Claude-Sessions (sonst liefen sie doppelt) und ohne Zusammenfassungen (sonst bezahlt man sie doppelt).
 */
export function devSeed(raw: unknown): StoreData {
  const data = normalizeStore(raw)
  for (const t of data.tabs) t.sessionId = null
  data.timeSummaries = false
  // Sonst schrieben beide Instanzen als dasselbe Gerät in denselben Briefkasten.
  data.sync = normalizeSync(null)
  // Installierte Plugins liegen in den App-Daten der anderen Instanz.
  for (const [id, p] of Object.entries(data.plugins)) if (p.source === 'github') delete data.plugins[id]
  return data
}

/** Ersetzt die App-Daten in `to` durch den Stand aus `from`, der nur gelesen wird. false = dort liegt keiner. */
export function syncProfile(from: string, to: string): boolean {
  let raw: unknown
  try {
    raw = JSON.parse(readFileSync(join(from, STATE_NAME), 'utf8'))
  } catch {
    return false
  }
  mkdirSync(to, { recursive: true })
  writeFileSync(join(to, STATE_NAME), JSON.stringify(devSeed(raw), null, 2))
  const time = join(to, TIME_DIR_NAME)
  rmSync(time, { recursive: true, force: true })
  if (existsSync(join(from, TIME_DIR_NAME))) cpSync(join(from, TIME_DIR_NAME), time, { recursive: true })
  return true
}

/**
 * Übernimmt beim ersten Start nach der Umbenennung die App-Daten von „pitstop“ (Ordner wird verschoben,
 * Local Storage, Zeiten und Statusline-Sicherung inklusive). Nur für die Standardordner und nur, solange der
 * neue noch nicht existiert. Gibt den übernommenen Ordner zurück, sonst null.
 */
export function migrateLegacyData(appData: string, userData: string): string | null {
  if (dirname(resolve(userData)) !== resolve(appData)) return null
  const legacyName = LEGACY_DIRS[basename(resolve(userData))]
  if (!legacyName) return null
  const legacy = join(appData, legacyName)
  if (existsSync(userData) || !existsSync(legacy)) return null
  try {
    renameSync(legacy, userData)
  } catch {
    cpSync(legacy, userData, { recursive: true })
  }
  return legacy
}
