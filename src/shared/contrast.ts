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

/** Wahrgenommener Abstand zweier Farben (euklidisch in OKLab, 0 = gleich). */
export function colorDistance(a: string, b: string): number {
  const lab = (hex: string): Rgb => {
    const [r, g, bl] = hexRgb(hex).map((v) => {
      const c = v / 255
      return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
    })
    const l = Math.cbrt(0.4122 * r + 0.5363 * g + 0.0515 * bl)
    const m = Math.cbrt(0.2119 * r + 0.6807 * g + 0.1074 * bl)
    const s = Math.cbrt(0.0883 * r + 0.2817 * g + 0.63 * bl)
    return [
      0.2105 * l + 0.7936 * m - 0.0041 * s,
      1.978 * l - 2.4286 * m + 0.4506 * s,
      0.0259 * l + 0.7828 * m - 0.8087 * s,
    ]
  }
  const [x, y] = [lab(a), lab(b)]
  return Math.hypot(x[0] - y[0], x[1] - y[1], x[2] - y[2])
}

/** Mischt `a` zu Anteil `t` (0–1) mit `b`. */
export const mixHex = (a: string, b: string, t: number): string => {
  const [x, y] = [hexRgb(a), hexRgb(b)]
  return rgbHex([0, 1, 2].map((i) => x[i] + (y[i] - x[i]) * t) as Rgb)
}
