let texts: Record<string, string> = {}
let lang = 'en'

export function setTexts(t: Record<string, string>, language: string): void {
  texts = t
  lang = language
}

/** Text aus den Locales des Plugins; `{name}` wird aus `vars` ersetzt. */
export function t(key: string, vars: Record<string, string | number> = {}): string {
  return (texts[key] ?? key).replace(/\{(\w+)\}/g, (m, k: string) =>
    k in vars
      ? typeof vars[k] === 'number'
        ? (vars[k] as number).toLocaleString(lang)
        : String(vars[k])
      : m,
  )
}

export const num = (n: number): string => n.toLocaleString(lang)

export const duration = (ms: number): string =>
  ms < 1000
    ? `${Math.max(1, Math.round(ms))} ms`
    : `${(ms / 1000).toLocaleString(lang, { maximumFractionDigits: 2 })} s`
