// Anonyme Nutzungsdaten: nur nach Zustimmung, höchstens einmal je Woche, nur Bereiche und Schalter. Keine Kennung, keine
// Namen, keine Pfade. Der Dienst (`services/sync`) zählt die Werte einzeln und wirft den Bericht weg.

export interface StatsSettings {
  enabled: boolean
  /** Zuletzt gesendet (ms); 0 = noch nie. */
  sentAt: number
  /** Meiste gleichzeitig offene Tabs seit dem letzten Bericht. */
  peakTabs: number
}

export function normalizeStats(raw: unknown): StatsSettings {
  const r = typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : {}
  const n = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.floor(v) : 0)
  return { enabled: r.enabled === true, sentAt: n(r.sentAt), peakTabs: n(r.peakTabs) }
}

export interface StatsInput {
  version: string
  arch: string
  lang: string
  projects: number
  peakTabs: number
  /** Eingeschaltete Plugins; nur mitgelieferte werden genannt. */
  plugins: { id: string; builtin: boolean }[]
  switches: Record<string, boolean>
  appearance: string
}

/** Jeder Wert steht für sich; so kommt er auch beim Dienst an. */
export type StatsReport = Record<string, string | string[]>

export const STATS_EVERY_MS = 7 * 86_400_000

/** Bereich statt genauer Zahl: wer sehr viele Projekte hat, fiele sonst auf. */
export const bucket = (n: number): string =>
  n <= 0 ? '0' : n <= 3 ? '1-3' : n <= 7 ? '4-7' : n <= 15 ? '8-15' : n <= 31 ? '16-31' : '32+'

export function statsReport(i: StatsInput): StatsReport {
  return {
    // Nur Haupt- und Nebenversion.
    version: /^\d+\.\d+/.exec(i.version)?.[0] ?? '0.0',
    arch: i.arch,
    lang: i.lang,
    appearance: i.appearance,
    projects: bucket(i.projects),
    tabs: bucket(i.peakTabs),
    plugins: i.plugins
      .filter((p) => p.builtin)
      .map((p) => p.id)
      .sort(),
    otherPlugins: bucket(i.plugins.filter((p) => !p.builtin).length),
    on: Object.keys(i.switches)
      .filter((k) => i.switches[k])
      .sort(),
  }
}
