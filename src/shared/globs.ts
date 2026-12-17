/**
 * Dateifilter der Projektsuche: kommagetrennt, z. B. `*.ts, src/, test`. Ergebnis sind Muster ab dem Projektordner
 * mit `**`, gleich verstanden von git (`:(glob)`) und ripgrep.
 */
export function expandGlobs(input: string): string[] {
  const out: string[] = []
  for (const raw of input.split(',')) {
    const t = raw.trim().replace(/^\.\//, '').replace(/^!+/, '')
    if (!t || t === '/') continue
    const dirOnly = t.endsWith('/')
    const core = t.replace(/^\/+|\/+$/g, '')
    // Ohne Schrägstrich in der Mitte (oder am Anfang) gilt das Muster in jeder Tiefe.
    const base = t.startsWith('/') || core.includes('/') || core === '**' ? core : `**/${core}`
    if (!dirOnly) out.push(base)
    if (!base.endsWith('**')) out.push(`${base}/**`)
  }
  return [...new Set(out)]
}
