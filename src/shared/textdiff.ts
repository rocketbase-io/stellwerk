// Text-Vergleiche ohne Abhängigkeiten – läuft in Main und Renderer.

/** Schneller, stabiler Hash (zwei FNV-1a-Varianten à 32 Bit, als 16 Hex-Zeichen) – keine Kryptografie. */
export function contentHash(s: string): string {
  let h1 = 0x811c9dc5
  let h2 = 0x01000193 ^ s.length
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i)
    h1 = Math.imul(h1 ^ c, 0x01000193)
    h2 = Math.imul(h2 ^ c, 0x5bd1e995)
    h2 ^= h2 >>> 15
  }
  h1 ^= h1 >>> 13
  h1 = Math.imul(h1, 0x85ebca6b)
  h1 ^= h1 >>> 16
  h2 = Math.imul(h2 ^ (h2 >>> 13), 0xc2b2ae35)
  h2 ^= h2 >>> 16
  return (h1 >>> 0).toString(16).padStart(8, '0') + (h2 >>> 0).toString(16).padStart(8, '0')
}

export interface TextEdit {
  start: number
  end: number
  text: string
}

const isHigh = (c: number): boolean => c >= 0xd800 && c <= 0xdbff
const isLow = (c: number): boolean => c >= 0xdc00 && c <= 0xdfff

/**
 * Kleinste zusammenhängende Ersetzung: `oldText[start, end)` → `text` ergibt `newText`. null, wenn gleich.
 * Grenzen zerschneiden weder Surrogatpaare noch `\r\n`.
 */
export function minimalEdit(oldText: string, newText: string): TextEdit | null {
  if (oldText === newText) return null
  const la = oldText.length
  const lb = newText.length
  const max = Math.min(la, lb)
  let p = 0
  while (p < max && oldText.charCodeAt(p) === newText.charCodeAt(p)) p++
  if (p > 0) {
    const prev = oldText.charCodeAt(p - 1)
    if (isHigh(prev)) p--
    else if (prev === 13 && (oldText.charCodeAt(p) === 10 || newText.charCodeAt(p) === 10)) p--
  }
  let s = 0
  while (s < max - p && oldText.charCodeAt(la - 1 - s) === newText.charCodeAt(lb - 1 - s)) s++
  if (s > 0) {
    const first = oldText.charCodeAt(la - s)
    if (isLow(first)) s--
    else if (first === 10 && (oldText.charCodeAt(la - s - 1) === 13 || newText.charCodeAt(lb - s - 1) === 13))
      s--
  }
  return { start: p, end: la - s, text: newText.slice(p, lb - s) }
}

export interface LineChange {
  kind: 'added' | 'modified' | 'deleted'
  /** 1-basiert, Zeilen der neuen Datei, inklusive. Bei 'deleted': Zeile, nach der gelöscht wurde (0 = vor der ersten). */
  start: number
  end: number
}

/** Abbruch, wenn der Diff mehr Bearbeitungsschritte bräuchte. */
const MAX_D = 2000

/**
 * Myers O(ND): markiert gelöschte Zeilen in `a` und eingefügte in `b`. null, wenn D > maxD.
 * Je Schritt d wird nur der Ausschnitt [-d, d] von V gemerkt (Speicher ~ D²).
 */
function myers(a: string[], b: string[], maxD: number): { del: Uint8Array; ins: Uint8Array } | null {
  const n = a.length
  const m = b.length
  const off = n + m + 1
  const v = new Int32Array(2 * off + 1)
  const trace: Int32Array[] = []
  const limit = Math.min(n + m, maxD)
  for (let d = 0; d <= limit; d++) {
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && v[off + k - 1] < v[off + k + 1]) ? v[off + k + 1] : v[off + k - 1] + 1
      let y = x - k
      while (x < n && y < m && a[x] === b[y]) {
        x++
        y++
      }
      v[off + k] = x
      if (x >= n && y >= m) {
        trace.push(v.slice(off - d, off + d + 1))
        return backtrack(trace, n, m)
      }
    }
    trace.push(v.slice(off - d, off + d + 1))
  }
  return null
}

function backtrack(trace: Int32Array[], n: number, m: number): { del: Uint8Array; ins: Uint8Array } {
  const del = new Uint8Array(n)
  const ins = new Uint8Array(m)
  let x = n
  let y = m
  for (let d = trace.length - 1; d > 0; d--) {
    const prev = trace[d - 1]
    const at = (k: number): number => prev[k + d - 1]
    const k = x - y
    const down = k === -d || (k !== d && at(k - 1) < at(k + 1))
    const pk = down ? k + 1 : k - 1
    const px = at(pk)
    const py = px - pk
    if (down) ins[py] = 1
    else del[px] = 1
    x = px
    y = py
  }
  return { del, ins }
}

/**
 * Zeilen-Diff für Änderungsmarker am Rand (wie VS Code): Lösch- und Einfügeblock nebeneinander → 'modified'
 * für min(Anzahl) Zeilen, Überhang als 'added' bzw. ein 'deleted'-Marker. null bei zu großen/teuren Diffs.
 */
export function lineChanges(oldLines: string[], newLines: string[], maxLines = 20000): LineChange[] | null {
  if (oldLines.length > maxLines || newLines.length > maxLines) return null
  let pre = 0
  const max = Math.min(oldLines.length, newLines.length)
  while (pre < max && oldLines[pre] === newLines[pre]) pre++
  let suf = 0
  while (suf < max - pre && oldLines[oldLines.length - 1 - suf] === newLines[newLines.length - 1 - suf]) suf++
  const a = oldLines.slice(pre, oldLines.length - suf)
  const b = newLines.slice(pre, newLines.length - suf)
  if (a.length === 0 && b.length === 0) return []
  const r = myers(a, b, MAX_D)
  if (!r) return null
  const out: LineChange[] = []
  let i = 0
  let j = 0
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && !r.del[i] && !r.ins[j]) {
      i++
      j++
      continue
    }
    const j0 = j
    let dels = 0
    for (;;) {
      if (i < a.length && r.del[i]) {
        i++
        dels++
      } else if (j < b.length && r.ins[j]) j++
      else break
    }
    const adds = j - j0
    const base = pre + j0 // Zeilen der neuen Datei vor dem Block
    const mod = Math.min(dels, adds)
    if (mod > 0) out.push({ kind: 'modified', start: base + 1, end: base + mod })
    if (adds > mod) out.push({ kind: 'added', start: base + mod + 1, end: base + adds })
    else if (dels > mod) out.push({ kind: 'deleted', start: base + mod, end: base + mod })
  }
  return out
}

/** 1-basierte Zeile (im neuen Text) der ersten Änderung, null wenn gleich. */
export function firstChangedLine(oldText: string, newText: string): number | null {
  const e = minimalEdit(oldText, newText)
  if (!e) return null
  let line = 1
  for (let i = 0; i < e.start; i++) if (newText.charCodeAt(i) === 10) line++
  return line
}

/** Änderungsblock zwischen zwei Ständen (0-basiert, Ende exklusiv): alte Zeilen [oldStart, oldEnd) → neue [newStart, newEnd). */
export interface DiffBlock {
  oldStart: number
  oldEnd: number
  newStart: number
  newEnd: number
}

/** Änderungsblöcke alt → neu; null bei zu großen Diffs. */
export function diffBlocks(oldLines: string[], newLines: string[]): DiffBlock[] | null {
  let pre = 0
  const max = Math.min(oldLines.length, newLines.length)
  while (pre < max && oldLines[pre] === newLines[pre]) pre++
  let suf = 0
  while (suf < max - pre && oldLines[oldLines.length - 1 - suf] === newLines[newLines.length - 1 - suf]) suf++
  const a = oldLines.slice(pre, oldLines.length - suf)
  const b = newLines.slice(pre, newLines.length - suf)
  if (a.length === 0 && b.length === 0) return []
  const r = myers(a, b, MAX_D)
  if (!r) return null
  const out: DiffBlock[] = []
  let i = 0
  let j = 0
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && !r.del[i] && !r.ins[j]) {
      i++
      j++
      continue
    }
    const i0 = i
    const j0 = j
    for (;;) {
      if (i < a.length && r.del[i]) i++
      else if (j < b.length && r.ins[j]) j++
      else break
    }
    out.push({ oldStart: pre + i0, oldEnd: pre + i, newStart: pre + j0, newEnd: pre + j })
  }
  return out
}

/**
 * Ausgewählte Zeilen auf den alten Stand zurücksetzen (wie „Rollback Lines“ in IntelliJ): jeder Änderungsblock,
 * der die Zeilen `from`..`to` (1-basiert, im neuen Text) berührt, wird durch die alten Zeilen ersetzt. Ein reiner
 * Löschblock zählt, wenn er direkt an der Auswahl liegt. null = nichts zu tun oder Diff zu groß.
 */
export function revertLines(oldText: string, newText: string, from: number, to: number): string | null {
  const eol = newText.includes('\r\n') ? '\r\n' : '\n'
  const oldLines = oldText.split(/\r?\n/)
  const newLines = newText.split(/\r?\n/)
  const blocks = diffBlocks(oldLines, newLines)
  if (!blocks) return null
  const lo = from - 1
  const hi = to // exklusiv, 0-basiert
  const hit = blocks.filter((b) =>
    b.newStart === b.newEnd ? b.newStart >= lo && b.newStart <= hi : b.newStart < hi && b.newEnd > lo,
  )
  if (!hit.length) return null
  const out = [...newLines]
  // Von hinten ersetzen, damit die Zeilennummern davor stimmen.
  for (const b of [...hit].reverse())
    out.splice(b.newStart, b.newEnd - b.newStart, ...oldLines.slice(b.oldStart, b.oldEnd))
  return out.join(eol)
}
