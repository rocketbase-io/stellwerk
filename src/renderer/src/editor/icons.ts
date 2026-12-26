// Datei-Icons als Schriftzeichen in Farben des Erscheinungsbilds – passt zur Optik von stellwerk, braucht keine Grafiken.

export interface FileIcon {
  glyph: string
  color: string
}

// CSS-Variablen aus theme.css (hell/dunkel); nur als inline-`color` verwendet.
const C = {
  blue: 'var(--blue)',
  cyan: 'var(--cyan)',
  // Statussignale (Grün, Koralle, Rot) bleiben dem Status vorbehalten – Dateitypen nehmen Linienfarben.
  amber: 'var(--viz-5)',
  magenta: 'var(--magenta)',
  red: 'var(--viz-1)',
  green: 'var(--viz-4)',
  muted: 'var(--muted)',
  orange: 'var(--viz-5)',
}

const BY_EXT: Record<string, FileIcon> = {
  ts: { glyph: 'TS', color: C.blue },
  mts: { glyph: 'TS', color: C.blue },
  cts: { glyph: 'TS', color: C.blue },
  tsx: { glyph: '⚛', color: C.cyan },
  jsx: { glyph: '⚛', color: C.cyan },
  js: { glyph: 'JS', color: C.amber },
  mjs: { glyph: 'JS', color: C.amber },
  cjs: { glyph: 'JS', color: C.amber },
  json: { glyph: '{}', color: C.amber },
  jsonc: { glyph: '{}', color: C.amber },
  css: { glyph: '#', color: C.magenta },
  scss: { glyph: '#', color: C.magenta },
  less: { glyph: '#', color: C.magenta },
  html: { glyph: '<>', color: C.orange },
  vue: { glyph: 'V', color: C.green },
  svelte: { glyph: 'S', color: C.orange },
  md: { glyph: 'M↓', color: C.muted },
  mdx: { glyph: 'M↓', color: C.muted },
  yml: { glyph: '≡', color: C.red },
  yaml: { glyph: '≡', color: C.red },
  toml: { glyph: '≡', color: C.muted },
  sh: { glyph: '$', color: C.green },
  zsh: { glyph: '$', color: C.green },
  bash: { glyph: '$', color: C.green },
  py: { glyph: 'py', color: C.blue },
  go: { glyph: 'go', color: C.cyan },
  rs: { glyph: 'rs', color: C.orange },
  java: { glyph: 'J', color: C.red },
  kt: { glyph: 'K', color: C.magenta },
  swift: { glyph: 'sw', color: C.orange },
  sql: { glyph: 'db', color: C.amber },
  svg: { glyph: '◇', color: C.amber },
  pdf: { glyph: '▤', color: C.red },
  png: { glyph: '▣', color: C.magenta },
  jpg: { glyph: '▣', color: C.magenta },
  jpeg: { glyph: '▣', color: C.magenta },
  gif: { glyph: '▣', color: C.magenta },
  webp: { glyph: '▣', color: C.magenta },
  ico: { glyph: '▣', color: C.magenta },
  lock: { glyph: '⚿', color: C.muted },
  env: { glyph: '⚙', color: C.amber },
}

const BY_NAME: Record<string, FileIcon> = {
  'package.json': { glyph: '{}', color: 'var(--viz-3)' },
  'pnpm-lock.yaml': { glyph: '⚿', color: C.muted },
  'yarn.lock': { glyph: '⚿', color: C.muted },
  'package-lock.json': { glyph: '⚿', color: C.muted },
  dockerfile: { glyph: '◈', color: C.blue },
  makefile: { glyph: '⚒', color: C.muted },
  license: { glyph: '§', color: C.muted },
  '.gitignore': { glyph: '⎇', color: C.muted },
  '.env': { glyph: '⚙', color: C.amber },
  'claude.md': { glyph: '✻', color: C.orange },
}

const DEFAULT: FileIcon = { glyph: '·', color: C.muted }

export function fileIcon(path: string): FileIcon {
  const name = path.slice(path.lastIndexOf('/') + 1).toLowerCase()
  if (BY_NAME[name]) return BY_NAME[name]
  if (name.startsWith('.env')) return BY_NAME['.env']
  if (/^tsconfig.*\.json$/.test(name)) return { glyph: 'TS', color: C.muted }
  const ext = name.includes('.') ? name.slice(name.lastIndexOf('.') + 1) : ''
  return BY_EXT[ext] ?? DEFAULT
}
