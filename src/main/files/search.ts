import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import type { SearchHit, SearchOptions, SearchResult } from '@shared/types'
import { t } from '@shared/i18n'

export const MAX_HITS = 2000
const MAX_PER_FILE = 200
const MAX_LINE = 240

/** JS-RegExp für die Optionen (zum Markieren der Treffer im Zeilentext). */
export function buildMatcher(o: SearchOptions): RegExp | null {
  let src = o.regex ? o.query : o.query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  if (o.wholeWord) src = `\\b(?:${src})\\b`
  try {
    return new RegExp(src, o.caseSensitive ? 'g' : 'gi')
  } catch {
    return null
  }
}

/** Kürzt lange Zeilen auf ein Fenster um den Treffer; Einrückung fällt weg. */
export function clipLine(
  text: string,
  start: number,
  end: number,
): Pick<SearchHit, 'text' | 'start' | 'end'> {
  const lead = text.length - text.trimStart().length
  let from = Math.min(lead, start)
  let to = text.length
  if (to - from > MAX_LINE) {
    from = Math.max(from, start - 60)
    to = Math.min(text.length, from + MAX_LINE)
  }
  const prefix = from > lead ? '…' : ''
  const suffix = to < text.length ? '…' : ''
  return {
    text: prefix + text.slice(from, to) + suffix,
    start: start - from + prefix.length,
    end: Math.min(end, to) - from + prefix.length,
  }
}

/** Byte-Offset in UTF-8 → Zeichenindex. */
function byteToChar(line: string, byte: number): number {
  return Buffer.from(line, 'utf8').subarray(0, byte).toString('utf8').length
}

/** Wertet `rg --json` aus. */
export function parseRgJson(out: string): SearchHit[] {
  const hits: SearchHit[] = []
  for (const raw of out.split('\n')) {
    if (!raw.startsWith('{"type":"match"')) continue
    let msg: {
      data: {
        path: { text?: string }
        lines: { text?: string }
        line_number: number
        submatches: { start: number; end: number }[]
      }
    }
    try {
      msg = JSON.parse(raw)
    } catch {
      continue
    }
    const d = msg.data
    const file = d.path.text
    const line = (d.lines.text ?? '').replace(/\r?\n$/, '')
    if (!file || !d.submatches.length) continue
    const sm = d.submatches[0]
    const start = byteToChar(line, sm.start)
    const end = byteToChar(line, sm.end)
    hits.push({ file: file.replace(/^\.\//, ''), line: d.line_number, ...clipLine(line, start, end) })
    if (hits.length >= MAX_HITS) break
  }
  return hits
}

/** Wertet `git grep -n -z` aus (Datei\0Zeile\0Text). */
export function parseGitGrep(out: string, matcher: RegExp): SearchHit[] {
  const hits: SearchHit[] = []
  for (const row of out.split('\n')) {
    const a = row.indexOf('\0')
    const b = row.indexOf('\0', a + 1)
    if (a < 0 || b < 0) continue
    const file = row.slice(0, a)
    const line = Number(row.slice(a + 1, b))
    const text = row.slice(b + 1)
    matcher.lastIndex = 0
    const m = matcher.exec(text)
    const start = m ? m.index : 0
    const end = m ? m.index + m[0].length : 0
    hits.push({ file, line, ...clipLine(text, start, end) })
    if (hits.length >= MAX_HITS) break
  }
  return hits
}

function exec(
  cmd: string,
  args: string[],
  cwd: string,
): Promise<{ out: string; code: number | null; err: string }> {
  return new Promise((resolve) => {
    execFile(cmd, args, { cwd, timeout: 15_000, maxBuffer: 64 * 1024 * 1024 }, (error, stdout, stderr) => {
      const code = error ? (typeof error.code === 'number' ? error.code : null) : 0
      resolve({ out: stdout, code, err: stderr })
    })
  })
}

const RG_CANDIDATES = ['/opt/homebrew/bin/rg', '/usr/local/bin/rg', '/usr/bin/rg']
let rgPath: string | null | undefined

function findRg(): string | null {
  if (rgPath === undefined) rgPath = RG_CANDIDATES.find((p) => existsSync(p)) ?? null
  return rgPath
}

export async function searchFiles(root: string, o: SearchOptions): Promise<SearchResult> {
  if (!o.query) return { hits: [], truncated: false, error: null }
  const matcher = buildMatcher(o)
  if (!matcher) return { hits: [], truncated: false, error: t('editor:errors.invalidRegex') }
  const rg = findRg()
  if (rg) {
    const args = ['--json', '--max-count', String(MAX_PER_FILE), '--max-filesize', '5M']
    args.push(o.caseSensitive ? '--case-sensitive' : '--ignore-case')
    if (o.wholeWord) args.push('--word-regexp')
    if (!o.regex) args.push('--fixed-strings')
    args.push('-e', o.query, '--', '.')
    const r = await exec(rg, args, root)
    if (r.code === 0 || r.code === 1) {
      const hits = parseRgJson(r.out)
      return { hits, truncated: hits.length >= MAX_HITS, error: null }
    }
    if (r.code === 2 && r.err) return { hits: [], truncated: false, error: r.err.split('\n')[0] }
  }
  const args = ['grep', '-n', '-I', '-z', '--untracked', '--max-count', String(MAX_PER_FILE)]
  if (!o.caseSensitive) args.push('-i')
  if (o.wholeWord) args.push('-w')
  args.push(o.regex ? '-E' : '-F', '-e', o.query)
  const r = await exec('git', args, root)
  if (r.code === 0 || r.code === 1) {
    const hits = parseGitGrep(r.out, matcher)
    return { hits, truncated: hits.length >= MAX_HITS, error: null }
  }
  return { hits: [], truncated: false, error: t('editor:errors.searchUnavailable') }
}
