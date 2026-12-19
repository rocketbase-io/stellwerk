// Brunos Textformat `.bru` (https://docs.usebruno.com/bru-lang): Blöcke aus Paaren, Text oder Listen. Beim Schreiben
// bleiben unbekannte Blöcke (Skripte, Tests, Dokumentation) an ihrem Platz und unverändert.

export interface Pair {
  name: string
  value: string
  enabled: boolean
  /** Anmerkungen darüber (`@description(…)`, `@number`), unverändert. */
  notes?: string
}
export type Block =
  | { name: string; kind: 'pairs'; pairs: Pair[] }
  | { name: string; kind: 'text'; text: string }
  /** `notes`: Anmerkungen über einem Eintrag. */
  | { name: string; kind: 'list'; items: string[]; notes?: Record<string, string> }
  /** Block, den stellwerk nicht auswertet (Beispiele, WebSocket, gRPC …): Zeilen, wie sie dastehen. */
  | { name: string; kind: 'raw'; raw: string }
  /** Einzelne Angabe außerhalb eines Blocks, etwa `extends: Basis`. */
  | { name: string; kind: 'line'; value: string }

const TEXT_BLOCKS = /^(body(:(json|text|xml|sparql|graphql|graphql:vars))?|script:[\w-]+|tests|docs)$/
const PAIR_BLOCKS =
  /^(meta|get|post|put|patch|delete|head|options|trace|connect|http|query|params:\w+|headers|auth(:\w+)?|body:(form-urlencoded|multipart-form)|vars(:(pre-request|post-response))?|assert)$/

export class BruError extends Error {
  readonly line: number
  constructor(line: number) {
    super(`line ${line}`)
    this.line = line
  }
}

export function parseBru(source: string): Block[] {
  const lines = source.replace(/^\uFEFF/, '').split(/\r?\n/)
  const out: Block[] = []
  let i = 0
  while (i < lines.length) {
    const line = lines[i]
    if (!line.trim()) {
      i += 1
      continue
    }
    const single = /^([a-z]+): +(.*[^{[\s])\s*$/.exec(line)
    if (single) {
      out.push({ name: single[1], kind: 'line', value: single[2] })
      i += 1
      continue
    }
    const m = /^([\w:-]+)\s*([{[])\s*([}\]])?\s*$/.exec(line)
    if (!m) throw new BruError(i + 1)
    const [, name, open, closed] = m
    const start = i + 1
    const inner: string[] = []
    if (!closed) {
      const end = open === '{' ? '}' : ']'
      for (i += 1; i < lines.length && lines[i].trimEnd() !== end; i += 1) inner.push(lines[i])
      if (i >= lines.length) throw new BruError(start)
    }
    i += 1
    if (open === '[') {
      out.push({ name, kind: 'list', ...parseList(inner, start) })
    } else if (TEXT_BLOCKS.test(name))
      out.push({ name, kind: 'text', text: inner.map((x) => x.replace(/^ {1,2}/, '')).join('\n') })
    else if (PAIR_BLOCKS.test(name)) out.push({ name, kind: 'pairs', pairs: parsePairs(inner, start) })
    else out.push({ name, kind: 'raw', raw: inner.join('\n') })
  }
  return out
}

const dedent = (line: string): string => line.replace(/^ {1,4}/, '')

/** Anmerkung ab Zeile `i` (`@number`, `@description(…)`); die Form mit ''' geht über mehrere Zeilen. */
function readNote(lines: string[], i: number, offset: number): { text: string; last: number } | null {
  const line = lines[i].trim()
  if (!/^@\w+(\(|$)/.test(line)) return null
  let last = i
  if (/^@\w+\('''/.test(line) && !/'''\)$/.test(line.slice(line.indexOf("'''") + 3))) {
    do {
      last += 1
      if (last >= lines.length) throw new BruError(offset + last)
    } while (!lines[last].trimEnd().endsWith("''')"))
  }
  const text = lines
    .slice(i, last + 1)
    .map((l) => l.trimEnd())
    .join('\n')
  return { text, last }
}

function parseList(lines: string[], offset: number): { items: string[]; notes?: Record<string, string> } {
  const items: string[] = []
  const notes: Record<string, string> = {}
  let above: string[] = []
  for (let i = 0; i < lines.length; i += 1) {
    const item = lines[i].trim().replace(/,$/, '')
    if (!item) continue
    const note = readNote(lines, i, offset)
    if (note) {
      above.push(note.text)
      i = note.last
      continue
    }
    items.push(item)
    if (above.length) notes[item] = above.join('\n')
    above = []
  }
  return Object.keys(notes).length ? { items, notes } : { items }
}

function parsePairs(lines: string[], offset: number): Pair[] {
  const out: Pair[] = []
  let notes: string[] = []
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i].trim()
    if (!line) continue
    const note = readNote(lines, i, offset)
    if (note) {
      notes.push(note.text)
      i = note.last
      continue
    }
    const m = /^(~)?("(?:[^"\\]|\\.)*"|[^:]*?)\s*:\s?(.*)$/.exec(line)
    if (!m) throw new BruError(offset + i + 1)
    let value = m[3].trim()
    if (value === '[') {
      // Liste als Wert, etwa `tags`: bleibt Text über mehrere Zeilen.
      const items: string[] = []
      for (i += 1; i < lines.length && lines[i].trim() !== ']'; i += 1) items.push(lines[i].trim())
      if (i >= lines.length) throw new BruError(offset + i)
      value = `[\n${items.join('\n')}\n]`
    } else if (value.startsWith("'''")) {
      // Mehrzeilige Werte stehen zwischen '''; dahinter darf noch die Art des Inhalts folgen.
      const first = value.slice(3)
      const closing = /^(.*)'''(\s*@contentType\([^)]*\))?\s*$/
      const one = closing.exec(first)
      if (one) value = one[1] + (one[2] ?? '')
      else {
        const part = first ? [first] : []
        for (i += 1; i < lines.length && !closing.test(lines[i]); i += 1) part.push(dedent(lines[i]))
        if (i >= lines.length) throw new BruError(offset + i)
        const last = closing.exec(lines[i])!
        if (last[1].trim()) part.push(dedent(last[1]))
        value = part.join('\n') + (last[2] ?? '')
      }
    }
    const name = m[2].startsWith('"') ? m[2].slice(1, -1).replace(/\\(["\\])/g, '$1') : m[2]
    out.push({ name, value, enabled: !m[1], ...(notes.length ? { notes: notes.join('\n') } : {}) })
    notes = []
  }
  if (notes.length) throw new BruError(offset + lines.length)
  return out
}

const quoted = (name: string): string =>
  /^[^\s:"{}~@][^\s:"{}]*$/.test(name) ? name : `"${name.replace(/(["\\])/g, '\\$1')}"`

function printValue(value: string): string {
  // Sähe sonst aus wie der Anfang einer Liste.
  if (value.trim() === '[') return `'''['''`
  if (!value.includes('\n')) return value
  const list = /^\[\n([\s\S]*)\n\]$/.exec(value)
  if (list && !/[{"]/.test(list[1]))
    return `[\n${list[1]
      .split('\n')
      .map((l) => `    ${l}`)
      .join('\n')}\n  ]`
  const [, text, type] = /^([\s\S]*?)(\s*@contentType\([^)]*\))?$/.exec(value)!
  const body = text
    .split('\n')
    .map((l) => (l ? `    ${l}` : ''))
    .join('\n')
  return `'''\n${body}\n  '''${type ?? ''}`
}

function printBlock(b: Block): string {
  switch (b.kind) {
    case 'line':
      return `${b.name}: ${b.value}`
    case 'raw':
      return b.raw ? `${b.name} {\n${b.raw}\n}` : `${b.name} {\n}`
    case 'list':
      return `${b.name} [\n${b.items
        .map((x) => (b.notes?.[x] ? `${b.notes[x]}\n  ${x}` : `  ${x}`))
        .join(',\n')}\n]`
    case 'text':
      return `${b.name} {\n${b.text
        .split('\n')
        .map((l) => (l ? `  ${l}` : ''))
        .join('\n')}\n}`
    case 'pairs':
      return `${b.name} {\n${b.pairs
        .map((p) => {
          const line = `  ${p.enabled ? '' : '~'}${quoted(p.name)}: ${printValue(p.value)}`.trimEnd()
          return `${p.notes ? `${p.notes}\n` : ''}${line}\n`
        })
        .join('')}}`
  }
}

/** Vergleichbare Form: Ränder von Werten kennt das Format nicht. */
const canonical = (blocks: readonly Block[]): string =>
  JSON.stringify(
    blocks.map((b) =>
      b.kind === 'pairs'
        ? [b.name, b.pairs.map((p) => [p.name, p.value.trim(), p.enabled, p.notes ?? ''])]
        : b,
    ),
  )

/**
 * Wie `printBru`, aber `null`, wenn die Datei danach anders gelesen würde (Werte, für die das Format keine Schreibweise
 * hat). Lieber nicht speichern als etwas, das sich nicht mehr öffnen lässt.
 */
export function printSafely(blocks: readonly Block[]): string | null {
  const text = printBru(blocks)
  try {
    return canonical(parseBru(text)) === canonical(blocks) ? text : null
  } catch {
    return null
  }
}

export const printBru = (blocks: readonly Block[]): string => `${blocks.map(printBlock).join('\n\n')}\n`

// ---------- Zugriff ----------

export const pairsOf = (blocks: readonly Block[], name: string): Pair[] => {
  const b = blocks.find((x) => x.name === name)
  return b?.kind === 'pairs' ? b.pairs : []
}
export const textOf = (blocks: readonly Block[], name: string): string => {
  const b = blocks.find((x) => x.name === name)
  return b?.kind === 'text' ? b.text : ''
}
export const valueOf = (pairs: readonly Pair[], name: string): string =>
  pairs.find((p) => p.name === name && p.enabled)?.value ?? ''

/** Ersetzt einen Block an seinem Platz, hängt ihn sonst an; leer = entfernen. */
export function withBlock(blocks: readonly Block[], next: Block): Block[] {
  const empty =
    (next.kind === 'pairs' && !next.pairs.length) ||
    (next.kind === 'text' && !next.text) ||
    (next.kind === 'list' && !next.items.length)
  const at = blocks.findIndex((b) => b.name === next.name)
  if (at < 0) return empty ? [...blocks] : [...blocks, next]
  return empty ? blocks.filter((_, i) => i !== at) : blocks.map((b, i) => (i === at ? next : b))
}
