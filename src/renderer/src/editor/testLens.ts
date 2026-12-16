// Tests in einer Datei finden (für „▶ Ausführen“ über Klassen und Methoden). Bewusst einfach über den Text – ohne
// Sprachserver, damit es sofort und in jeder Sprache gleich geht. Rein, ohne Monaco (testbar).
import type { TestRun } from '@shared/types'

export interface FoundTest {
  /** Zeile (ab 1). */
  line: number
  /** Ganze Klasse bzw. describe-Block (mehrere Tests) oder ein einzelner Test. */
  group: boolean
  run: TestRun
}

export const isTestFile = (path: string): boolean =>
  /\/src\/test\/.*\.(java|kt)$/.test(path) ||
  /(Test|Tests|IT)\.(java|kt)$/.test(path) ||
  /\.(test|spec)\.[cm]?[jt]sx?$/.test(path) ||
  /\/__tests__\/.*\.[cm]?[jt]sx?$/.test(path) ||
  /(^|\/)(test_[^/]*|[^/]*_test)\.py$/.test(path)

const JUNIT = /^\s*@(Test|ParameterizedTest|RepeatedTest|TestFactory|TestTemplate)\b/

/** Klammertiefe am Anfang jeder Zeile (Strings und Kommentare grob übersprungen). */
function depths(lines: string[]): number[] {
  const out: number[] = []
  let d = 0
  let block = false
  for (const l of lines) {
    out.push(d)
    let i = 0
    while (i < l.length) {
      if (block) {
        const e = l.indexOf('*/', i)
        if (e < 0) break
        block = false
        i = e + 2
        continue
      }
      const c = l[i]
      if (c === '/' && l[i + 1] === '/') break
      if (c === '/' && l[i + 1] === '*') {
        block = true
        i += 2
        continue
      }
      if (c === '"' || c === "'") {
        const e = l.indexOf(c, i + 1)
        i = e < 0 ? l.length : e + 1
        continue
      }
      if (c === '{') d++
      else if (c === '}') d--
      i++
    }
  }
  return out
}

function jvmTests(text: string): FoundTest[] {
  const lines = text.split('\n')
  const pkg = /^\s*package\s+([\w.]+)/m.exec(text)?.[1]
  const depth = depths(lines)
  const classes: { name: string; depth: number }[] = []
  const out: FoundTest[] = []
  const fqn = (chain: string[]): string => [pkg, chain.join('$')].filter(Boolean).join('.')
  let pending = false
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i]
    const cls =
      /^\s*(?:(?:public|protected|private|abstract|final|static|open|internal|inner|data)\s+)*class\s+(\w+)/.exec(
        l,
      )
    if (cls) {
      while (classes.length && classes.at(-1)!.depth >= depth[i]) classes.pop()
      classes.push({ name: cls[1], depth: depth[i] })
      out.push({ line: i + 1, group: true, run: { className: fqn(classes.map((c) => c.name)) } })
      continue
    }
    if (JUNIT.test(l)) {
      pending = true
      // Annotation und Methode in einer Zeile (`@Test void x() {`).
      if (!/\w+\s*\(/.test(l.replace(JUNIT, '').replace(/^\s*\([^)]*\)/, ''))) continue
    }
    if (!pending) continue
    if (/^\s*@/.test(l) && !JUNIT.test(l)) continue
    const m = /(?:fun\s+|\s)(\w+)\s*\(/.exec(l.replace(JUNIT, ''))
    if (!m) continue
    pending = false
    while (classes.length && classes.at(-1)!.depth >= depth[i]) classes.pop()
    if (!classes.length) continue
    out.push({
      line: i + 1,
      group: false,
      run: { className: fqn(classes.map((c) => c.name)), method: m[1] },
    })
  }
  // Klassen ohne Tests darin (Hilfsklassen) bekommen kein „▶“.
  return out.filter(
    (t, i) =>
      !t.group || out.slice(i + 1).some((x) => !x.group && x.run.className?.startsWith(t.run.className!)),
  )
}

function jsTests(text: string): FoundTest[] {
  const out: FoundTest[] = []
  const re =
    /^\s*(describe|it|test)(?:\.(?:only|skip|concurrent|sequential|todo|each\s*\([^)]*\)))*\s*\(\s*(['"`])((?:\\.|(?!\2).)*)\2/
  text.split('\n').forEach((l, i) => {
    const m = re.exec(l)
    if (m && !m[3].includes('${')) out.push({ line: i + 1, group: m[1] === 'describe', run: { test: m[3] } })
  })
  return out
}

function pyTests(text: string): FoundTest[] {
  const out: FoundTest[] = []
  let cls: { name: string; indent: number } | null = null
  text.split('\n').forEach((l, i) => {
    const indent = /^\s*/.exec(l)![0].length
    if (cls && l.trim() && indent <= cls.indent) cls = null
    const c = /^(\s*)class\s+(Test\w*)/.exec(l)
    if (c) {
      cls = { name: c[2], indent: c[1].length }
      out.push({ line: i + 1, group: true, run: { className: c[2] } })
      return
    }
    const f = /^(\s*)(?:async\s+)?def\s+(test\w*)\s*\(/.exec(l)
    if (f) out.push({ line: i + 1, group: false, run: { className: cls?.name, method: f[2] } })
  })
  return out
}

/** Tests einer Datei (leer, wenn es keine Testdatei ist). */
export function findTests(path: string, text: string): FoundTest[] {
  if (!isTestFile(path)) return []
  if (/\.(java|kt)$/.test(path)) return jvmTests(text)
  if (path.endsWith('.py')) return pyTests(text)
  return jsTests(text)
}
