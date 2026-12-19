// Brunos Textformat `.bru` (https://docs.usebruno.com/bru-lang): Blöcke aus Paaren, Text oder Listen. Beim Schreiben
// bleiben unbekannte Blöcke (Skripte, Tests, Dokumentation) an ihrem Platz und unverändert.

export interface Pair {
  name: string
  value: string
  enabled: boolean
}
export type Block =
  | { name: string; kind: 'pairs'; pairs: Pair[] }
  | { name: string; kind: 'text'; text: string }
  | { name: string; kind: 'list'; items: string[] }

const TEXT_BLOCKS = /^(body(:(json|text|xml|sparql|graphql|graphql:vars))?|script:[\w-]+|tests|docs)$/

export class BruError extends Error {
  constructor(readonly line: number) {
    super(`line ${line}`)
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
      const items = inner.map((x) => x.trim().replace(/,$/, '')).filter(Boolean)
      out.push({ name, kind: 'list', items })
    } else if (TEXT_BLOCKS.test(name))
      out.push({ name, kind: 'text', text: inner.map((x) => x.replace(/^ {1,2}/, '')).join('\n') })
    else out.push({ name, kind: 'pairs', pairs: parsePairs(inner, start) })
  }
  return out
}

function parsePairs(lines: string[], offset: number): Pair[] {
  const out: Pair[] = []
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i].trim()
    if (!line) continue
    const m = /^(~)?("(?:[^"\\]|\\.)*"|[^:]*?)\s*:\s?(.*)$/.exec(line)
    if (!m) throw new BruError(offset + i + 1)
    let value = m[3].trim()
    // Mehrzeilige Werte stehen zwischen '''.
    if (value.startsWith("'''")) {
      const first = value.slice(3)
      if (first.endsWith("'''")) value = first.slice(0, -3)
      else {
        const part = first ? [first] : []
        for (i += 1; i < lines.length && !lines[i].trimEnd().endsWith("'''"); i += 1)
          part.push(lines[i].replace(/^ {1,4}/, ''))
        if (i >= lines.length) throw new BruError(offset + i)
        const last = lines[i].trimEnd().slice(0, -3)
        if (last.trim()) part.push(last.replace(/^ {1,4}/, ''))
        value = part.join('\n')
      }
    }
    const name = m[2].startsWith('"') ? m[2].slice(1, -1).replace(/\\(["\\])/g, '$1') : m[2]
    out.push({ name, value, enabled: !m[1] })
  }
  return out
}

const quoted = (name: string): string =>
  /^[^\s:"{}~][^\s:"{}]*$/.test(name) || /^[\w@.()[\]$-]+$/.test(name)
    ? name
    : `"${name.replace(/(["\\])/g, '\\$1')}"`

const printValue = (value: string): string =>
  value.includes('\n')
    ? `'''\n${value
        .split('\n')
        .map((l) => `    ${l}`)
        .join('\n')}\n  '''`
    : value

export function printBru(blocks: readonly Block[]): string {
  const body = blocks.map((b) => {
    if (b.kind === 'list') return `${b.name} [\n${b.items.map((x) => `  ${x}`).join(',\n')}\n]`
    if (b.kind === 'text')
      return `${b.name} {\n${b.text
        .split('\n')
        .map((l) => (l ? `  ${l}` : ''))
        .join('\n')}\n}`
    const pairs = b.pairs.map(
      (p) => `  ${p.enabled ? '' : '~'}${quoted(p.name)}: ${printValue(p.value)}`.trimEnd() + '\n',
    )
    return `${b.name} {\n${pairs.join('')}}`
  })
  return `${body.join('\n\n')}\n`
}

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
    next.kind === 'pairs' ? !next.pairs.length : next.kind === 'text' ? !next.text : !next.items.length
  const at = blocks.findIndex((b) => b.name === next.name)
  if (at < 0) return empty ? [...blocks] : [...blocks, next]
  return empty ? blocks.filter((_, i) => i !== at) : blocks.map((b, i) => (i === at ? next : b))
}
