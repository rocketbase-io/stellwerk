import { open, readdir, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { StringDecoder } from 'node:string_decoder'
import { projectsDir } from './paths'
import { isObj, num, parseJson, str } from './util'
import { isAbsPath, winNative } from '@shared/paths'
import type { PeerMessage, TokenStats } from '@shared/types'

interface Usage {
  input: number
  cacheCreate: number
  cacheRead: number
  output: number
}

const sum = (u: Usage): number => u.input + u.cacheCreate + u.cacheRead + u.output

const MAX_MESSAGES = 30
export const EDIT_TOOLS = new Set(['Edit', 'MultiEdit', 'Write', 'NotebookEdit'])
const MAX_TEXT = 600
const CROSS_RE = /<cross-session-message\b([^>]*)>([\s\S]*?)<\/cross-session-message>/g

// Beide Sprachen erkennen: der Gruppen-Kontext nennt je nach Sprache „Absprache:“ oder „Agreement:“.
const isAgreement = (text: string): boolean => /^\s*(absprache|agreement)\s*:/i.test(text)
const clip = (text: string): string => (text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT)}…` : text)

function attr(attrs: string, name: string): string | null {
  const m = new RegExp(`\\b${name}="([^"]*)"`).exec(attrs)
  return m ? m[1] : null
}

/**
 * Wertet Transcript-Zeilen (`<sessionId>.jsonl`) aus.
 * Eine Assistant-Nachricht kann mehrfach vorkommen (gleiche `message.id`) –
 * es zählt jeweils der letzte Stand.
 */
export class TranscriptState {
  private byId = new Map<string, Usage>()
  private total = 0
  private output = 0
  private context = 0
  title: string | null = null
  customTitle: string | null = null
  cwd: string | null = null
  branch: string | null = null
  /** Von dieser Session (inkl. Subagents) geänderte Dateien → Zeitpunkt der letzten Änderung (ms). */
  readonly edited = new Map<string, number>()
  private msgs: PeerMessage[] = []
  private msgKeys = new Set<string>()

  get messages(): PeerMessage[] {
    return this.msgs
  }

  private addMessage(m: Omit<PeerMessage, 'agreement'>): void {
    const text = m.text.trim()
    if (!m.peer || !text) return
    // Eingehende Nachrichten stehen doppelt im Transcript (Warteschlange und Nutzer-Nachricht).
    const key = `${m.direction}|${m.peer}|${text.slice(0, 200)}`
    if (this.msgKeys.has(key)) return
    this.msgKeys.add(key)
    this.msgs.push({ ...m, text: clip(text), agreement: isAgreement(text) })
    if (this.msgs.length > MAX_MESSAGES) this.msgs = this.msgs.slice(-MAX_MESSAGES)
  }

  private feedIncoming(content: unknown, at: number): void {
    const texts =
      typeof content === 'string'
        ? [content]
        : Array.isArray(content)
          ? content.flatMap((c) => (isObj(c) && typeof c.text === 'string' ? [c.text] : []))
          : []
    for (const t of texts) {
      if (!t.includes('<cross-session-message')) continue
      for (const m of t.matchAll(CROSS_RE)) {
        const peer = attr(m[1], 'from-name')
        if (peer) this.addMessage({ at, direction: 'in', peer, text: m[2] })
      }
    }
  }

  feedLine(line: string): void {
    if (!line.trim()) return
    const d = parseJson(line)
    if (!isObj(d)) return
    const at = Date.parse(str(d.timestamp) ?? '') || 0
    switch (d.type) {
      case 'queue-operation':
        this.feedIncoming(d.content, at)
        return
      case 'ai-title':
        this.title = str(d.aiTitle) ?? this.title
        return
      case 'custom-title':
        this.customTitle = str(d.customTitle) ?? this.customTitle
        return
      case 'user':
        this.cwd = str(d.cwd) ?? this.cwd
        this.branch = str(d.gitBranch) ?? this.branch
        if (isObj(d.message)) this.feedIncoming(d.message.content, at)
        return
      case 'assistant':
        this.feedAssistant(d)
        this.feedOutgoing(d, at)
        this.feedEdits(d, at)
        return
    }
  }

  private feedEdits(d: Record<string, unknown>, at: number): void {
    const msg = d.message
    if (!isObj(msg) || !Array.isArray(msg.content)) return
    for (const c of msg.content) {
      if (!isObj(c) || c.type !== 'tool_use' || !EDIT_TOOLS.has(String(c.name)) || !isObj(c.input)) continue
      const file = str(c.input.file_path) ?? str(c.input.notebook_path)
      if (!file || !isAbsPath(file)) continue
      // Windows: dieselbe Form wie die Pfade aus `git status` (`parsePorcelainZ`), sonst fände sich kein Konflikt.
      const key = winNative(file)
      this.edited.set(key, Math.max(at, this.edited.get(key) ?? 0))
    }
  }

  private feedOutgoing(d: Record<string, unknown>, at: number): void {
    const msg = d.message
    if (d.isSidechain === true || !isObj(msg) || !Array.isArray(msg.content)) return
    for (const c of msg.content) {
      if (!isObj(c) || c.type !== 'tool_use' || c.name !== 'SendMessage' || !isObj(c.input)) continue
      const peer = str(c.input.to)
      const text = str(c.input.message)
      // Nur Nachrichten an andere Sessions, nicht an eigene Subagents.
      if (!peer || peer === 'main' || /^a[0-9a-f]{12,}$/.test(peer)) continue
      if (text) this.addMessage({ at, direction: 'out', peer: peer.replace(/\s*\[[0-9a-f]+\]$/, ''), text })
    }
  }

  private feedAssistant(d: Record<string, unknown>): void {
    const msg = d.message
    if (!isObj(msg) || !isObj(msg.usage)) return
    const u = msg.usage
    const usage: Usage = {
      input: num(u.input_tokens) ?? 0,
      cacheCreate: num(u.cache_creation_input_tokens) ?? 0,
      cacheRead: num(u.cache_read_input_tokens) ?? 0,
      output: num(u.output_tokens) ?? 0,
    }
    const id = str(msg.id) ?? str(d.uuid) ?? `${this.byId.size}`
    const prev = this.byId.get(id)
    if (prev) {
      this.total -= sum(prev)
      this.output -= prev.output
    }
    this.byId.set(id, usage)
    this.total += sum(usage)
    this.output += usage.output
    // Nebenstränge (Subagents) füllen nicht den Hauptkontext.
    if (d.isSidechain !== true) this.context = usage.input + usage.cacheCreate + usage.cacheRead
  }

  get tokens(): TokenStats | null {
    if (this.byId.size === 0) return null
    return { total: this.total, output: this.output, context: this.context }
  }
}

/** Sucht `<sessionId>.jsonl` in allen Projektordnern. */
export async function findTranscript(sessionId: string): Promise<string | null> {
  try {
    const dirs = await readdir(projectsDir())
    for (const dir of dirs) {
      const p = join(projectsDir(), dir, `${sessionId}.jsonl`)
      try {
        await stat(p)
        return p
      } catch {
        // nicht in diesem Ordner
      }
    }
  } catch {
    // kein projects-Ordner
  }
  return null
}

/** Liest ein Transcript inkrementell: nur neue Bytes seit dem letzten Aufruf. */
export class TranscriptReader {
  readonly state = new TranscriptState()
  private path: string | null = null
  private offset = 0
  private rest = ''
  private decoder = new StringDecoder('utf8')
  private lastSearch = 0

  constructor(readonly sessionId: string) {}

  async update(): Promise<void> {
    if (!this.path) {
      if (Date.now() - this.lastSearch < 10_000) return
      this.lastSearch = Date.now()
      this.path = await findTranscript(this.sessionId)
      if (!this.path) return
    }
    let size: number
    try {
      size = (await stat(this.path)).size
    } catch {
      this.path = null
      return
    }
    if (size < this.offset) {
      // Datei wurde ersetzt – neu anfangen.
      this.offset = 0
      this.rest = ''
      this.decoder = new StringDecoder('utf8')
    }
    if (size === this.offset) return
    const fh = await open(this.path, 'r')
    try {
      const len = size - this.offset
      const buf = Buffer.alloc(len)
      await fh.read(buf, 0, len, this.offset)
      this.offset = size
      const text = this.rest + this.decoder.write(buf)
      const lines = text.split('\n')
      this.rest = lines.pop() ?? ''
      for (const line of lines) this.state.feedLine(line)
    } finally {
      await fh.close()
    }
  }
}

/** Hält je Session einen Reader und räumt nicht mehr benötigte weg. */
export class TranscriptPool {
  private readers = new Map<string, TranscriptReader>()

  async get(sessionId: string): Promise<TranscriptState> {
    let r = this.readers.get(sessionId)
    if (!r) {
      r = new TranscriptReader(sessionId)
      this.readers.set(sessionId, r)
    }
    await r.update()
    return r.state
  }

  peek(sessionId: string): TranscriptState | null {
    return this.readers.get(sessionId)?.state ?? null
  }

  retain(ids: Set<string>): void {
    for (const id of this.readers.keys()) if (!ids.has(id)) this.readers.delete(id)
  }
}
