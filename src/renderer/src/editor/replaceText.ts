// Ersetzen im Text (rein, ohne Monaco) – für „Ersetzen im Projekt“.
import type { SearchOptions } from '@shared/types'

/** Wie die Suche im Main-Prozess (`buildMatcher`), aber global für `String.replace`. */
export function replaceMatcher(o: SearchOptions): RegExp | null {
  let src = o.regex ? o.query : o.query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  if (o.wholeWord) src = `\\b(?:${src})\\b`
  try {
    return new RegExp(src, o.caseSensitive ? 'gm' : 'gim')
  } catch {
    return null
  }
}

/** Ersetzt alle Treffer in `text`. Ohne Regex wird `replacement` wörtlich eingesetzt ($ hat keine Bedeutung). */
export function replaceAllIn(
  text: string,
  re: RegExp,
  replacement: string,
  regex: boolean,
): { text: string; count: number } {
  let count = 0
  re.lastIndex = 0
  const next = text.replace(re, (...args: unknown[]) => {
    count++
    if (!regex) return replacement
    // $1 … $9, $& wie String.replace – über eine zweite, lokale Ersetzung auf dem Treffer.
    const match = args[0] as string
    const groups = args.slice(1, -2) as (string | undefined)[]
    return replacement.replace(/\$(\$|&|\d{1,2})/g, (_m, g: string) => {
      if (g === '$') return '$'
      if (g === '&') return match
      return groups[Number(g) - 1] ?? ''
    })
  })
  return { text: next, count }
}
