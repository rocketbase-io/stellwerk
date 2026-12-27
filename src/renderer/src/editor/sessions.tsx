// Welche Claude-Session hat welche Datei zuletzt geändert (aus `TabState.edits`) – für Baum und Tabs.
import type { TabState } from '@shared/types'
import { t } from '@shared/i18n'
import { baseName, relativeTo, samePath } from '@shared/paths'

export interface SessionEdit {
  tabId: string
  name: string
  at: number
  /** Farbindex 1–7 (`--viz-n`, Linienfarben), stabil je Tab. */
  color: number
  /** Jünger als 2 Minuten (Punkt pulsiert). */
  fresh: boolean
  /** Jünger als 10 Minuten (Banner nennt die Session). */
  recent: boolean
}

/** Je Datei (relativ) die jüngste Änderung einer Claude-Session der Gruppe. */
export function sessionEdits(tabs: TabState[], root: string, home: string): Map<string, SessionEdit> {
  const out = new Map<string, SessionEdit>()
  const claudeTabs = tabs.filter((t) => t.edits.length)
  const now = Date.now()
  for (const t of claudeTabs) {
    const color = (hash(t.id) % 7) + 1
    const name = t.customName ?? t.claude?.name ?? t.claude?.title ?? folder(t.cwd, home)
    for (const e of t.edits) {
      // Pfade aus dem Transcript sind die des Systems (`C:\proj\src\a.ts`), der Baum trennt mit `/`.
      const rel = relativeTo(root, e.file)
      if (!rel) continue
      const prev = out.get(rel)
      if (!prev || prev.at < e.at)
        out.set(rel, {
          tabId: t.id,
          name,
          at: e.at,
          color,
          fresh: now - e.at < 120_000,
          recent: now - e.at < 600_000,
        })
    }
  }
  return out
}

const hash = (s: string): number => {
  let h = 0
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0
  return Math.abs(h)
}

const folder = (cwd: string, home: string): string => (samePath(cwd, home) ? '~' : baseName(cwd))

export function ago(at: number): string {
  const s = Math.max(0, Math.round((Date.now() - at) / 1000))
  if (s < 60) return t('editor:sessions.justNow')
  const m = Math.round(s / 60)
  if (m < 60) return t('editor:sessions.minutesAgo', { n: m })
  const h = Math.round(m / 60)
  return t('editor:sessions.hoursAgo', { n: h })
}

/** Farbiger Punkt: „von Claude-Session X geändert“. Frische Änderungen (< 2 Min.) pulsieren kurz. */
export function SessionDot({ s }: { s: SessionEdit }): React.JSX.Element {
  return (
    <span
      className={`session-dot ${s.fresh ? 'fresh' : ''}`}
      style={{ background: `var(--viz-${s.color})` }}
      title={t('editor:sessions.dot', {
        name: s.name,
        when: s.recent ? t('editor:sessions.justChanged') : ago(s.at),
      })}
    />
  )
}
