/** Breiten der Reiter im Umschalter der Kopfzeile (alle Spalten sind so breit wie die breiteste). */
export interface TabWidths {
  /** Feste Reiter, immer sichtbar. */
  core: number[]
  /** Ansichten der Plugins in ihrer Reihenfolge. */
  extra: number[]
  /** Knopf „Mehr“. */
  more: number
}

/**
 * Welche Plugin-Ansichten neben den festen Reitern Platz haben (Indizes in `extra`), der Rest steht unter „Mehr“.
 * `current` (offene Ansicht, -1 = keine) bekommt den letzten Platz, wenn sie sonst nicht dabei wäre.
 */
export function fitTabs(w: TabWidths, available: number, current = -1): number[] {
  const all = w.extra.map((_, i) => i)
  const fits = (shown: number[], more: boolean): boolean => {
    const cols = [...w.core, ...shown.map((i) => w.extra[i]), ...(more ? [w.more] : [])]
    return Math.max(0, ...cols) * cols.length <= available
  }
  if (fits(all, false)) return all
  for (let n = all.length - 1; n > 0; n--) {
    const shown = all.slice(0, n)
    if (current >= n) shown[n - 1] = current
    if (fits(shown, true)) return shown
  }
  return []
}
