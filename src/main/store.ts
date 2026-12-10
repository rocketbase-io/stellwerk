import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import type { ResumeEntry } from '@shared/types'

export interface StoredTab {
  id: string
  cwd: string
  customName: string | null
  /** Zuletzt im Tab erkannte Claude-Session; wird beim Start fortgesetzt. */
  sessionId: string | null
}

export interface WindowBounds {
  x?: number
  y?: number
  width: number
  height: number
}

export interface StoreData {
  version: 1
  tabs: StoredTab[]
  activeTabId: string | null
  window: WindowBounds | null
  sidebarWidth: number
  /** Benachrichtigungen (Fertig/Nachfrage) anzeigen. */
  notifications: boolean
  /** Limits über eine eigene Claude-Statusline live mitlesen. */
  liveLimits: boolean
  /** Eigene Namen für Claude-Sessions (Quelle der Wahrheit für pitstop). */
  sessionNames: Record<string, string>
  history: ResumeEntry[]
}

export const DEFAULT_STORE: StoreData = {
  version: 1,
  tabs: [],
  activeTabId: null,
  window: null,
  sidebarWidth: 260,
  notifications: true,
  liveLimits: true,
  sessionNames: {},
  history: [],
}

const s = (v: unknown): string | null => (typeof v === 'string' && v ? v : null)
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null

/** Prüft gespeicherte Daten und ersetzt Unbrauchbares durch Standardwerte. */
export function normalizeStore(raw: unknown): StoreData {
  if (!isObj(raw)) return structuredClone(DEFAULT_STORE)
  const tabs: StoredTab[] = Array.isArray(raw.tabs)
    ? raw.tabs.filter(isObj).flatMap((t) => {
        const id = s(t.id)
        const cwd = s(t.cwd)
        return id && cwd ? [{ id, cwd, customName: s(t.customName), sessionId: s(t.sessionId) }] : []
      })
    : []
  const history: ResumeEntry[] = Array.isArray(raw.history)
    ? raw.history.filter(isObj).flatMap((h) => {
        const sessionId = s(h.sessionId)
        const cwd = s(h.cwd)
        if (!sessionId || !cwd) return []
        return [
          {
            sessionId,
            cwd,
            name: s(h.name),
            title: s(h.title),
            branch: s(h.branch),
            closedAt: typeof h.closedAt === 'number' ? h.closedAt : 0,
          },
        ]
      })
    : []
  const w = isObj(raw.window) ? raw.window : null
  const sessionNames: Record<string, string> = {}
  if (isObj(raw.sessionNames)) {
    for (const [k, v] of Object.entries(raw.sessionNames)) if (s(v)) sessionNames[k] = v as string
  }
  return {
    version: 1,
    tabs,
    activeTabId: s(raw.activeTabId),
    window:
      w && typeof w.width === 'number' && typeof w.height === 'number'
        ? {
            width: w.width,
            height: w.height,
            x: typeof w.x === 'number' ? w.x : undefined,
            y: typeof w.y === 'number' ? w.y : undefined,
          }
        : null,
    sidebarWidth: typeof raw.sidebarWidth === 'number' ? Math.min(520, Math.max(180, raw.sidebarWidth)) : 260,
    notifications: raw.notifications !== false,
    liveLimits: raw.liveLimits !== false,
    sessionNames,
    history,
  }
}

/** JSON-Datei mit verzögertem, atomarem Schreiben. */
export class Store {
  data: StoreData
  private timer: NodeJS.Timeout | null = null

  constructor(private file: string) {
    let raw: unknown = null
    try {
      raw = JSON.parse(readFileSync(file, 'utf8'))
    } catch {
      // erste Nutzung oder kaputte Datei
    }
    this.data = normalizeStore(raw)
  }

  update(fn: (d: StoreData) => void): void {
    fn(this.data)
    if (this.timer) clearTimeout(this.timer)
    this.timer = setTimeout(() => this.flush(), 400)
  }

  flush(): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    try {
      mkdirSync(dirname(this.file), { recursive: true })
      const tmp = `${this.file}.tmp`
      writeFileSync(tmp, JSON.stringify(this.data, null, 2))
      renameSync(tmp, this.file)
    } catch (e) {
      console.error('[pitstop] Speichern fehlgeschlagen', e)
    }
  }
}
