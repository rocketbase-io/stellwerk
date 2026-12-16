// Kontrast nach WCAG – für die Prüfung von Themes aus Plugins und für `test/colors.test.ts`.

export type Rgb = [number, number, number]

/** `#rrggbb` (oder `#rrggbbaa`, Deckkraft wird ignoriert) → Kanäle 0–255. */
export function hexRgb(hex: string): Rgb {
  const n = parseInt(hex.slice(1, 7), 16)
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255]
}

export const rgbHex = (c: Rgb): string =>
  `#${c.map((v) => Math.round(v).toString(16).padStart(2, '0')).join('')}`

const luminance = (c: Rgb): number =>
  c
    .map((v) => (v / 255 <= 0.03928 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4))
    .reduce((a, v, i) => a + v * [0.2126, 0.7152, 0.0722][i], 0)

/** Kontrast zweier Farben, 1 bis 21. */
export function contrast(a: string, b: string): number {
  const [x, y] = [luminance(hexRgb(a)), luminance(hexRgb(b))].sort((p, q) => q - p)
  return (x + 0.05) / (y + 0.05)
}

/** Mischt `a` zu Anteil `t` (0–1) mit `b`. */
export const mixHex = (a: string, b: string, t: number): string => {
  const [x, y] = [hexRgb(a), hexRgb(b)]
  return rgbHex([0, 1, 2].map((i) => x[i] + (y[i] - x[i]) * t) as Rgb)
}
