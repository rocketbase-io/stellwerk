import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { toPosix } from '@shared/paths'
import { findProgram } from '../proc/program'
import type { SearchHit, SearchOptions, SearchResult } from '@shared/types'
import { t } from '@shared/i18n'
import { expandGlobs } from '@shared/globs'
import { isBroadRoot } from './guard'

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
export function parseRgJson(out: string, platform: string = process.platform): SearchHit[] {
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
    // rg unter Windows schreibt `.\src\a.ts`; der Renderer kennt Pfade nur mit `/`.
    const rel = platform === 'win32' ? toPosix(file) : file
    hits.push({ file: rel.replace(/^\.\//, ''), line: d.line_number, ...clipLine(line, start, end) })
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

interface ExecOut {
  out: string
  code: number | null
  err: string
  /** Vorzeitig beendet: genug Treffer, Zeitlimit oder neue Suche. */
  stopped: 'enough' | 'timeout' | 'cancelled' | null
}

/** Laufende Suche je Projektordner – eine neue Suche beendet die alte. */
const running = new Map<string, () => void>()

/**
 * Startet das Suchprogramm ohne Shell und liest gestreamt. `enough(out)` beendet vorzeitig (genug Treffer),
 * ohne die Ausgabe zu verlieren.
 */
function exec(
  cmd: string,
  args: string[],
  cwd: string,
  enough: (out: string) => boolean,
  input: string | null = null,
): Promise<ExecOut> {
  running.get(cwd)?.()
  return new Promise((resolve) => {
    let out = ''
    let err = ''
    let stopped: ExecOut['stopped'] = null
    let child: ReturnType<typeof spawn>
    try {
      child = spawn(cmd, args, {
        cwd,
        windowsHide: true,
        stdio: [input === null ? 'ignore' : 'pipe', 'pipe', 'pipe'],
      })
    } catch {
      resolve({ out: '', code: null, err: 'start', stopped: null })
      return
    }
    child.stdin?.on('error', () => undefined)
    child.stdin?.end(input)
    const stop = (why: NonNullable<ExecOut['stopped']>): void => {
      if (stopped) return
      stopped = why
      child.kill('SIGTERM')
    }
    const cancel = (): void => stop('cancelled')
    running.set(cwd, cancel)
    const timer = setTimeout(() => stop('timeout'), 15_000)
    child.stdout?.setEncoding('utf8')
    child.stderr?.setEncoding('utf8')
    child.stdout?.on('data', (d: string) => {
      out += d
      if (out.length > 64 * 1024 * 1024 || enough(out)) stop('enough')
    })
    child.stderr?.on('data', (d: string) => {
      if (err.length < 4000) err += d
    })
    const done = (code: number | null): void => {
      clearTimeout(timer)
      if (running.get(cwd) === cancel) running.delete(cwd)
      resolve({ out, code, err, stopped })
    }
    child.on('error', () => {
      err = 'start'
      done(null)
    })
    child.on('close', (code) => done(code))
  })
}

/** Grobe Zählung der Treffer in bisheriger Ausgabe (zum vorzeitigen Beenden). */
const countRg = (out: string): number => out.split('{"type":"match"').length - 1
const countLines = (out: string): number => out.split('\n').length - 1

const RG_DIRS = ['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin']
let rgPath: string | null | undefined

function findRg(): string | null {
  if (rgPath === undefined) {
    // Feste Orte zuerst (aus dem Finder gestartet fehlt Homebrew im PATH), dann der PATH (Linux: ~/.cargo/bin, snap;
    // Windows: `rg.exe` aus winget, scoop oder cargo).
    rgPath =
      process.platform === 'win32'
        ? findProgram('rg')
        : (findProgram('rg', { path: RG_DIRS.join(':') }) ?? findProgram('rg'))
  }
  return rgPath
}

/**
 * Ignore-Datei für rg: unter Unix die Standardeingabe, unter Windows (kein `/dev/stdin`) eine Datei im temporären
 * Ordner, die `done` wieder löscht.
 */
async function ignoreFile(
  text: string,
  platform: string = process.platform,
): Promise<{ file: string; input: string | null; done: () => Promise<void> }> {
  if (platform !== 'win32') return { file: '/dev/stdin', input: text, done: async () => undefined }
  const file = join(tmpdir(), `stellwerk-rg-${randomUUID()}.ignore`)
  await writeFile(file, text)
  return { file, input: null, done: () => rm(file, { force: true }) }
}

const CANCELLED: SearchResult = { hits: [], truncated: false, error: null }

export async function searchFiles(root: string, o: SearchOptions): Promise<SearchResult> {
  if (!o.query) {
    running.get(root)?.()
    return { hits: [], truncated: false, error: null }
  }
  if (isBroadRoot(root)) return { hits: [], truncated: false, error: t('editor:errors.homeRoot') }
  const matcher = buildMatcher(o)
  if (!matcher) return { hits: [], truncated: false, error: t('editor:errors.invalidRegex') }
  const include = expandGlobs(o.include ?? '')
  const exclude = expandGlobs(o.exclude ?? '')
  const rg = findRg()
  if (rg) {
    const args = ['--json', '--max-count', String(MAX_PER_FILE), '--max-filesize', '5M']
    // Versteckte Dateien (.github, .claude …) durchsuchen wie im Baum, .git selbst nie.
    args.push('--hidden', '--glob', '!.git')
    args.push(o.caseSensitive ? '--case-sensitive' : '--ignore-case')
    if (o.wholeWord) args.push('--word-regexp')
    if (!o.regex) args.push('--fixed-strings')
    for (const x of exclude) args.push('--glob', `!${x}`)
    // Nur bestimmte Dateien: als Ignore-Datei, nicht als --glob – das höbe .gitignore auf (node_modules).
    const only = include.length
      ? await ignoreFile(['*', '!*/', ...include.map((x) => `!${x}`)].join('\n'))
      : null
    if (only) args.push('--ignore-file', only.file)
    args.push('-e', o.query, '--', '.')
    const r = await exec(rg, args, root, (out) => countRg(out) > MAX_HITS, only?.input ?? null).finally(() =>
      only?.done().catch(() => undefined),
    )
    if (r.stopped === 'cancelled') return CANCELLED
    if (r.code === 0 || r.code === 1 || r.stopped) {
      const hits = parseRgJson(r.out)
      return {
        hits,
        truncated: hits.length >= MAX_HITS || r.stopped === 'enough',
        error: r.stopped === 'timeout' ? t('editor:errors.searchTimeout') : null,
      }
    }
    if (r.code === 2 && r.err) return { hits: [], truncated: false, error: r.err.split('\n')[0] }
  }
  const args = ['grep', '-n', '-I', '-z', '--untracked', '--max-count', String(MAX_PER_FILE)]
  if (!o.caseSensitive) args.push('-i')
  if (o.wholeWord) args.push('-w')
  // -P (Perl) versteht \d, \b usw. wie JavaScript; -E nicht.
  args.push(o.regex ? '-P' : '-F', '-e', o.query)
  if (include.length || exclude.length)
    args.push(
      '--',
      ...(include.length ? include.map((x) => `:(glob)${x}`) : ['.']),
      ...exclude.map((x) => `:(exclude,glob)${x}`),
    )
  const enough = (out: string): boolean => countLines(out) > MAX_HITS
  let r = await exec('git', args, root, enough)
  if (r.stopped === 'cancelled') return CANCELLED
  // git ohne PCRE: mit -E weiter (kennt kein \d/\b, besser als nichts).
  if (r.code === 128 && /perl|pcre/i.test(r.err)) {
    args[args.indexOf('-P')] = '-E'
    r = await exec('git', args, root, enough)
    if (r.stopped === 'cancelled') return CANCELLED
  }
  // Ohne git-Repo: --no-index durchsucht den Ordner trotzdem.
  if (r.code === 128 && /not a git repository/i.test(r.err)) {
    r = await exec(
      'git',
      ['grep', '--no-index', ...args.slice(1).filter((a) => a !== '--untracked')],
      root,
      enough,
    )
    if (r.stopped === 'cancelled') return CANCELLED
  }
  if (r.code === 0 || r.code === 1 || r.stopped) {
    const hits = parseGitGrep(r.out, matcher)
    return {
      hits,
      truncated: hits.length >= MAX_HITS || r.stopped === 'enough',
      error: r.stopped === 'timeout' ? t('editor:errors.searchTimeout') : null,
    }
  }
  if (r.code === null && r.err === 'start')
    return { hits: [], truncated: false, error: t('editor:errors.searchUnavailable') }
  return { hits: [], truncated: false, error: r.err.split('\n')[0] || t('editor:errors.searchFailed') }
}
