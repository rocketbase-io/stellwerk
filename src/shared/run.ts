// Startprofile eines Projekts: was „Starten“ in der Seitenleiste ausführt. Liegen nur in den App-Daten (Umgebung kann
// Zugangsdaten enthalten), nie im Projekt.

export interface RunProfile {
  id: string
  name: string
  command: string
  /** Ordner relativ zum Projektordner; '' = Projektordner. */
  dir: string
  /** Zeilen `NAME=Wert`, wie in einer .env. */
  env: string
  /** Adresse der Oberfläche; '' = aus Ausgabe und Port erkannt. */
  url: string
}

/** Vorschlag für ein Startprofil; `main` = startet das ganze Projekt. */
export type RunSuggestion = Omit<RunProfile, 'id'> & { main: boolean }

export type RunStatus = 'stopped' | 'running' | 'stopping' | 'failed'

export interface RunState {
  groupId: string
  profileId: string
  status: RunStatus
  /** Bei `failed`. */
  exitCode: number | null
  /** Ports, auf denen das Programm lauscht. */
  ports: number[]
  /** Erkannte Oberfläche. */
  url: string | null
  /** Alle erkannten Seiten – ein Monorepo startet oft mehrere (Web, Admin, Doku). */
  pages: string[]
  /** Branch im Projektordner, aus dem es läuft. */
  branch: string | null
  startedAt: number | null
}

export type RunAction = 'start' | 'stop' | 'restart'

/** Zustand der Vorschau eines Profils. */
export interface PreviewState {
  groupId: string
  profileId: string
  url: string
  title: string
  loading: boolean
  canGoBack: boolean
  canGoForward: boolean
  error: string | null
  /** Fehler in Konsole und Netzwerk seit dem Laden der Seite. */
  problems: number
}

/** Kennung des Terminals eines Profils (neben den Tab-Kennungen). */
export const runId = (groupId: string, profileId: string): string => `run:${groupId}:${profileId}`
export const isRunId = (id: string): boolean => id.startsWith('run:')

export const MAX_RUNS = 20

const text = (v: unknown, max: number): string => (typeof v === 'string' ? v.slice(0, max) : '')

/** Profile aus gespeicherten Daten oder vom Renderer: nur vollständige, mit eindeutiger Kennung. */
export function cleanRuns(v: unknown): RunProfile[] {
  if (!Array.isArray(v)) return []
  const out: RunProfile[] = []
  for (const r of v as Record<string, unknown>[]) {
    const id = text(r?.id, 60)
    const command = text(r?.command, 4000).trim()
    if (!/^[\w-]+$/.test(id) || !command || out.some((x) => x.id === id) || out.length >= MAX_RUNS) continue
    const url = text(r.url, 1000).trim()
    out.push({
      id,
      name: text(r.name, 60).trim() || command.slice(0, 40),
      command,
      dir: text(r.dir, 500)
        .trim()
        .replace(/^(\.\/)+|\/+$/g, ''),
      env: text(r.env, 20_000),
      url: normalizeUrl(url) ?? '',
    })
  }
  return out
}

/** `localhost:3000`, `:3000/app` oder volle Adresse → http(s)-Adresse; sonst null. */
export function normalizeUrl(input: string): string | null {
  const s = input.trim()
  if (!s) return null
  const full = /^https?:\/\//i.test(s)
    ? s
    : /^:?\d{2,5}(\/|$)/.test(s)
      ? `http://localhost:${s.replace(/^:/, '')}`
      : `http://${s}`
  try {
    const u = new URL(full)
    return /^https?:$/.test(u.protocol) && u.hostname ? u.href : null
  } catch {
    return null
  }
}

/** Zeilen `NAME=Wert` (auch mit `export`, Anführungszeichen, Kommentaren). */
export function parseEnv(input: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const line of input.split(/\r?\n/)) {
    const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line)
    if (!m) continue
    const quoted = /^(["'])(.*)\1$/.exec(m[2])
    out[m[1]] = quoted ? quoted[2] : m[2].replace(/\s+#.*$/, '')
  }
  return out
}
