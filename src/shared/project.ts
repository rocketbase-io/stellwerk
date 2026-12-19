// Erkennungszeichen eines Projekts (Gruppe): Farbe und Symbol (Logo aus dem Projekt, Emoji oder Kürzel). Soll
// verhindern, dass man im Terminal eines anderen Projekts tippt. Eigene Palette: Signale (Grün, Gelb, Rot, Koralle)
// und das Gleisblau der Bedienelemente kommen darin nicht vor, sonst sähe ein Projekt aus wie ein Status.

import { hexRgb } from './contrast'

export interface ProjectColor {
  id: string
  /** Auf dunklen Flächen (≥ 3:1 auf jedem Stil-Grund, `test/project.test.ts`). */
  dark: string
  /** Auf hellen Flächen. */
  light: string
}

/**
 * Zwei Reihen zu acht (Anordnung der Farbwahl). Unterschieden wird über Ton *und* Helligkeit, damit auch Nachbarn als
 * schmale Schiene auseinanderzuhalten sind (Mindestabstand in `test/project.test.ts`). Kennungen sind gespeichert.
 */
export const PROJECT_COLORS: readonly ProjectColor[] = [
  { id: 'violet', dark: '#9a6bff', light: '#6d28d9' },
  { id: 'cyan', dark: '#22d3ee', light: '#0e7490' },
  { id: 'magenta', dark: '#e66bfa', light: '#a21caf' },
  { id: 'teal', dark: '#2dbfa8', light: '#0b6b60' },
  { id: 'pink', dark: '#ff8ac4', light: '#db2777' },
  { id: 'indigo', dark: '#98a2ff', light: '#3730a3' },
  { id: 'sand', dark: '#d9b68c', light: '#8a6a3b' },
  { id: 'silver', dark: '#aab4c8', light: '#76839a' },
  { id: 'lime', dark: '#b9e04a', light: '#5f7a0a' },
  { id: 'azure', dark: '#2f9bf5', light: '#0284c7' },
  { id: 'fuchsia', dark: '#d6309f', light: '#86115f' },
  { id: 'petrol', dark: '#2f8ca3', light: '#164e63' },
  { id: 'bronze', dark: '#a3705a', light: '#7a3e1d' },
  { id: 'olive', dark: '#8a9440', light: '#4d5420' },
  { id: 'plum', dark: '#a5708f', light: '#5b2a4c' },
  { id: 'cream', dark: '#f3ead2', light: '#2b303b' },
]

export const isProjectColor = (v: unknown): v is string =>
  typeof v === 'string' && PROJECT_COLORS.some((c) => c.id === v)

function hash(s: string): number {
  let h = 0
  for (const ch of s) h = (Math.imul(h, 31) + ch.codePointAt(0)!) | 0
  return Math.abs(h)
}

/** Farbe für ein neues Projekt: eine der am wenigsten benutzten, unter denen fest nach dem Namen gewählt. */
export function pickProjectColor(used: readonly string[], seed: string): string {
  const count = new Map(PROJECT_COLORS.map((c) => [c.id, 0]))
  for (const u of used) if (count.has(u)) count.set(u, count.get(u)! + 1)
  const min = Math.min(...count.values())
  const free = PROJECT_COLORS.filter((c) => count.get(c.id) === min)
  return free[hash(seed) % free.length].id
}

const graphemes = (s: string): string[] =>
  [...new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(s)].map((x) => x.segment)

/** Ein einzelnes Zeichen (Emoji samt Varianten und Hautton); '' = keins. */
export const cleanEmoji = (v: unknown): string =>
  typeof v === 'string' ? (graphemes(v.trim())[0] ?? '').slice(0, 16) : ''

/** Zuletzt eingegebenes Zeichen – fürs Eingabefeld, damit ein neues Emoji das alte ersetzt. */
export const lastEmoji = (v: string): string => (graphemes(v.trim()).at(-1) ?? '').slice(0, 16)

/** Eigenes Kürzel: bis zu drei Zeichen ohne Leerraum, groß; '' = automatisch. */
export const cleanInitials = (v: unknown): string =>
  typeof v === 'string' ? graphemes(v.replace(/\s+/g, '')).slice(0, 3).join('').toUpperCase() : ''

/** Kürzel aus dem Namen: zwei Wörter → je der erste Buchstabe („rcktbs-code“ → RC), sonst die ersten zwei. */
export function autoInitials(name: string): string {
  const words = name
    .replace(/(\p{Ll})(\p{Lu})/gu, '$1 $2')
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean)
  if (words.length === 0) return '?'
  const first = (w: string): string => graphemes(w)[0] ?? ''
  const out =
    words.length === 1 ? graphemes(words[0]).slice(0, 2).join('') : first(words[0]) + first(words[1])
  return out.toUpperCase()
}

/** CSS mit `--project`/`--project-rgb` für `[data-pc='…']`, hell und dunkel; einzige Quelle der Werte. */
export function projectColorCss(): string {
  const vars = (mode: 'dark' | 'light'): string =>
    PROJECT_COLORS.map(
      (c) => `--pc-${c.id}: ${c[mode]}; --pc-${c.id}-rgb: ${hexRgb(c[mode]).join(' ')};`,
    ).join(' ')
  const rules = PROJECT_COLORS.map(
    (c) => `[data-pc='${c.id}'] { --project: var(--pc-${c.id}); --project-rgb: var(--pc-${c.id}-rgb); }`,
  ).join('\n')
  return `:root { ${vars('dark')} }\n@media (prefers-color-scheme: light) { :root { ${vars('light')} } }\n${rules}\n`
}

/** Pfad der selbst gewählten Logo-Datei; '' = automatisch suchen. Ob sie im Projekt liegt, prüft `projectLogo.ts`. */
export const cleanLogoPath = (v: unknown): string =>
  typeof v === 'string' && !v.includes('\0')
    ? v
        .trim()
        .replace(/^(\.\/)+/, '')
        .slice(0, 1000)
    : ''
