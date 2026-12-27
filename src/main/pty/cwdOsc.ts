// Arbeitsverzeichnis aus der Ausgabe der Shell. Windows gibt den Ordner eines fremden Prozesses nicht her; die Shell
// meldet ihn deshalb bei jedem Prompt selbst (`promptHook` in `env.ts`), als Escape-Sequenz, die xterm übergeht.
import { uriPath } from '@shared/paths'

/** Länger wird kein Pfad; ein angefangenes Stück darüber hinaus ist keine Meldung. */
const MAX_PENDING = 4096

// OSC 9;9 (ConEmu, Windows Terminal), OSC 7 (`file://host/pfad`) und OSC 633;P;Cwd= (VS Code); Ende mit BEL oder ESC \.
// eslint-disable-next-line no-control-regex
const REPORT = /\x1b\](?:9;9;|(7);|(633);P;Cwd=)([^\x07\x1b]*)(?:\x07|\x1b\\)/g

function decode(kind: '9' | '7' | '633', value: string): string | null {
  if (kind === '9') return value.replace(/^"(.*)"$/, '$1') || null
  if (kind === '633')
    // VS Code schützt `\` und `;` (`\\`, `\x3b`).
    return value.replace(/\\(\\|x([0-9a-fA-F]{2}))/g, (_m, c: string, hex?: string) =>
      hex ? String.fromCharCode(parseInt(hex, 16)) : c,
    )
  const m = /^file:\/\/[^/]*(\/.*)$/.exec(value)
  if (!m) return null
  const p = uriPath(m[1])
  // `/C:/x` → `C:\x`; Pfade anderer Systeme bleiben, wie sie sind.
  return /^[A-Za-z]:/.test(p) ? p.replace(/\//g, '\\') : p
}

/** Liest die Meldungen aus dem Datenstrom, auch wenn eine über zwei Stücke verteilt ankommt. */
export class CwdScanner {
  private pending = ''

  /** Zuletzt gemeldeter Ordner in diesem Stück, sonst null. */
  push(chunk: string): string | null {
    const text = this.pending + chunk
    let found: string | null = null
    let end = 0
    for (const m of text.matchAll(REPORT)) {
      found = decode(m[1] ? '7' : m[2] ? '633' : '9', m[3]) ?? found
      end = m.index + m[0].length
    }
    // Angefangene Sequenz am Ende aufheben (auch ein einzelnes ESC: das `]` kann im nächsten Stück stehen).
    const start = text.lastIndexOf('\x1b]', text.length)
    const open = start >= end ? start : text.endsWith('\x1b') ? text.length - 1 : -1
    this.pending = open >= 0 && text.length - open <= MAX_PENDING ? text.slice(open) : ''
    return found
  }
}
