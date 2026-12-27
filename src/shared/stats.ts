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

/** System, auf dem die App läuft; `systemInfo` macht daraus die Angaben im Bericht. */
export interface SystemInput {
  /** `process.platform`. */
  platform: string
  /** `process.getSystemVersion()`: macOS „15.2.0“, Windows „10.0.26100“, Linux die Kernel-Version. */
  systemVersion: string
  /** Inhalt von `/etc/os-release` (Linux); '' = gibt es nicht. */
  osRelease: string
  wayland: boolean
  /** Läuft aus einem AppImage (`APPIMAGE` gesetzt). */
  appImage: boolean
}

/** Distributionen, die der Bericht beim Namen nennt; alle anderen heißen `other` (eine seltene fiele sonst auf). */
const DISTROS = [
  'ubuntu',
  'debian',
  'fedora',
  'arch',
  'manjaro',
  'linuxmint',
  'pop',
  'opensuse',
  'nixos',
  'endeavouros',
  'rhel',
  'centos',
  'rocky',
  'almalinux',
  'zorin',
  'elementary',
  'kali',
  'gentoo',
  'void',
]

/** Hauptversion; laufende Ausgaben nennen stattdessen ein Datum (`20261220`), das zählt nicht. */
const major = (version: string): string => /^(\d{1,3})(\.|$)/.exec(version.trim())?.[1] ?? ''

/**
 * Windows 11 nennt sich selbst weiter „10.0“; erst die Build-Nummer (ab 22000) unterscheidet es von Windows 10.
 */
export function windowsMajor(systemVersion: string): string {
  const build = /^10\.0\.(\d+)/.exec(systemVersion.trim())?.[1]
  return build && Number(build) >= 22000 ? '11' : major(systemVersion)
}

/** Wert einer Zeile aus `/etc/os-release`, ohne Anführungszeichen. */
const osField = (text: string, key: string): string =>
  new RegExp(`^${key}=["']?([^"'\\n]*)`, 'm').exec(text)?.[1].trim().toLowerCase() ?? ''

/**
 * Angaben zum System: Plattform, Betriebssystem mit Hauptversion (`macos-15`, `ubuntu-24`, `arch`), Paketart und unter
 * Linux der Anzeigedienst. Neue Werte muss der Dienst kennen (`STATS` in `services/sync/server.ts`), sonst weist er den
 * Bericht ab und die App sendet ihn ohne diese Angaben. Nie genauer als die Hauptversion.
 */
export function systemInfo(i: SystemInput): Record<string, string> {
  const withMajor = (name: string, version: string): string =>
    major(version) ? `${name}-${major(version)}` : name
  if (i.platform === 'darwin')
    return { platform: 'macos', os: withMajor('macos', i.systemVersion), pkg: 'dmg' }
  if (i.platform === 'win32') {
    const v = windowsMajor(i.systemVersion)
    return { platform: 'windows', os: v ? `windows-${v}` : 'windows', pkg: 'nsis' }
  }
  if (i.platform !== 'linux') return {}
  // openSUSE nennt sich je Ausgabe anders (`opensuse-leap`, `opensuse-tumbleweed`).
  const id = osField(i.osRelease, 'ID').replace(/^opensuse.*/, 'opensuse')
  const distro = DISTROS.includes(id) ? id : 'other'
  return {
    platform: 'linux',
    os: distro === 'other' ? 'other' : withMajor(distro, osField(i.osRelease, 'VERSION_ID')),
    pkg: i.appImage ? 'appimage' : 'deb',
    display: i.wayland ? 'wayland' : 'x11',
  }
}

export interface StatsInput {
  version: string
  arch: string
  /** Fehlt in Tests und älteren Aufrufen: dann ohne Angaben zum System. */
  system?: SystemInput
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

/** Angaben zum System; ein älterer Dienst kennt sie nicht und wiese den ganzen Bericht ab (`withoutSystem`). */
export const SYSTEM_KEYS = ['platform', 'os', 'pkg', 'display']

export const withoutSystem = (report: StatsReport): StatsReport =>
  Object.fromEntries(Object.entries(report).filter(([k]) => !SYSTEM_KEYS.includes(k)))

export const STATS_EVERY_MS = 7 * 86_400_000

/** Bereich statt genauer Zahl: wer sehr viele Projekte hat, fiele sonst auf. */
export const bucket = (n: number): string =>
  n <= 0 ? '0' : n <= 3 ? '1-3' : n <= 7 ? '4-7' : n <= 15 ? '8-15' : n <= 31 ? '16-31' : '32+'

export function statsReport(i: StatsInput): StatsReport {
  return {
    // Nur Haupt- und Nebenversion.
    version: /^\d+\.\d+/.exec(i.version)?.[0] ?? '0.0',
    arch: i.arch,
    ...(i.system ? systemInfo(i.system) : {}),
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
