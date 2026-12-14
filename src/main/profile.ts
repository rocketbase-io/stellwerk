import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { normalizeStore, type StoreData } from './store'

// Die installierte App und der Dev-Modus laufen nebeneinander. Jede Instanz hat eigene App-Daten,
// Claudes `settings.json` ändert nur die installierte.

const APP_DIR = 'pitstop'
const DEV_DIR = 'pitstop-dev'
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
  const userData = env.PITSTOP_USER_DATA || (isPackaged ? stable : join(appData, DEV_DIR))
  // Testinstanz mit eigenen App-Daten und eigenem Claude-Ordner: dort darf auch Dev eintragen.
  const isolated = Boolean(env.PITSTOP_USER_DATA && env.CLAUDE_CONFIG_DIR)
  const ownsClaudeSettings = isPackaged || isolated
  const sync = !isPackaged && env.PITSTOP_DEV_SYNC === '1' && resolve(userData) !== resolve(stable)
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
