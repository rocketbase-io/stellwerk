// Akzentfarben dürfen nicht wie ein Tab-Status aussehen: Grün (läuft/fertig), Blau (wartet auf dich; in Classic Gelb), Amber
// (ausstehend, Konflikt, Limit-Warnung), Rot (Limit kritisch). Grün ist trotzdem der Standard-Akzent (`green`,
// kein Preset) – eine andere Akzentfarbe soll sich davon und von den übrigen Status klar abheben.
// Verglichen wird der Farbton in OKLCH; `test/accent.test.ts` prüft die Werte gegen `theme.css`.

/** Farbtöne (OKLCH, Grad) der Status-Farben – Mittel über alle Stile und Modi in theme.css. */
export const STATUS_HUES = { green: 148, blue: 252, amber: 72, red: 28 } as const

/** Mindestabstand im Farbton zu jedem Status. */
export const MIN_HUE_DISTANCE = 35

/** Unter dieser Buntheit gilt eine Farbe als grau und kollidiert mit nichts. */
const GRAY_CHROMA = 0.04

export function oklch(hex: string): { l: number; c: number; h: number } | null {
  const m = /^#([0-9a-f]{6})$/i.exec(hex)
  if (!m) return null
  const n = parseInt(m[1], 16)
  const lin = (v: number): number => {
    const x = v / 255
    return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4
  }
  const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map(lin)
  const l_ = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b)
  const m_ = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b)
  const s_ = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b)
  const L = 0.2104542553 * l_ + 0.793617785 * m_ - 0.0040720468 * s_
  const A = 1.9779984951 * l_ - 2.428592205 * m_ + 0.4505937099 * s_
  const B = 0.0259040371 * l_ + 0.7827717662 * m_ - 0.808675766 * s_
  return { l: L, c: Math.hypot(A, B), h: ((Math.atan2(B, A) * 180) / Math.PI + 360) % 360 }
}

export const hueDistance = (a: number, b: number): number => {
  const d = Math.abs(a - b) % 360
  return Math.min(d, 360 - d)
}

/** Status, dem die Farbe zu ähnlich ist, sonst `null`. `hues` = Status-Farbtöne des Stils (Classic hat eigene). */
export function statusClash(hex: string, hues: Record<string, number> = STATUS_HUES): string | null {
  const c = oklch(hex)
  if (!c || c.c < GRAY_CHROMA) return null
  for (const [name, h] of Object.entries(hues)) if (hueDistance(c.h, h) < MIN_HUE_DISTANCE) return name
  return null
}
