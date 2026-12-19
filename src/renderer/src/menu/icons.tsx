import type { MenuIcon as Name } from '@shared/menu'

/** Strichstil wie die übrigen Symbole (16er-Raster, `currentColor`). */
const PATHS: Record<Name, string> = {
  terminal: 'M2 3.5h12v9H2zM4.5 6.2 6.6 8l-2.1 1.8M8 10h3',
  folder: 'M2 4.5a1 1 0 0 1 1-1h3.2l1.4 1.6H13a1 1 0 0 1 1 1v5.4a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1z',
  layers: 'm8 2.5 6 3-6 3-6-3zM2.5 8.2 8 11l5.5-2.8M2.5 10.8 8 13.5l5.5-2.7',
  pencil: 'M10.8 2.7 13.3 5.2 5.5 13l-3.2.7.7-3.2zM9.2 4.3l2.5 2.5',
  play: 'M5 3.2v9.6L12.6 8z',
  stop: 'M4.5 4.5h7v7h-7z',
  sliders: 'M2.5 5h6M11.5 5h2M2.5 11h2M7.5 11h6M10 3.5v3M6 9.5v3',
  clock: 'M8 2.5a5.5 5.5 0 1 0 0 11 5.5 5.5 0 0 0 0-11M8 5v3.2l2 1.3',
  chart: 'M2.5 13.5h11M4.5 11V8M8 11V3.5M11.5 11V6',
  gear: 'M8 5.8a2.2 2.2 0 1 0 0 4.4 2.2 2.2 0 0 0 0-4.4M8 2v1.6M8 12.4V14M2 8h1.6M12.4 8H14M3.8 3.8l1.1 1.1M11.1 11.1l1.1 1.1M3.8 12.2l1.1-1.1M11.1 4.9l1.1-1.1',
  sort: 'M5 13V3M2.8 5.2 5 3l2.2 2.2M11 3v10M8.8 10.8 11 13l2.2-2.2',
  trash: 'M3 4.5h10M6 4.5V3h4v1.5M4.2 4.5l.6 9h6.4l.6-9M6.7 7v4M9.3 7v4',
  copy: 'M5.5 5.5h7.5v8H5.5zM10.5 5.5v-3H3v8h2.5',
  cut: 'M4.2 9.8a1.8 1.8 0 1 0 0 3.6 1.8 1.8 0 0 0 0-3.6M11.8 9.8a1.8 1.8 0 1 0 0 3.6 1.8 1.8 0 0 0 0-3.6M5.2 10.1 11 2.5M10.8 10.1 5 2.5',
  paste: 'M5.5 3.5h-2v10h9v-10h-2M5.5 2.5h5v2.2h-5zM5.8 7.5h4.4M5.8 10h4.4',
  plus: 'M8 3v10M3 8h10',
  split: 'M2 3h12v10H2zM8 3v10',
  branch:
    'M4.5 4.8v6.4M4.5 2.2a1.3 1.3 0 1 0 0 2.6 1.3 1.3 0 0 0 0-2.6M4.5 11.2a1.3 1.3 0 1 0 0 2.6 1.3 1.3 0 0 0 0-2.6M11.5 3.2a1.3 1.3 0 1 0 0 2.6 1.3 1.3 0 0 0 0-2.6M11.5 5.8c0 2.8-3.5 2.4-7 3.6',
  claude: 'M8 2v12M2 8h12M3.8 3.8l8.4 8.4M12.2 3.8l-8.4 8.4',
  search: 'M7 2.8a4.2 4.2 0 1 0 0 8.4 4.2 4.2 0 0 0 0-8.4M10.2 10.2l3.3 3.3',
  goto: 'M2.5 8h9M8.2 4.7 11.5 8l-3.3 3.3M13.5 3.5v9',
  bulb: 'M8 2a4 4 0 0 0-2.3 7.3c.5.4.8.9.8 1.5v.2h3v-.2c0-.6.3-1.1.8-1.5A4 4 0 0 0 8 2M6.7 13.2h2.6',
  external: 'M9 2.5h4.5V7M13.5 2.5l-6 6M12 9.5v3a1 1 0 0 1-1 1H3.5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1h3',
  close: 'm4 4 8 8M12 4l-8 8',
  pin: 'M6 2.5h4M6.7 2.5v4L4.5 9h7L9.3 6.5v-4M8 9v4.5',
  tag: 'M2.5 2.5h5.3l5.7 5.7-5.3 5.3-5.7-5.7zM5.4 5.4h.01',
  download: 'M8 2.5v8M4.8 7.5 8 10.7l3.2-3.2M3 13.5h10',
  upload: 'M8 10.7v-8M4.8 5.7 8 2.5l3.2 3.2M3 13.5h10',
  undo: 'M3 6h6.5a3.5 3.5 0 0 1 0 7H6M5.8 3.2 3 6l2.8 2.8',
  refresh: 'M12.6 6.2A5 5 0 1 0 13 8.6M12.9 3.2v3.2H9.7',
  palette:
    'M5 5h6v6H5zM5 5H3.8A1.6 1.6 0 1 1 5 3.8zM11 5V3.8A1.6 1.6 0 1 1 12.2 5zM11 11h1.2a1.6 1.6 0 1 1-1.2 1.2zM5 11v1.2A1.6 1.6 0 1 1 3.8 11z',
  image: 'M2.5 3h11v10h-11zM5.5 5.8h.01M3 11.5l3.2-3 2.3 2 2-1.8 2.8 2.6',
  eye: 'M1.8 8C3.2 5.4 5.4 4 8 4s4.8 1.4 6.2 4c-1.4 2.6-3.6 4-6.2 4S3.2 10.6 1.8 8M8 6.2a1.8 1.8 0 1 0 0 3.6 1.8 1.8 0 0 0 0-3.6',
  expand: 'M4.8 6 8 2.8 11.2 6M4.8 10 8 13.2 11.2 10',
  collapse: 'M4.8 2.8 8 6l3.2-3.2M4.8 13.2 8 10l3.2 3.2',
  more: 'M3.5 8h.01M8 8h.01M12.5 8h.01',
  warning: 'M8 3 1.8 13.2h12.4zM8 7v3M8 11.6v.1',
}

/** Nur wo die Farbe etwas bedeutet; alles andere bleibt grau. */
const TONE: Partial<Record<Name, string>> = { play: 'green', claude: 'claude' }

export function MenuIcon({ name }: { name: Name }): React.JSX.Element {
  return (
    <svg className={`menu-icon ${TONE[name] ?? ''}`} viewBox="0 0 16 16" aria-hidden="true">
      <path d={PATHS[name]} />
    </svg>
  )
}
