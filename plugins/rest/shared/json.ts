// JSON, ohne Zahlen zu verändern: `JSON.parse` rundet große Kennungen (1234567890123456789 → …800).

/** Wie `JSON.parse`, aber ganze Zahlen, die JavaScript nicht genau darstellen kann, bleiben Text. */
export function parseJson(text: string): unknown {
  const keep = (_key: string, value: unknown, context?: { source?: string }): unknown =>
    typeof value === 'number' && !Number.isSafeInteger(value) && /^-?\d+$/.test(context?.source ?? '')
      ? context!.source
      : value
  return JSON.parse(text, keep as (key: string, value: unknown) => unknown)
}

/** Rückt JSON neu ein und lässt jede Angabe, wie sie dasteht; ungültiges JSON kommt unverändert zurück. */
export function formatJson(text: string): string {
  try {
    JSON.parse(text)
  } catch {
    return text
  }
  let out = ''
  let depth = 0
  const line = (): string => `\n${'  '.repeat(depth)}`
  const tokens = text.match(/"(?:[^"\\]|\\.)*"|[[\]{}:,]|[^\s[\]{}:,"]+/g) ?? []
  tokens.forEach((t, i) => {
    if (t === '{' || t === '[') {
      const empty = tokens[i + 1] === '}' || tokens[i + 1] === ']'
      depth += 1
      out += empty ? t : t + line()
    } else if (t === '}' || t === ']') {
      depth -= 1
      const empty = tokens[i - 1] === '{' || tokens[i - 1] === '['
      out += empty ? t : line() + t
    } else if (t === ',') out += `,${line()}`
    else out += t === ':' ? ': ' : t
  })
  return out
}
