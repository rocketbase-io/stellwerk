import { spawn } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { shellArgs, shellEnv, userShell } from '../pty/env'

// Kurze Titel und Beschreibungen für Zeitblöcke, geschrieben von Claude (`claude -p`, Haiku).

export interface SummaryInput {
  project: string
  projectDescription: string
  kind: 'build' | 'plan'
  minutes: number
  topic: string | null
  prompts: string[]
  planTitles: string[]
  commits: string[]
  files: string[]
}

export interface Summary {
  title: string
  description: string
}

const MAX_INPUT = 5000
const PAUSE_MS = 10 * 60_000

export function buildSummaryPrompt(i: SummaryInput): string {
  const parts = [
    'Du schreibst Einträge für eine Zeiterfassung. Fasse den folgenden Arbeitsblock eines Entwicklers zusammen,',
    'der mit Claude Code gearbeitet hat. Antworte NUR mit JSON: {"title": "...", "description": "..."}.',
    '- title: Deutsch, höchstens 60 Zeichen, sagt konkret, woran gearbeitet wurde (kein „Arbeit an …“, kein Projektname).',
    '- description: Deutsch, 1–3 kurze Sätze: was gemacht/entschieden wurde und mit welchem Ergebnis. Keine Aufzählung der Prompts.',
    '',
    `Projekt: ${i.project}${i.projectDescription ? ` – ${i.projectDescription}` : ''}`,
    `Art: ${i.kind === 'plan' ? 'Planung (Plan-Modus)' : 'Umsetzung'}, Dauer ${i.minutes} min`,
  ]
  if (i.topic) parts.push(`Thema/Ticket: ${i.topic}`)
  if (i.planTitles.length) parts.push(`Pläne: ${i.planTitles.join(' | ')}`)
  if (i.commits.length) parts.push(`Commits:\n${i.commits.map((c) => `- ${c}`).join('\n')}`)
  if (i.files.length) parts.push(`Geänderte Dateien: ${i.files.slice(0, 25).join(', ')}`)
  parts.push(`Prompts des Nutzers:\n${i.prompts.map((p) => `- ${p}`).join('\n')}`)
  const text = parts.join('\n')
  return text.length > MAX_INPUT ? `${text.slice(0, MAX_INPUT)}…` : text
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
    const r = JSON.parse(m[0]) as { title?: unknown; description?: unknown }
    if (typeof r.title !== 'string' || !r.title.trim()) return null
    return {
      title: r.title.trim().slice(0, 80),
      description: typeof r.description === 'string' ? r.description.trim().slice(0, 600) : '',
    }
  } catch {
    return null
  }
}

/** Startet `claude -p` über die Login-Shell (PATH wie im Terminal), ohne Tools, MCP und gespeicherte Session. */
export function runClaude(prompt: string, cwd: string, timeoutMs = 120_000): Promise<string | null> {
  return new Promise((resolve) => {
    try {
      mkdirSync(cwd, { recursive: true })
    } catch {
      // egal
    }
    const cmd =
      "claude -p --model haiku --output-format json --no-session-persistence --strict-mcp-config --tools ''"
    const child = spawn(userShell(), [...shellArgs(), '-c', cmd], { cwd, env: shellEnv() })
    let out = ''
    let err = ''
    const timer = setTimeout(() => child.kill('SIGTERM'), timeoutMs)
    child.stdout.on('data', (d: Buffer) => (out += d.toString('utf8')))
    child.stderr.on('data', (d: Buffer) => (err += d.toString('utf8')))
    child.on('error', () => {
      clearTimeout(timer)
      resolve(null)
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      if (code !== 0)
        console.error('[pitstop] Zusammenfassung: claude -p fehlgeschlagen', code, (err || out).slice(-400))
      resolve(code === 0 ? out : null)
    })
    child.stdin.end(prompt)
  })
}

/** Arbeitet Zusammenfassungen nacheinander ab (nie zwei gleichzeitig). */
export class Summarizer {
  private queue: { id: string; input: SummaryInput }[] = []
  private busy = false
  private failed = new Map<string, number>()
  /** Fehlschläge in Folge (z. B. nicht angemeldet) → Warteschlange eine Weile pausieren. */
  private streak = 0
  private pausedUntil = 0

  constructor(
    private run: (prompt: string) => Promise<string | null>,
    private onResult: (id: string, s: Summary) => void,
  ) {}

  has(id: string): boolean {
    return this.queue.some((q) => q.id === id)
  }

  enqueue(id: string, input: SummaryInput): void {
    if (this.has(id) || (this.failed.get(id) ?? 0) >= 2) return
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
        this.onResult(job.id, s)
      } else {
        this.failed.set(job.id, (this.failed.get(job.id) ?? 0) + 1)
        if (++this.streak >= 3) {
          this.streak = 0
          this.pausedUntil = Date.now() + PAUSE_MS
        }
      }
    } catch (e) {
      console.error('[pitstop] Zusammenfassung', e)
    } finally {
      this.busy = false
      void this.next()
    }
  }
}
