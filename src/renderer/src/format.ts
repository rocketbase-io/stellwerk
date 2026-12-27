import type { AccountInfo, ResumeEntry, TabState } from '@shared/types'
import { folderName } from '@shared/names'
import { t } from '@shared/i18n'
import { isWinPath, pathParts, relativeTo, sepOf } from '@shared/paths'

export { folderName, tabName } from '@shared/names'

const SHELLS = new Set([
  'zsh',
  '-zsh',
  'bash',
  '-bash',
  'fish',
  'sh',
  'login',
  'powershell',
  'pwsh',
  'cmd',
  '',
])
/** Ruhige Shell ohne laufendes Programm. Unter Windows heißen die Programme `powershell.exe`, `PWSH.EXE` … */
export const isShell = (process: string): boolean => SHELLS.has(process.toLowerCase().replace(/\.exe$/, ''))

/** Pfad mit ~ und gekürzten Zwischenordnern: `~/w/r/rcktbs-content`, unter Windows `~\w\r\name` bzw. `C:\d\p\name`. */
export function shortPath(cwd: string, home: string): string {
  const sep = sepOf(cwd)
  const rel = home ? relativeTo(home, cwd) : null
  // Erster Teil bleibt ganz: `~`, das Laufwerk, der Server – oder nichts (Wurzel `/`).
  const parts =
    rel !== null ? ['~', ...pathParts(rel)] : isWinPath(cwd) ? pathParts(cwd) : ['', ...pathParts(cwd)]
  if (parts.length <= 3) return rel !== null ? parts.join(sep) : cwd
  const lead = rel === null && cwd.startsWith('\\\\') ? '\\\\' : ''
  return (
    lead +
    [parts[0], ...parts.slice(1, -1).map((s) => (s[0] === '.' ? s.slice(0, 2) : s[0])), parts.at(-1)].join(
      sep,
    )
  )
}

export function resumeName(r: ResumeEntry, home: string): string {
  return r.name ?? r.title ?? folderName(r.cwd, home)
}

export function formatTokens(n: number): string {
  if (n < 1000) return `${n}`
  if (n < 1_000_000) return `${(n / 1000).toFixed(n < 10_000 ? 1 : 0)}k`
  return `${(n / 1_000_000).toFixed(n < 10_000_000 ? 2 : 1)}M`
}

export function relativeTime(ms: number, now = Date.now()): string {
  const diff = Math.max(0, now - ms)
  const min = Math.round(diff / 60_000)
  if (min < 1) return t('common:time.justNow')
  if (min < 60) return t('common:time.minutesAgo', { count: min })
  const h = Math.round(min / 60)
  if (h < 24) return t('common:time.hoursAgo', { count: h })
  const d = Math.round(h / 24)
  return d === 1 ? t('common:time.yesterday') : t('common:time.daysAgo', { count: d })
}

const WEEKDAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'] as const
/** Kurzer Wochentag (`Mo`, `Mon`) in der aktuellen Sprache. */
const weekday = (d: Date): string => t(`common:weekday.${WEEKDAYS[d.getDay()]}`)

export function resetLabel(at: number, now = Date.now()): string {
  const diff = at - now
  if (diff <= 0) return t('common:reset.done')
  const min = Math.ceil(diff / 60_000)
  if (min < 60) return t('common:reset.inMinutes', { min })
  if (min < 24 * 60) return t('common:reset.inHours', { h: Math.floor(min / 60), min: min % 60 })
  const d = new Date(at)
  const hh = String(d.getHours()).padStart(2, '0')
  const mm = String(d.getMinutes()).padStart(2, '0')
  return t('common:reset.at', { day: weekday(d), time: `${hh}:${mm}` })
}

/** Kurz für enge Spalten: `38 min`, `2 h 10`, `Mo 00:59`. */
export function resetShort(at: number, now = Date.now()): string {
  const diff = at - now
  if (diff <= 0) return t('common:reset.now')
  const min = Math.ceil(diff / 60_000)
  if (min < 60) return `${min} min`
  if (min < 24 * 60) return `${Math.floor(min / 60)} h ${String(min % 60).padStart(2, '0')}`
  const d = new Date(at)
  return `${weekday(d)} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

export function planLabel(a: AccountInfo): string | null {
  const map: Record<string, string> = {
    claude_max: 'Max',
    claude_pro: 'Pro',
    claude_team: 'Team',
    claude_enterprise: 'Enterprise',
    claude_free: 'Free',
  }
  if (!a.plan) return null
  return map[a.plan] ?? a.plan.replace(/^claude_/, '').replace(/_/g, ' ')
}

export function blockBar(pct: number, width = 16): string {
  const filled = Math.round((Math.min(100, Math.max(0, pct)) / 100) * width)
  return '█'.repeat(filled) + '░'.repeat(width - filled)
}

export function levelClass(pct: number): 'ok' | 'warn' | 'crit' {
  return pct > 90 ? 'crit' : pct > 70 ? 'warn' : 'ok'
}

export type DotState = 'busy' | 'idle' | 'question' | 'done' | 'pending' | 'running' | 'shell'

export function dotState(t: TabState): DotState {
  if (t.claude) {
    if (t.claude.status === 'busy') return 'busy'
    if (t.claude.status === 'idle') return t.unseen === 'done' ? 'done' : 'idle'
    return 'question'
  }
  if (t.pendingResume) return 'pending'
  if (t.tool !== 'none') return 'running'
  return isShell(t.process) ? 'shell' : 'running'
}

export type Platform = 'darwin' | 'win32' | 'linux'

/** System aus der Kennung des Browsers (Electron nennt dort das echte System). */
export function platformOf(userAgent: string, hint = ''): Platform {
  const s = `${hint} ${userAgent}`
  return /Windows|Win32|Win64/i.test(s) ? 'win32' : /Mac/i.test(s) ? 'darwin' : 'linux'
}

/** System, auf dem die App läuft – für alles, was an die Shell der Tabs geht (`quoteArg`, `pastePath`). */
export const PLATFORM: Platform =
  typeof navigator === 'undefined'
    ? 'linux'
    : platformOf(
        navigator.userAgent ?? '',
        (navigator as Navigator & { userAgentData?: { platform?: string } }).userAgentData?.platform ?? '',
      )
export const IS_MAC = typeof navigator !== 'undefined' && navigator.userAgent.includes('Mac')
export const IS_WIN = PLATFORM === 'win32'

/** Anzeige des Tab-Kürzels: ⌘1 auf macOS, Alt+1 sonst. */
export const tabShortcut = (i: number): string => (i < 9 ? (IS_MAC ? `⌘${i + 1}` : `Alt+${i + 1}`) : '')
