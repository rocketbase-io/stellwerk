// Kleiner PDF-Schreiber für die Formen des Diagramms: Vektoren, Text in den PDF-Grundschriften (Helvetica, Courier),
// eine Seite in der Größe des Diagramms. Ohne Abhängigkeiten; Zeichen außerhalb von WinAnsi werden ersetzt.
import { FONTS, type Box, type PathCmd } from './model'
import type { Palette, Prim, Role } from './scene'

/** Breiten (1/1000 em) von Helvetica und Helvetica-Bold für ASCII 32–126 (aus den AFM-Dateien von Adobe). */
const HELV = [
  278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556,
  556, 556, 556, 556, 556, 278, 278, 584, 584, 584, 556, 1015, 667, 667, 722, 722, 667, 611, 778, 722, 278,
  500, 667, 556, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469,
  556, 333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556, 556, 556, 333, 500,
  278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584,
]
const HELV_BOLD = [
  278, 333, 474, 556, 556, 889, 722, 238, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556,
  556, 556, 556, 556, 556, 333, 333, 584, 584, 584, 611, 975, 722, 722, 722, 722, 667, 611, 778, 722, 278,
  556, 722, 611, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 333, 278, 333, 584,
  556, 333, 556, 611, 556, 611, 556, 333, 611, 611, 278, 278, 556, 278, 889, 611, 611, 611, 611, 389, 556,
  333, 611, 556, 778, 556, 556, 500, 389, 280, 389, 584,
]

/** Unicode → WinAnsi für die Zeichen zwischen 0x80 und 0x9F. */
const WIN: Record<string, number> = {
  '€': 0x80,
  '‚': 0x82,
  ƒ: 0x83,
  '„': 0x84,
  '…': 0x85,
  '†': 0x86,
  '‡': 0x87,
  ˆ: 0x88,
  '‰': 0x89,
  Š: 0x8a,
  '‹': 0x8b,
  Œ: 0x8c,
  Ž: 0x8e,
  '‘': 0x91,
  '’': 0x92,
  '“': 0x93,
  '”': 0x94,
  '•': 0x95,
  '–': 0x96,
  '—': 0x97,
  '˜': 0x98,
  '™': 0x99,
  š: 0x9a,
  '›': 0x9b,
  œ: 0x9c,
  ž: 0x9e,
  Ÿ: 0x9f,
}

/** Text als WinAnsi-Bytes; Pfeile werden zu „->“, Unbekanntes zu „?“. */
export function winAnsi(text: string): number[] {
  const out: number[] = []
  for (const ch of text.replace(/→/g, '->')) {
    const c = ch.codePointAt(0)!
    if (WIN[ch] !== undefined) out.push(WIN[ch])
    else if ((c >= 32 && c < 127) || (c >= 160 && c < 256)) out.push(c)
    else out.push(63)
  }
  return out
}

/** Breite in Punkten. */
export function textWidth(bytes: number[], family: 'sans' | 'mono', bold: boolean, size: number): number {
  if (family === 'mono') return bytes.length * 0.6 * size
  const table = bold ? HELV_BOLD : HELV
  return bytes.reduce((s, b) => s + (b >= 32 && b < 127 ? table[b - 32] : 556), 0) * (size / 1000)
}

const str = (bytes: number[]): string =>
  `(${bytes
    .map((b) =>
      b === 40 || b === 41 || b === 92
        ? `\\${String.fromCharCode(b)}`
        : b < 32 || b > 126
          ? `\\${b.toString(8).padStart(3, '0')}`
          : String.fromCharCode(b),
    )
    .join('')})`

const n = (v: number): string => String(Math.round(v * 100) / 100)

/** Farbe aus `#rgb`, `#rrggbb` oder `rgb()/rgba()`; Deckkraft wird gegen `under` gemischt. */
export function rgb(color: string, under: [number, number, number] = [1, 1, 1]): [number, number, number] {
  let r = 0
  let g = 0
  let b = 0
  let a = 1
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(color.trim())
  if (hex) {
    const h = hex[1].length === 3 ? [...hex[1]].map((c) => c + c).join('') : hex[1]
    r = parseInt(h.slice(0, 2), 16)
    g = parseInt(h.slice(2, 4), 16)
    b = parseInt(h.slice(4, 6), 16)
  } else {
    const m = /rgba?\(([^)]+)\)/.exec(color)
    if (m) {
      const parts = m[1].split(/[\s,/]+/).filter(Boolean)
      ;[r, g, b] = parts.slice(0, 3).map(Number)
      if (parts[3] !== undefined) a = parts[3].endsWith('%') ? parseFloat(parts[3]) / 100 : Number(parts[3])
    }
  }
  const mix = (v: number, u: number): number => (v / 255) * a + u * (1 - a)
  return [mix(r, under[0]), mix(g, under[1]), mix(b, under[2])]
}

const color = (c: [number, number, number], op: 'rg' | 'RG'): string => `${c.map(n).join(' ')} ${op}`

function path(d: PathCmd[]): string {
  return d
    .map((c) =>
      c[0] === 'C'
        ? `${c
            .slice(1)
            .map((v) => n(v as number))
            .join(' ')} c`
        : `${n(c[1])} ${n(c[2])} ${c[0] === 'M' ? 'm' : 'l'}`,
    )
    .join(' ')
}

function roundRect(x: number, y: number, w: number, h: number, r: number): string {
  if (!r) return `${n(x)} ${n(y)} ${n(w)} ${n(h)} re`
  const k = 0.5523 * r
  return (
    path([
      ['M', x + r, y],
      ['L', x + w - r, y],
      ['C', x + w - r + k, y, x + w, y + r - k, x + w, y + r],
      ['L', x + w, y + h - r],
      ['C', x + w, y + h - r + k, x + w - r + k, y + h, x + w - r, y + h],
      ['L', x + r, y + h],
      ['C', x + r - k, y + h, x, y + h - r + k, x, y + h - r],
      ['L', x, y + r],
      ['C', x, y + r - k, x + r - k, y, x + r, y],
    ]) + ' h'
  )
}

/** PDF-Datei als Binärtext (jedes Zeichen ein Byte). */
export function toPdf(prims: Prim[], palette: Palette, box: Box): string {
  const paper = rgb(palette.paper)
  const c = (role: Role): [number, number, number] => rgb(palette[role], paper)
  const ops: string[] = []
  // y nach unten wie im SVG: Ursprung oben links.
  ops.push(`1 0 0 -1 ${n(-box.x)} ${n(box.h + box.y)} cm`)
  ops.push(color(paper, 'rg'), `${n(box.x)} ${n(box.y)} ${n(box.w)} ${n(box.h)} re f`)
  ops.push('1 J 1 j')
  for (const p of prims) {
    switch (p.t) {
      case 'rect': {
        const fill = p.fill ? color(c(p.fill), 'rg') : ''
        const stroke = p.stroke && p.sw ? `${color(c(p.stroke), 'RG')} ${n(p.sw)} w` : ''
        if (!fill && !stroke) break
        ops.push(
          `${fill} ${stroke} ${roundRect(p.x, p.y, p.w, p.h, p.r ?? 0)} ${fill && stroke ? 'B' : fill ? 'f' : 'S'}`,
        )
        break
      }
      case 'path': {
        const fill = p.fill ? color(c(p.fill), 'rg') : ''
        const stroke = p.sw ? `${color(c(p.stroke), 'RG')} ${n(p.sw)} w` : ''
        if (!fill && !stroke) break
        ops.push(`${fill} ${stroke} ${path(p.d)} ${fill && stroke ? 'B' : fill ? 'f' : 'S'}`)
        break
      }
      case 'circle':
        ops.push(
          `${color(c(p.fill), 'rg')} ${color(c(p.stroke), 'RG')} ${n(p.sw)} w ${roundRect(p.x - p.r, p.y - p.r, p.r * 2, p.r * 2, p.r)} B`,
        )
        break
      case 'text': {
        const f = FONTS[p.font]
        const bytes = winAnsi(p.text)
        let w = textWidth(bytes, f.family, f.bold, f.size)
        // Grundschriften sind etwas breiter oder schmaler als die der Ansicht: zu breite Texte stauchen.
        const scale = p.maxW && w > p.maxW ? Math.max(50, (p.maxW / w) * 100) : 100
        w *= scale / 100
        const x = p.anchor === 'end' ? p.x - w : p.anchor === 'middle' ? p.x - w / 2 : p.x
        const font = f.family === 'mono' ? '/F3' : f.bold ? '/F2' : '/F1'
        ops.push(
          `BT ${color(c(p.fill), 'rg')} ${font} ${n(f.size)} Tf ${n(scale)} Tz 1 0 0 -1 ${n(x)} ${n(p.y)} Tm ${str(bytes)} Tj ET`,
        )
        break
      }
    }
  }
  const content = ops.join('\n')
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${n(box.w)} ${n(box.h)}] /Contents 4 0 R /Resources << /Font << /F1 5 0 R /F2 6 0 R /F3 7 0 R >> >> >>`,
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Courier /Encoding /WinAnsiEncoding >>',
  ]
  let out = '%PDF-1.4\n%\xe2\xe3\xcf\xd3\n'
  const offsets: number[] = []
  objects.forEach((o, i) => {
    offsets.push(out.length)
    out += `${i + 1} 0 obj\n${o}\nendobj\n`
  })
  const xref = out.length
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`
  for (const o of offsets) out += `${String(o).padStart(10, '0')} 00000 n \n`
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`
  return out
}
