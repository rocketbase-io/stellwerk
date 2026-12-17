import type { PluginIcon as Name } from '@shared/plugins'

/** Strichstil wie die übrigen Icons (16er-Raster, `currentColor`). */
const PATHS: Record<Name, string> = {
  plug: 'M6 2v3M10 2v3M4.5 5h7v2.5a3.5 3.5 0 0 1-7 0ZM8 11v3',
  ci: 'M8 2.25a5.75 5.75 0 1 0 5.75 5.75M6.5 5.75 10 8l-3.5 2.25ZM11 2.5l2.5 1.5-1 2.5',
  server: 'M2.75 3h10.5v4H2.75ZM2.75 9h10.5v4H2.75ZM5 5h.01M5 11h.01',
  chart: 'M2.5 2.5v11h11M5 10.5l2.5-3 2 1.5L13 5',
  ticket: 'M2.5 4.5h11v2a1.5 1.5 0 0 0 0 3v2h-11v-2a1.5 1.5 0 0 0 0-3ZM9.5 4.5v7',
  list: 'M5.5 4h8M5.5 8h8M5.5 12h8M2.5 4h.01M2.5 8h.01M2.5 12h.01',
  globe:
    'M2.25 8a5.75 5.75 0 1 0 11.5 0 5.75 5.75 0 1 0-11.5 0M2.5 8h11M8 2.25c3 3.5 3 8 0 11.5M8 2.25c-3 3.5-3 8 0 11.5',
  database:
    'M2.75 4a5.25 1.75 0 1 0 10.5 0 5.25 1.75 0 1 0-10.5 0M2.75 4v8c0 .97 2.35 1.75 5.25 1.75s5.25-.78 5.25-1.75V4M2.75 8c0 .97 2.35 1.75 5.25 1.75s5.25-.78 5.25-1.75',
}

export function PluginIcon({ name, size = 14 }: { name: Name; size?: number }): React.JSX.Element {
  return (
    <svg className="plugin-icon" width={size} height={size} viewBox="0 0 16 16" aria-hidden="true">
      <path d={PATHS[name]} />
    </svg>
  )
}
