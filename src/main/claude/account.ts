import { stat, readFile } from 'node:fs/promises'
import { claudeJson } from './paths'
import { isObj, num, parseJson, str, type Obj } from './util'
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

/** Beobachtet `~/.claude.json` per mtime-Poll (Claude ersetzt die Datei atomar, fs.watch verliert sie dann). */
export class AccountWatcher {
  private mtime = 0
  private timer: NodeJS.Timeout | null = null
  private current: AccountInfo = EMPTY_ACCOUNT

  constructor(private onChange: (info: AccountInfo) => void) {}

  get account(): AccountInfo {
    return this.current
  }

  async start(intervalMs = 5000): Promise<void> {
    await this.check()
    this.timer = setInterval(() => void this.check(), intervalMs)
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer)
  }

  private async check(): Promise<void> {
    try {
      const s = await stat(claudeJson())
      if (s.mtimeMs === this.mtime) return
      this.mtime = s.mtimeMs
      const next = parseAccount(parseJson(await readFile(claudeJson(), 'utf8')))
      if (JSON.stringify(next) !== JSON.stringify(this.current)) {
        this.current = next
        this.onChange(next)
      }
    } catch {
      // Datei fehlt oder wird gerade geschrieben – beim nächsten Mal wieder.
    }
  }
}
