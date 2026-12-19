// Einträge eines Projekts in der Seitenleiste (Zeiten, Report, Plugins, Einstellungen): Anordnung, Zähler, Auswahl,
// Reihenfolge. Gilt für alle Projekte; die Reihenfolge merkt sich auch Einträge, die ein Projekt gerade nicht hat.

/** `row` = eigene Zeile unter dem Titel, `inline` = hinter dem Titel, `menu` = nur als „⋯“. */
export type ProjectBarLayout = 'row' | 'inline' | 'menu'
export const PROJECT_BAR_LAYOUTS: readonly ProjectBarLayout[] = ['row', 'inline', 'menu']

export interface ProjectBarSettings {
  layout: ProjectBarLayout
  /** Anzahl der Tabs neben dem Projektnamen zeigen. */
  count: boolean
  /** Eigene Reihenfolge der Einträge (Kennungen); leer = Standard. */
  order: string[]
  /** Ausgeblendete Einträge (Kennungen). */
  hidden: string[]
}

const keyList = (raw: unknown): string[] =>
  Array.isArray(raw)
    ? [
        ...new Set(raw.filter((k): k is string => typeof k === 'string' && k.length > 0 && k.length <= 200)),
      ].slice(0, 100)
    : []

export function normalizeProjectBar(raw: unknown): ProjectBarSettings {
  // Kurzzeitig war das nur ein Schalter: false = als Menü.
  if (typeof raw !== 'object' || raw === null)
    return { layout: raw === false ? 'menu' : 'row', count: true, order: [], hidden: [] }
  const r = raw as Partial<Record<keyof ProjectBarSettings, unknown>>
  return {
    layout: PROJECT_BAR_LAYOUTS.find((l) => l === r.layout) ?? 'row',
    count: r.count !== false,
    order: keyList(r.order),
    hidden: keyList(r.hidden),
  }
}

/** Gespeicherte Reihenfolge samt neuer Einträge: ein unbekannter steht hinter dem, dem er im Standard folgt. */
function merged(order: readonly string[], keys: readonly string[]): string[] {
  const out = [...order]
  keys.forEach((k, i) => {
    if (out.includes(k)) return
    const before = keys.slice(0, i).findLast((x) => out.includes(x))
    out.splice(before === undefined ? 0 : out.indexOf(before) + 1, 0, k)
  })
  return out
}

/** Einträge eines Projekts (`keys` im Standard) in der eigenen Reihenfolge. */
export const orderKeys = (order: readonly string[], keys: readonly string[]): string[] =>
  order.length ? merged(order, keys).filter((k) => keys.includes(k)) : [...keys]

/** Neue Reihenfolge, wenn `key` vor oder hinter `target` soll. */
export function moveKey(
  order: readonly string[],
  keys: readonly string[],
  key: string,
  target: string,
  side: 'before' | 'after',
): string[] {
  const all = merged(order, keys)
  if (key === target || !all.includes(key) || !all.includes(target)) return all
  const out = all.filter((k) => k !== key)
  out.splice(out.indexOf(target) + (side === 'after' ? 1 : 0), 0, key)
  return out
}

/** Wie viele von `count` Einträgen in `width` passen. Passen nicht alle, bleibt ein Platz für „⋯“ frei. */
export function fitCount(count: number, width: number, item: number): number {
  const slots = Math.max(0, Math.floor(width / item))
  return count <= slots ? count : Math.max(0, slots - 1)
}
