import type { ItemStatus, ListAction, ListFilter, ListItem, ListSection, ViewModel } from '@shared/plugin-api'

// Daten eines Plugins für eine Listen-Ansicht: alles Unbekannte fällt weg, Längen und Mengen sind begrenzt.

const MAX_ITEMS = 500
const STATUS = new Set(['ok', 'running', 'waiting', 'failed', 'off'])

const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)
const str = (v: unknown, max = 300): string =>
  typeof v === 'string' || typeof v === 'number' ? String(v).slice(0, max) : ''
const list = (v: unknown, max: number): unknown[] => (Array.isArray(v) ? v.slice(0, max) : [])

export const parseStatus = (v: unknown): ItemStatus | undefined =>
  STATUS.has(v as string) ? (v as ItemStatus) : undefined

const actions = (raw: unknown): ListAction[] =>
  list(raw, 12).flatMap((a) =>
    isObj(a) && str(a.id) && str(a.label)
      ? [{ id: str(a.id), label: str(a.label, 80), primary: a.primary === true }]
      : [],
  )

export function parseViewModel(raw: unknown): ViewModel {
  let left = MAX_ITEMS
  const items = (value: unknown, depth: number): ListItem[] =>
    list(value, MAX_ITEMS).flatMap((i): ListItem[] => {
      if (!isObj(i) || !str(i.id) || left <= 0) return []
      left -= 1
      const url = str(i.url, 2000)
      return [
        {
          id: str(i.id),
          title: str(i.title) || str(i.id),
          subtitle: str(i.subtitle) || undefined,
          status: parseStatus(i.status),
          time: typeof i.time === 'number' && Number.isFinite(i.time) ? i.time : undefined,
          badge: str(i.badge, 40) || undefined,
          url: /^https?:\/\//.test(url) ? url : undefined,
          expandable: i.expandable === true,
          children: depth < 4 && Array.isArray(i.children) ? items(i.children, depth + 1) : undefined,
          actions: actions(i.actions),
        },
      ]
    })
  const o = isObj(raw) ? raw : {}
  const msg = isObj(o.message) ? o.message : null
  return {
    sections: list(o.sections, 50).flatMap((s): ListSection[] =>
      isObj(s)
        ? [{ id: str(s.id) || str(s.title), title: str(s.title) || undefined, items: items(s.items, 0) }]
        : [],
    ),
    filters: list(o.filters, 5).flatMap((f): ListFilter[] =>
      isObj(f) && str(f.id)
        ? [
            {
              id: str(f.id),
              label: str(f.label, 60),
              value: str(f.value),
              options: list(f.options, 200).flatMap((x) =>
                isObj(x) ? [{ value: str(x.value), label: str(x.label, 120) || str(x.value) }] : [],
              ),
            },
          ]
        : [],
    ),
    message:
      msg && str(msg.text)
        ? {
            kind: msg.kind === 'error' ? 'error' : 'info',
            text: str(msg.text, 600),
            hint: str(msg.hint, 600) || undefined,
          }
        : undefined,
    refreshMs: typeof o.refreshMs === 'number' && o.refreshMs > 0 ? Math.max(2000, o.refreshMs) : undefined,
  }
}
