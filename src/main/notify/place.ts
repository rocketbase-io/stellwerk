// Lage des Toast-Fensters – ohne Electron, damit es sich testen lässt.

export const TOAST_WIDTH = 340
export const TOAST_CARD_H = 68
export const TOAST_GAP = 8
const MARGIN = 14

export interface Rect {
  x: number
  y: number
  width: number
  height: number
}

/**
 * Rechts im Arbeitsbereich des Bildschirms (ohne Taskleiste, Dock, Menüleiste). macOS und Linux: oben. Windows: unten,
 * über der Taskleiste – oben rechts lägen die Meldungen bei maximiertem Fenster auf dessen Knöpfen (Schließen!), und
 * dort erwartet man sie unter Windows auch. Die neueste Meldung steht in beiden Fällen oben im Stapel.
 */
export function toastBounds(area: Rect, count: number, platform: string = process.platform): Rect {
  const height = count * (TOAST_CARD_H + TOAST_GAP) + TOAST_GAP
  const top = area.y + MARGIN
  return {
    x: Math.round(area.x + area.width - TOAST_WIDTH - MARGIN),
    // Nie über den oberen Rand hinaus, auch auf einem sehr flachen Bildschirm.
    y: Math.round(platform === 'win32' ? Math.max(top, area.y + area.height - height - MARGIN) : top),
    width: TOAST_WIDTH,
    height,
  }
}
