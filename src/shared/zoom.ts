// Zoom der PDF- und Bildanzeige im Editor (`renderer/editor/pdf.ts`, `ImageView.tsx`): reine Rechnung, getrennt zum
// Testen.

/** Ein Punkt der PDF (1/72 Zoll) in CSS-Pixeln (1/96 Zoll) = 100 %. */
export const PDF_PT = 96 / 72
/** Rand um die Seiten in CSS-Pixeln. */
export const PDF_PAD = 16
export const ZOOM_STEPS = [25, 33, 50, 67, 75, 90, 100, 110, 125, 150, 175, 200, 250, 300, 400]
/** „Breite“ füllt die Sicht, auf einem breiten Fenster aber nicht ins Riesige. */
const FIT_MAX = 200

/** Nächste Stufe über bzw. unter dem Zoom (der bei „Breite“ zwischen den Stufen liegt). */
export function zoomStep(zoom: number, dir: 1 | -1, steps: readonly number[] = ZOOM_STEPS): number {
  if (dir > 0) return steps.find((z) => z > zoom + 0.5) ?? steps[steps.length - 1]
  return [...steps].reverse().find((z) => z < zoom - 0.5) ?? steps[0]
}

/** Bilder: weiter hinein als PDF (Icons, Pixelgrafik) und weiter heraus (große Screenshots). */
export const IMAGE_ZOOM_STEPS = [5, 10, 25, 50, 75, 100, 150, 200, 300, 400, 600, 800, 1200, 1600, 3200]

/** Zoom in Prozent, bei dem eine Seite der Breite `page` (Punkte) die Sicht `width` (CSS-Pixel) füllt. */
export function fitZoom(width: number, page: number): number {
  if (!(width > 2 * PDF_PAD) || !(page > 0)) return 100
  return Math.max(ZOOM_STEPS[0], Math.min(FIT_MAX, ((width - 2 * PDF_PAD) / (page * PDF_PT)) * 100))
}
