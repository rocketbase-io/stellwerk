// .editorconfig lesen (https://spec.editorconfig.org) – eigener kleiner Parser, keine Abhängigkeit.
import { readFile } from 'node:fs/promises'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { isInside } from './guard'

export interface EditorConfig {
  indentStyle?: 'tab' | 'space'
  indentSize?: number
  tabWidth?: number
  endOfLine?: 'lf' | 'crlf'
  insertFinalNewline?: boolean
  trimTrailingWhitespace?: boolean
  charset?: string
}

export interface EditorConfigSection {
  glob: string
  props: Record<string, string>
}

export interface EditorConfigFile {
  root: boolean
  sections: EditorConfigSection[]
}

/** INI wie in der Spezifikation: Kommentare (# ;) nur als ganze Zeile, Schlüssel und Werte klein geschrieben. */
export function parseEditorConfig(text: string): EditorConfigFile {
  const out: EditorConfigFile = { root: false, sections: [] }
  let cur: EditorConfigSection | null = null
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim()
    if (!line || line.startsWith('#') || line.startsWith(';')) continue
    if (line.startsWith('[') && line.endsWith(']')) {
      cur = { glob: line.slice(1, -1), props: {} }
      out.sections.push(cur)
      continue
    }
    const eq = line.indexOf('=')
    if (eq <= 0) continue
    const key = line.slice(0, eq).trim().toLowerCase()
    const value = line.slice(eq + 1).trim()
    if (!key) continue
    if (cur) cur.props[key] = value.toLowerCase()
    else if (key === 'root') out.root = value.toLowerCase() === 'true'
  }
  return out
}

/** Index der passenden schließenden Klammer `}` ab `open`, -1 wenn keine. */
function closingBrace(glob: string, open: number): number {
  let depth = 0
  for (let i = open; i < glob.length; i++) {
    const c = glob[i]
    if (c === '\\') i++
    else if (c === '{') depth++
    else if (c === '}' && --depth === 0) return i
  }
  return -1
}

/** Teilt den Inhalt von `{…}` an Kommas der obersten Ebene. */
function splitTopLevel(body: string): string[] {
  const parts: string[] = []
  let depth = 0
  let start = 0
  for (let i = 0; i < body.length; i++) {
    const c = body[i]
    if (c === '\\') i++
    else if (c === '{') depth++
    else if (c === '}') depth--
    else if (c === ',' && depth === 0) {
      parts.push(body.slice(start, i))
      start = i + 1
    }
  }
  parts.push(body.slice(start))
  return parts
}

const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')

type Range = [number, number]

function translate(glob: string, ranges: Range[]): string {
  let re = ''
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i]
    if (c === '\\' && i + 1 < glob.length) {
      re += escapeRe(glob[++i])
    } else if (c === '*') {
      if (glob[i + 1] === '*') {
        i++
        if (glob[i + 1] === '/') {
          i++
          re += '(?:.*/)?' // `a/**/b` passt auch auf `a/b`
        } else re += '.*'
      } else re += '[^/]*'
    } else if (c === '?') {
      re += '[^/]'
    } else if (c === '[') {
      const close = glob.indexOf(']', i + 2)
      const body = close < 0 ? '' : glob.slice(i + 1, close)
      if (close < 0 || body.includes('/')) {
        re += '\\['
        continue
      }
      const neg = body[0] === '!' || body[0] === '^'
      const inner = (neg ? body.slice(1) : body).replace(/[\\\]^]/g, '\\$&')
      re += `[${neg ? '^' : ''}${inner}]`
      i = close
    } else if (c === '{') {
      const close = closingBrace(glob, i)
      if (close < 0) {
        re += '\\{'
        continue
      }
      const body = glob.slice(i + 1, close)
      const num = /^([+-]?\d+)\.\.([+-]?\d+)$/.exec(body)
      const alts = splitTopLevel(body)
      if (num) {
        const a = Number(num[1])
        const b = Number(num[2])
        ranges.push([Math.min(a, b), Math.max(a, b)])
        re += '([+-]?\\d+)'
      } else if (alts.length > 1) {
        re += `(?:${alts.map((p) => translate(p, ranges)).join('|')})`
      } else {
        re += `\\{${translate(body, ranges)}\\}`
      }
      i = close
    } else {
      re += escapeRe(c)
    }
  }
  return re
}

/**
 * Passt der Abschnitts-Glob auf `rel` (Pfad relativ zum Ordner der .editorconfig, mit `/`)?
 * Ohne `/` gilt der Glob für den Dateinamen in jeder Tiefe, mit `/` relativ zum Ordner.
 */
export function matchGlob(glob: string, rel: string): boolean {
  let g = glob
  if (!g.includes('/')) g = `**/${g}`
  else if (g.startsWith('/')) g = g.slice(1)
  const ranges: Range[] = []
  let re: RegExp
  try {
    re = new RegExp(`^${translate(g, ranges)}$`)
  } catch {
    return false
  }
  const m = re.exec(rel)
  if (!m) return false
  return ranges.every(([lo, hi], i) => {
    const n = Number(m[i + 1])
    return n >= lo && n <= hi
  })
}

/** Eigenschaften (Schlüssel → Wert) für `rel` aus einer Datei; spätere Abschnitte gewinnen. */
export function applySections(file: EditorConfigFile, rel: string, into: Record<string, string>): void {
  for (const s of file.sections) {
    if (!matchGlob(s.glob, rel)) continue
    for (const [k, v] of Object.entries(s.props)) into[k] = v
  }
}

const posInt = (v: string | undefined): number | undefined => {
  if (v === undefined || !/^\d+$/.test(v)) return undefined
  const n = Number(v)
  return n > 0 ? n : undefined
}

const bool = (v: string | undefined): boolean | undefined =>
  v === 'true' ? true : v === 'false' ? false : undefined

/** Rohwerte → EditorConfig. `unset` und unbekannte Werte fallen weg. */
export function toEditorConfig(props: Record<string, string>): EditorConfig {
  const p: Record<string, string> = {}
  for (const [k, v] of Object.entries(props)) if (v !== 'unset') p[k] = v
  const out: EditorConfig = {}
  if (p.indent_style === 'tab' || p.indent_style === 'space') out.indentStyle = p.indent_style
  const size = posInt(p.indent_size)
  const tab = posInt(p.tab_width) ?? size
  if (tab !== undefined) out.tabWidth = tab
  if (size !== undefined) out.indentSize = size
  else if ((p.indent_size === 'tab' || out.indentStyle === 'tab') && tab !== undefined) out.indentSize = tab
  if (p.end_of_line === 'lf' || p.end_of_line === 'crlf') out.endOfLine = p.end_of_line
  const fin = bool(p.insert_final_newline)
  if (fin !== undefined) out.insertFinalNewline = fin
  const trim = bool(p.trim_trailing_whitespace)
  if (trim !== undefined) out.trimTrailingWhitespace = trim
  if (p.charset) out.charset = p.charset
  return out
}

/**
 * .editorconfig für die Datei `rel` im Projektordner `root`: vom Ordner der Datei aufwärts bis einschließlich
 * `root` (nie darüber), Abbruch bei `root = true`. Nähere Dateien gewinnen.
 */
export async function editorConfigFor(root: string, rel: string): Promise<EditorConfig> {
  const base = resolve(root)
  const file = resolve(base, rel)
  if (!isInside(base, file) || file === base) return {}
  const found: { dir: string; cfg: EditorConfigFile }[] = []
  let dir = dirname(file)
  for (;;) {
    try {
      const cfg = parseEditorConfig(await readFile(join(dir, '.editorconfig'), 'utf8'))
      found.push({ dir, cfg })
      if (cfg.root) break
    } catch {
      // keine (lesbare) .editorconfig in diesem Ordner
    }
    if (dir === base) break
    const up = dirname(dir)
    if (up === dir || !isInside(base, up)) break
    dir = up
  }
  const props: Record<string, string> = {}
  for (let i = found.length - 1; i >= 0; i--) {
    const relToCfg = relative(found[i].dir, file).split(sep).join('/')
    applySections(found[i].cfg, relToCfg, props)
  }
  return toEditorConfig(props)
}
