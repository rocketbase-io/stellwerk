/** Quotet einen Wert für POSIX-Shells. */
export function shQuote(s: string): string {
  return /^[\w@%+=:,./-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`
}

// PowerShell nimmt neben ' auch die typografischen Zeichen als Ende eines Textes in einfachen Anführungszeichen.
const PS_QUOTES = /['\u2018\u2019\u201A\u201B]/g

/**
 * Quotet einen Wert für PowerShell (Windows PowerShell 5.1 und pwsh). Ohne Anführungszeichen bleibt nur, was dort
 * sicher ein einzelnes Argument ist: kein `@` (Splatting), kein `-x.y` (5.1 trennt am Punkt), kein `,` (Liste).
 * Der leere Text geht nicht: 5.1 lässt leere Argumente an Programme weg – Aufrufer müssen das vermeiden.
 */
export function psQuote(s: string): string {
  if (/^[A-Za-z0-9_][\w+=:./\\-]*$/.test(s) || /^--?[A-Za-z][\w-]*(=[\w+:/\\-]*)?$/.test(s)) return s
  return `'${s.replace(PS_QUOTES, (q) => q + q)}'`
}

/** Quotet für die Shell der Tabs: PowerShell unter Windows, sonst POSIX. */
export const quoteArg = (s: string, platform: string): string =>
  platform === 'win32' ? psQuote(s) : shQuote(s)

/**
 * Befehlszeile für die Shell der Tabs aus Programm und Argumenten. PowerShell hält einen Text in Anführungszeichen am
 * Zeilenanfang für einen Ausdruck, nicht für ein Programm – dort gehört der Aufrufoperator `&` davor.
 */
export function commandLine(program: string, args: string[], platform: string): string {
  const prog = quoteArg(program, platform)
  const head = platform === 'win32' && prog !== program ? `& ${prog}` : prog
  return [head, ...args.map((a) => quoteArg(a, platform))].join(' ')
}

/**
 * Pfad einer hineingezogenen oder eingefügten Datei für die Eingabezeile. Windows: doppelte Anführungszeichen, weil
 * PowerShell, cmd und Claude sie gleich lesen (in Dateinamen kommen dort weder `"` noch `$`-Auswertung am Stück vor).
 */
export function pastePath(path: string, platform: string): string {
  if (platform === 'win32') return /^[\w.:\\/-]+$/.test(path) ? path : `"${path.replace(/[`$"]/g, '`$&')}"`
  return path.replace(/([^\w@%+=:,./-])/g, '\\$1')
}
