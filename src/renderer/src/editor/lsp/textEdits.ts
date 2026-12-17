// Änderungen eines Language Servers auf Text und als Folge von Schritten – ohne Monaco, damit testbar.
interface Pos {
  line: number
  character: number
}
export interface PlainEdit {
  range: { start: Pos; end: Pos }
  newText: string
}

interface FileOptions {
  overwrite?: boolean
  ignoreIfExists?: boolean
  ignoreIfNotExists?: boolean
}
export type EditStep =
  | { kind: 'text'; uri: string; edits: PlainEdit[] }
  | { kind: 'create'; uri: string; options?: FileOptions }
  | { kind: 'rename'; oldUri: string; newUri: string; options?: FileOptions }
  | { kind: 'delete'; uri: string; options?: FileOptions }

export interface PlainWorkspaceEdit {
  changes?: Record<string, PlainEdit[]>
  documentChanges?: unknown[]
}

/** Schritte in der Reihenfolge des Servers; `documentChanges` geht vor `changes` (LSP). */
export function editSteps(e: PlainWorkspaceEdit): EditStep[] {
  if (e.documentChanges?.length)
    return (e.documentChanges as Record<string, unknown>[]).flatMap((c): EditStep[] => {
      if ('textDocument' in c) {
        const { uri } = c.textDocument as { uri: string }
        return [{ kind: 'text', uri, edits: c.edits as PlainEdit[] }]
      }
      return c.kind === 'create' || c.kind === 'rename' || c.kind === 'delete'
        ? [c as unknown as EditStep]
        : []
    })
  return Object.entries(e.changes ?? {}).map(([uri, edits]) => ({ kind: 'text', uri, edits }))
}

/** Alle Bereiche beziehen sich auf den Text davor; Einfügungen an derselben Stelle behalten ihre Reihenfolge. */
export function applyTextEdits(text: string, edits: readonly PlainEdit[]): string {
  const starts = [0]
  for (let i = text.indexOf('\n'); i >= 0; i = text.indexOf('\n', i + 1)) starts.push(i + 1)
  const offset = (p: Pos): number => {
    if (p.line >= starts.length) return text.length
    let end = p.line + 1 < starts.length ? starts[p.line + 1] - 1 : text.length
    if (text[end - 1] === '\r' && end > starts[p.line]) end--
    return Math.min(starts[p.line] + p.character, end)
  }
  const list = edits
    .map((e) => ({ from: offset(e.range.start), to: offset(e.range.end), text: e.newText }))
    .sort((a, b) => a.from - b.from || a.to - b.to)
  let out = ''
  let at = 0
  for (const e of list) {
    out += text.slice(at, Math.max(at, e.from)) + e.text
    at = Math.max(at, e.to)
  }
  return out + text.slice(at)
}

/** Glob aus den Fähigkeiten eines Servers (`**\/*.{ts,tsx}`) gegen einen absoluten Pfad. */
export function globMatches(glob: string, path: string): boolean {
  let re = ''
  let depth = 0
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i]
    if (c === '*' && glob[i + 1] === '*') {
      i++
      if (glob[i + 1] === '/') {
        i++
        re += '(?:.*/)?'
      } else re += '.*'
    } else if (c === '*') re += '[^/]*'
    else if (c === '?') re += '[^/]'
    else if (c === '{') {
      depth++
      re += '(?:'
    } else if (c === '}' && depth) {
      depth--
      re += ')'
    } else if (c === ',' && depth) re += '|'
    else re += c.replace(/[.+^$()|[\]\\{}]/g, '\\$&')
  }
  try {
    return new RegExp(`^${re}$`).test(path)
  } catch {
    return false
  }
}
