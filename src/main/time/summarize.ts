import { spawn, type ChildProcess } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { shellArgs, shellEnv, userShell } from '../pty/env'
import { findProgram, killTree, spawnProgram } from '../proc/program'
import { language, locale, t } from '@shared/i18n'

// Kurze Titel und Beschreibungen für Zeitblöcke, geschrieben von Claude (`claude -p`, Haiku).

export interface SummaryInput {
  project: string
  projectDescription: string
  kind: 'build' | 'plan'
  minutes: number
  topic: string | null
  prompts: string[]
  /** Je Prompt (gleiche Reihenfolge): was Claude am Ende dazu gesagt hat – das Ergebnis; null = unbekannt. */
  results?: (string | null)[]
  /** Claudes eigene Zwischenstände aus dem Transcript (Ziel, Stand, nächster Schritt). */
  recaps?: string[]
  planTitles: string[]
  commits: string[]
  files: string[]
  /** Je Prompt (gleiche Reihenfolge): Turn-uuid und Start – für die Aufteilung, nicht Teil des Prompts. */
  turnIds?: string[]
  turnStarts?: number[]
  /** Blockende (für die Mindestlänge des letzten Abschnitts). */
  end?: number
}

export interface Summary {
  title: string
  description: string
  /** Von Claude erkannte eigenständige Aufträge (ab 2 Abschnitten), `from` = Nummer des ersten Prompts (1-basiert). */
  segments?: { from: number; title: string; description: string }[]
}

/** Abschnitt nach Prüfung: beginnt mit diesem Turn. */
export interface Segment {
  turn: string
  title: string
  description: string
}

/** Erst ab dieser Blocklänge darf Claude aufteilen … */
export const SPLIT_MIN_BLOCK_MS = 40 * 60_000
/** … und jeder Abschnitt muss mindestens so lang sein (sonst wird er dem vorigen zugeschlagen). */
export const SEGMENT_MIN_MS = 20 * 60_000
const MAX_SEGMENTS = 4

const MAX_INPUT = 9000
const MAX_RESULT = 320

/** Prompt mit Claudes Ergebnis darunter (eingerückt, mit Pfeil). */
const withResult = (i: SummaryInput, n: number, prompt: string): string => {
  const r = i.results?.[n]
  return r ? `${prompt}\n   → ${r.slice(0, MAX_RESULT)}` : prompt
}
const PAUSE_MS = 10 * 60_000
/** Nach zwei Fehlschlägen bekommt ein Block so lange keinen neuen Versuch. */
const RETRY_MS = 60 * 60_000

const hhmm = (ms: number): string => {
  const d = new Date(ms)
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

/** Darf dieser Block aufgeteilt werden? */
export function canSplit(i: SummaryInput): boolean {
  return (
    i.prompts.length >= 2 &&
    !!i.turnStarts &&
    i.end !== undefined &&
    i.end - i.turnStarts[0] >= SPLIT_MIN_BLOCK_MS
  )
}

/** Name der UI-Sprache in ihr selbst („Deutsch“, „English“) – in dieser Sprache soll Claude antworten. */
function outputLanguage(): string {
  try {
    return new Intl.DisplayNames([locale()], { type: 'language' }).of(language()) ?? language()
  } catch {
    return language()
  }
}

/** Gemeinsame Angaben zum Block (Projekt bis Dateien); Texte in der UI-Sprache zum Zeitpunkt des Aufrufs. */
function blockFacts(i: SummaryInput, kindLine: string): string[] {
  const parts = [
    i.projectDescription
      ? t('time:summary.projectWithDescription', { name: i.project, description: i.projectDescription })
      : t('time:summary.project', { name: i.project }),
    kindLine,
  ]
  if (i.topic) parts.push(t('time:summary.topic', { topic: i.topic }))
  if (i.planTitles.length) parts.push(t('time:summary.plans', { plans: i.planTitles.join(' | ') }))
  if (i.commits.length)
    parts.push(`${t('time:summary.commits')}\n${i.commits.map((c) => `- ${c}`).join('\n')}`)
  if (i.files.length) parts.push(t('time:summary.files', { files: i.files.slice(0, 25).join(', ') }))
  if (i.recaps?.length) parts.push(`${t('time:summary.recaps')}\n${i.recaps.map((r) => `- ${r}`).join('\n')}`)
  return parts
}

const kindText = (i: SummaryInput): string =>
  i.kind === 'plan' ? t('time:summary.kindPlan') : t('time:summary.kindBuild')

export function buildSummaryPrompt(i: SummaryInput): string {
  if (canSplit(i)) return buildSplitPrompt(i)
  const lang = outputLanguage()
  const parts = [
    t('time:summary.intro'),
    t('time:summary.title', { language: lang }),
    t('time:summary.description', { language: lang }),
    t('time:summary.rules'),
    '',
    ...blockFacts(i, t('time:summary.kind', { kind: kindText(i), minutes: i.minutes })),
  ]
  if (i.prompts.length)
    parts.push(
      `${t('time:summary.prompts')}\n${i.prompts.map((p, n) => `- ${withResult(i, n, p)}`).join('\n')}`,
    )
  const text = parts.join('\n')
  return text.length > MAX_INPUT ? `${text.slice(0, MAX_INPUT)}…` : text
}

/** Wie oben, aber Claude darf einen langen Block in wenige eigenständige Aufträge teilen. */
function buildSplitPrompt(i: SummaryInput): string {
  const lang = outputLanguage()
  const parts = [
    t('time:summary.splitIntro'),
    t('time:summary.splitLimits', { max: MAX_SEGMENTS, min: SEGMENT_MIN_MS / 60_000 }),
    t('time:summary.splitFormat'),
    t('time:summary.splitFirst'),
    t('time:summary.splitTitle', { language: lang }),
    t('time:summary.splitDescription', { language: lang }),
    t('time:summary.rules'),
    '',
    ...blockFacts(i, t('time:summary.kindEnd', { kind: kindText(i), minutes: i.minutes, end: hhmm(i.end!) })),
  ]
  parts.push(
    `${t('time:summary.promptsNumbered')}\n${i.prompts
      .map((p, n) => `${n + 1}. [${hhmm(i.turnStarts![n])}] ${withResult(i, n, p.slice(0, 400))}`)
      .join('\n')}`,
  )
  const text = parts.join('\n')
  return text.length > MAX_INPUT * 2 ? `${text.slice(0, MAX_INPUT * 2)}…` : text
}

/**
 * Abschnitte von Claude gegen die Regeln prüfen: aufsteigend, gültige Prompt-Nummern, höchstens 4, jeder
 * mindestens SEGMENT_MIN_MS lang (zu kurze gehen im vorigen auf). Ergebnis mit mindestens 2 Abschnitten, sonst null.
 */
export function normalizeSegments(s: Summary, i: SummaryInput): Segment[] | null {
  const ids = i.turnIds
  const starts = i.turnStarts
  if (!s.segments || s.segments.length < 2 || !ids || !starts || i.end === undefined) return null
  const picked = s.segments
    .filter((g) => Number.isInteger(g.from) && g.from >= 1 && g.from <= ids.length)
    .sort((a, b) => a.from - b.from)
    .filter((g, n, all) => n === 0 || g.from !== all[n - 1].from)
  if (!picked.length) return null
  picked[0] = { ...picked[0], from: 1 }
  const out: { from: number; title: string; description: string }[] = []
  for (const g of picked) {
    const prev = out[out.length - 1]
    if (prev && starts[g.from - 1] - starts[prev.from - 1] < SEGMENT_MIN_MS) continue
    out.push(g)
  }
  // Letzter Abschnitt zu kurz → im vorigen aufgehen lassen.
  while (out.length > 1 && i.end - starts[out[out.length - 1].from - 1] < SEGMENT_MIN_MS) out.pop()
  if (out.length < 2) return null
  return out.slice(0, MAX_SEGMENTS).map((g) => ({
    turn: ids[g.from - 1],
    title: g.title.trim().slice(0, 80),
    description: g.description.trim().slice(0, 600),
  }))
}

/** Liest die Antwort von `claude -p --output-format json` (oder blankes JSON). */
export function parseSummary(stdout: string): Summary | null {
  let text = stdout.trim()
  try {
    const outer = JSON.parse(text) as { result?: unknown }
    if (typeof outer?.result === 'string') text = outer.result
  } catch {
    // kein Hüll-JSON
  }
  const m = /\{[\s\S]*\}/.exec(text)
  if (!m) return null
  try {
    const r = JSON.parse(m[0]) as { title?: unknown; description?: unknown; segments?: unknown }
    if (Array.isArray(r.segments)) {
      const segments = r.segments
        .filter(
          (g): g is { from: number; title: string; description?: unknown } =>
            !!g &&
            typeof g === 'object' &&
            typeof (g as { from?: unknown }).from === 'number' &&
            typeof (g as { title?: unknown }).title === 'string' &&
            !!(g as { title: string }).title.trim(),
        )
        .map((g) => ({
          from: g.from,
          title: g.title.trim().slice(0, 80),
          description: typeof g.description === 'string' ? g.description.trim().slice(0, 600) : '',
        }))
      if (!segments.length) return null
      const first = segments.find((g) => g.from === 1) ?? segments[0]
      return { title: first.title, description: first.description, segments }
    }
    if (typeof r.title !== 'string' || !r.title.trim()) return null
    return {
      title: r.title.trim().slice(0, 80),
      description: typeof r.description === 'string' ? r.description.trim().slice(0, 600) : '',
    }
  } catch {
    return null
  }
}

/** Argumente für `claude -p`: ohne Tools (leere Liste), MCP und gespeicherte Session. */
export const CLAUDE_ARGS = [
  '-p',
  '--model',
  'haiku',
  '--output-format',
  'json',
  '--no-session-persistence',
  '--strict-mcp-config',
  '--tools',
  '',
]

/**
 * Unix: über die Login-Shell (PATH wie im Terminal, lädt nvm & Co.). Windows: direkt – PATH kommt dort aus dem System
 * und gilt schon für die App; über PowerShell ginge das leere Argument verloren und das Profil des Nutzers liefe mit.
 * `claude` kann dort `claude.exe` oder `claude.cmd` (npm) sein; `spawnProgram` reicht das leere Argument an beide durch.
 */
function startClaude(cwd: string): ChildProcess {
  const env = shellEnv()
  const stdio: ['pipe', 'pipe', 'pipe'] = ['pipe', 'pipe', 'pipe']
  if (process.platform === 'win32')
    return spawnProgram(findProgram('claude') ?? 'claude', CLAUDE_ARGS, { cwd, env, stdio })
  const cmd = `claude ${CLAUDE_ARGS.map((a) => a || "''").join(' ')}`
  return spawn(userShell(), [...shellArgs(), '-c', cmd], { cwd, env, stdio })
}

/** Startet `claude -p` (PATH wie im Terminal), ohne Tools, MCP und gespeicherte Session. */
export function runClaude(prompt: string, cwd: string, timeoutMs = 120_000): Promise<string | null> {
  return new Promise((resolve) => {
    try {
      mkdirSync(cwd, { recursive: true })
    } catch {
      // egal
    }
    let child: ChildProcess
    try {
      child = startClaude(cwd)
    } catch {
      resolve(null)
      return
    }
    let out = ''
    let err = ''
    // Windows: `kill` träfe nur cmd.exe vor einem `claude.cmd`, nicht Claude selbst.
    const timer = setTimeout(() => killTree(child), timeoutMs)
    child.stdout?.on('data', (d: Buffer) => (out += d.toString('utf8')))
    child.stderr?.on('data', (d: Buffer) => (err += d.toString('utf8')))
    child.on('error', () => {
      clearTimeout(timer)
      resolve(null)
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      if (code !== 0)
        console.error('[stellwerk] Zusammenfassung: claude -p fehlgeschlagen', code, (err || out).slice(-400))
      resolve(code === 0 ? out : null)
    })
    child.stdin?.on('error', () => undefined)
    // Immer UTF-8, gleich welche Codepage die Konsole hätte.
    child.stdin?.end(prompt, 'utf8')
  })
}

/** Arbeitet Zusammenfassungen nacheinander ab (nie zwei gleichzeitig). */
export class Summarizer {
  private queue: { id: string; input: SummaryInput }[] = []
  private busy = false
  private failed = new Map<string, { n: number; at: number }>()
  /** Fehlschläge in Folge (z. B. nicht angemeldet) → Warteschlange eine Weile pausieren. */
  private streak = 0
  private pausedUntil = 0

  constructor(
    private run: (prompt: string) => Promise<string | null>,
    private onResult: (id: string, s: Summary, input: SummaryInput) => void,
  ) {}

  has(id: string): boolean {
    return this.queue.some((q) => q.id === id)
  }

  enqueue(id: string, input: SummaryInput): void {
    const f = this.failed.get(id)
    // Zweimal gescheitert → erst nach einer Weile wieder (nicht nie: sonst hilft nur ein Neustart der App).
    if (f && f.n >= 2 && Date.now() - f.at < RETRY_MS) return
    if (f && f.n >= 2) this.failed.delete(id)
    if (this.has(id)) return
    this.queue.push({ id, input })
    void this.next()
  }

  clear(): void {
    this.queue = []
  }

  private async next(): Promise<void> {
    if (this.busy) return
    const wait = this.pausedUntil - Date.now()
    if (wait > 0) {
      setTimeout(() => void this.next(), wait)
      return
    }
    const job = this.queue.shift()
    if (!job) return
    this.busy = true
    try {
      const out = await this.run(buildSummaryPrompt(job.input))
      const s = out ? parseSummary(out) : null
      if (s) {
        this.streak = 0
        this.onResult(job.id, s, job.input)
      } else {
        this.failed.set(job.id, { n: (this.failed.get(job.id)?.n ?? 0) + 1, at: Date.now() })
        if (out) console.error('[stellwerk] Zusammenfassung: Antwort nicht lesbar', out.slice(0, 300))
        if (++this.streak >= 3) {
          this.streak = 0
          this.pausedUntil = Date.now() + PAUSE_MS
        }
      }
    } catch (e) {
      console.error('[stellwerk] Zusammenfassung', e)
    } finally {
      this.busy = false
      void this.next()
    }
  }
}
