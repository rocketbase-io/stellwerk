import { stat, readFile } from 'node:fs/promises'
import { claudeJson } from './paths'
import { isObj, num, parseJson, str, type Obj } from './util'
import { parseStatusLineLimits, type LiveLimits } from './statusline'
import type { AccountInfo, LimitInfo } from '@shared/types'

export const EMPTY_ACCOUNT: AccountInfo = {
  loggedIn: false,
  displayName: null,
  email: null,
  organizationName: null,
  plan: null,
  fiveHour: null,
  sevenDay: null,
  fetchedAt: null,
}

function parseLimit(v: unknown): LimitInfo | null {
  if (!isObj(v)) return null
  const utilization = num(v.utilization_precise) ?? num(v.utilization)
  const resets = str(v.resets_at)
  const resetsAt = resets ? Date.parse(resets) : NaN
  if (utilization === null && Number.isNaN(resetsAt)) return null
  return { utilization, resetsAt: Number.isNaN(resetsAt) ? null : resetsAt }
}

/** Liest Konto und Limit-Cache aus dem Inhalt von `~/.claude.json`. */
export function parseAccount(data: unknown): AccountInfo {
  if (!isObj(data)) return EMPTY_ACCOUNT
  const oa: Obj = isObj(data.oauthAccount) ? data.oauthAccount : {}
  const cache: Obj = isObj(data.cachedUsageUtilization) ? data.cachedUsageUtilization : {}
  const util: Obj = isObj(cache.utilization) ? cache.utilization : {}
  // Limits nur übernehmen, wenn sie zum angemeldeten Konto gehören.
  const sameAccount = !str(cache.accountUuid) || !str(oa.accountUuid) || cache.accountUuid === oa.accountUuid
  return {
    loggedIn: Boolean(str(oa.emailAddress) ?? str(oa.accountUuid)),
    displayName: str(oa.displayName) ?? str(oa.fullName),
    email: str(oa.emailAddress),
    organizationName: str(oa.organizationName),
    plan: str(oa.organizationType) ?? str(oa.billingType),
    fiveHour: sameAccount ? parseLimit(util.five_hour) : null,
    sevenDay: sameAccount ? parseLimit(util.seven_day) : null,
    fetchedAt: sameAccount ? num(cache.fetchedAtMs) : null,
  }
}

/** Neuere Limits aus der Statusline gewinnen gegen den Cache in `~/.claude.json`. */
export function mergeLiveLimits(
  base: AccountInfo,
  live: LiveLimits | null,
  liveAt: number | null,
): AccountInfo {
  if (!live || liveAt === null || !base.loggedIn) return base
  if (base.fetchedAt !== null && base.fetchedAt >= liveAt) return base
  return { ...base, fiveHour: live.fiveHour, sevenDay: live.sevenDay, fetchedAt: liveAt }
}

/**
 * Beobachtet `~/.claude.json` und die Statusline-Daten per mtime-Poll
 * (Claude ersetzt die Datei atomar, fs.watch verliert sie dann).
 */
export class AccountWatcher {
  private mtime = 0
  private liveMtime = 0
  private timer: NodeJS.Timeout | null = null
  private base: AccountInfo = EMPTY_ACCOUNT
  private live: LiveLimits | null = null
  private current: AccountInfo = EMPTY_ACCOUNT

  /** @param liveFile Datei, in die das Statusline-Skript schreibt (null = nicht nutzen). */
  constructor(
    private onChange: (info: AccountInfo) => void,
    public liveFile: string | null = null,
  ) {}

  get account(): AccountInfo {
    return this.current
  }

  async start(intervalMs = 2000): Promise<void> {
    await this.check()
    this.timer = setInterval(() => void this.check(), intervalMs)
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer)
  }

  async check(): Promise<void> {
    await Promise.all([this.readBase(), this.readLive()])
    const next = mergeLiveLimits(this.base, this.live, this.live ? this.liveMtime : null)
    if (JSON.stringify(next) !== JSON.stringify(this.current)) {
      this.current = next
      this.onChange(next)
    }
  }

  private async readBase(): Promise<void> {
    try {
      const s = await stat(claudeJson())
      if (s.mtimeMs === this.mtime) return
      this.mtime = s.mtimeMs
      this.base = parseAccount(parseJson(await readFile(claudeJson(), 'utf8')))
    } catch {
      // Datei fehlt oder wird gerade geschrieben – beim nächsten Mal wieder.
    }
  }

  private async readLive(): Promise<void> {
    if (!this.liveFile) {
      this.live = null
      return
    }
    try {
      const s = await stat(this.liveFile)
      if (s.mtimeMs === this.liveMtime) return
      const live = parseStatusLineLimits(parseJson(await readFile(this.liveFile, 'utf8')))
      // Aufrufe ohne `rate_limits` (z. B. vor der ersten Antwort) ändern nichts am letzten Stand.
      if (live) {
        this.live = live
        this.liveMtime = s.mtimeMs
      }
    } catch {
      // noch keine Daten
    }
  }
}
