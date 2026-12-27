import { mkdir, open, readFile, rename, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { EDIT_TOOLS, findTranscript } from './transcript'
import { isAbsPath } from '@shared/paths'
import { isObj, parseJson, str, type Obj } from './util'

// Aktivität einer Claude-Session für die Zeiterfassung: Turns mit Zeitpunkten aus dem Transcript.

/** Ein Turn: vom Prompt (oder einer Nachricht, die Claude arbeiten lässt) bis zur letzten Zeile davor. */
export interface Turn {
  uuid: string
  start: number
  end: number
  /** Prompt im Plan-Modus abgeschickt. */
  plan: boolean
  /** Text des Nutzer-Prompts (gekürzt); null bei Nachrichten anderer Sessions o. Ä. */
  prompt: string | null
  /** Überschrift des Plans aus `ExitPlanMode`. */
  planTitle: string | null
  /** Geänderte Dateien (absolut). */
  files: string[]
  branch: string | null
  /** Ticketnummern aus Ticket-Werkzeugen und dem Prompt. */
  tickets: string[]
  /** Offener `ExitPlanMode`-Aufruf – wird er freigegeben, beginnt die Umsetzung als eigener Turn. */
  planExitId?: string
  /** Claudes letzte Antwort im Turn (gekürzt) – sagt, was herauskam; die Prompts allein sagen das oft nicht. */
  reply?: string
  /** Prompts, die der Nutzer während des laufenden Turns nachgeschoben hat (stehen im Transcript als Anhang). */
  asides?: string[]
  /** Claudes eigene Zwischenstände (`away_summary`): Ziel, Stand, nächster Schritt. */
  recaps?: string[]
}

export interface SessionActivity {
  sessionId: string
  /** Automatischer Titel (`ai-title`). */
  title: string | null
  /** Name der Session (`/rename`, `--name`). */
  name: string | null
  turns: Turn[]
}

const MAX_PROMPT = 400
const MAX_REPLY = 600
const MAX_RECAPS = 3
/** Typen, die mit `{"type":` beginnen und trotzdem gebraucht werden. */
const META_TYPES = /^\{"type":"(user|assistant|system|attachment|ai-title|custom-title|agent-name)"/

const clipText = (s: string, n: number): string => {
  const one = s.replace(/\s+/g, ' ').trim()
  return one.length > n ? `${one.slice(0, n)}…` : one
}
const TICKET_RE = /\b([A-Z][A-Z0-9]{1,9}-\d{1,6}(?:\.\d{1,3})?)\b/g
/** Häufige Bezeichner, die wie Tickets aussehen, aber keine sind. */
const NOT_TICKETS = new Set([
  'UTF',
  'ISO',
  'SHA',
  'RFC',
  'ES',
  'MD',
  'AES',
  'HTTP',
  'TLS',
  'CVE',
  'GPT',
  'WCAG',
])

export function findTickets(text: string): string[] {
  const out: string[] = []
  for (const m of text.matchAll(TICKET_RE)) {
    const prefix = m[1].split('-')[0]
    if (!NOT_TICKETS.has(prefix) && !/^\d+$/.test(prefix)) out.push(m[1])
  }
  return out
}

/** Text eines Prompts ohne System-Einschübe; null, wenn es kein Text des Nutzers ist. */
function promptText(content: unknown): string | null {
  let text = ''
  if (typeof content === 'string') text = content
  else if (Array.isArray(content)) {
    if (content.some((c) => isObj(c) && c.type === 'tool_result')) return null
    text = content
      .filter((c): c is Obj => isObj(c) && c.type === 'text' && typeof c.text === 'string')
      .map((c) => c.text as string)
      .join('\n')
  }
  text = text
    .replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '')
    .replace(/<command-(name|message|args)>([\s\S]*?)<\/command-\1>/g, (_m, kind: string, v: string) =>
      kind === 'name' ? `${v} ` : kind === 'args' ? v : '',
    )
    .replace(/<local-command-[a-z]+>[\s\S]*?<\/local-command-[a-z]+>/g, '')
    .trim()
  if (!text) return null
  return text.length > MAX_PROMPT ? `${text.slice(0, MAX_PROMPT)}…` : text
}

function planTitle(plan: string): string | null {
  const line = plan.split('\n').find((l) => /^#{1,3}\s+\S/.test(l))
  return line
    ? line
        .replace(/^#+\s+/, '')
        .trim()
        .slice(0, 120)
    : null
}

/** Wertet Transcript-Zeilen zu Turns aus (inkrementell fütterbar). */
export class ActivityParser {
  readonly activity: SessionActivity

  constructor(sessionId: string, initial?: SessionActivity) {
    this.activity = initial ?? { sessionId, title: null, name: null, turns: [] }
  }

  private get last(): Turn | undefined {
    return this.activity.turns.at(-1)
  }

  feedLine(line: string): void {
    if (!line.trim()) return
    if (line.startsWith('{"type":"') && !META_TYPES.test(line)) return
    const d = parseJson(line)
    if (!isObj(d)) return
    switch (d.type) {
      case 'ai-title':
        this.activity.title = str(d.aiTitle) ?? this.activity.title
        return
      case 'custom-title':
        this.activity.name = str(d.customTitle) ?? this.activity.name
        return
      case 'agent-name':
        this.activity.name = str(d.agentName) ?? this.activity.name
        return
      case 'user':
        this.feedUser(d)
        return
      case 'assistant':
        this.feedAssistant(d)
        return
      case 'system':
        this.feedSystem(d)
        return
      case 'attachment':
        this.feedAttachment(d)
        return
    }
  }

  private extend(at: number): void {
    const t = this.last
    if (t && at > t.end) t.end = at
  }

  private feedUser(d: Obj): void {
    const at = Date.parse(str(d.timestamp) ?? '') || 0
    if (!at) return
    const content = isObj(d.message) ? d.message.content : undefined
    // Subagents und Zusammenfassungen nach /compact sind keine neuen Prompts.
    const skip = d.isSidechain === true || d.isCompactSummary === true || d.isVisibleInTranscriptOnly === true
    const text = skip ? null : promptText(content)
    if (text === null) {
      this.extend(at)
      this.splitOnPlanApproval(d, content, at)
      return
    }
    // Neuer Turn: echter Prompt oder Nachricht (z. B. einer anderen Session), die Claude arbeiten lässt.
    const human = d.isMeta !== true
    // Derselbe Prompt stand eben schon als nachgeschobener im vorigen Turn (aus der Warteschlange) – nicht doppelt.
    const prev = this.last
    if (human && prev?.asides?.at(-1) === text) prev.asides.pop()
    this.activity.turns.push({
      uuid: str(d.uuid) ?? `${at}`,
      start: at,
      end: at,
      plan: d.permissionMode === 'plan',
      prompt: human ? text : null,
      planTitle: null,
      files: [],
      branch: str(d.gitBranch),
      tickets: human ? findTickets(text) : [],
    })
  }

  /** Plan freigegeben: der Rest des Turns ist Umsetzung, nicht mehr Planung. */
  private splitOnPlanApproval(d: Obj, content: unknown, at: number): void {
    const t = this.last
    if (!t?.plan || !t.planExitId || !Array.isArray(content)) return
    const approved = content.some(
      (c) => isObj(c) && c.type === 'tool_result' && c.tool_use_id === t.planExitId && c.is_error !== true,
    )
    if (!approved) return
    delete t.planExitId
    this.activity.turns.push({
      uuid: `${str(d.uuid) ?? at}:umsetzung`,
      start: at,
      end: at,
      plan: false,
      prompt: null,
      planTitle: t.planTitle,
      files: [],
      branch: str(d.gitBranch) ?? t.branch,
      tickets: [],
    })
  }

  /** Claudes Rückblick für den Nutzer, der gerade weg war – die beste fertige Kurzfassung im Transcript. */
  private feedSystem(d: Obj): void {
    const t = this.last
    const text = d.subtype === 'away_summary' ? str(d.content) : null
    if (!t || !text) return
    const recap = clipText(text.replace(/\(turn off recaps in \/config\)\s*$/, ''), MAX_PROMPT)
    if (!recap || t.recaps?.includes(recap)) return
    t.recaps = [...(t.recaps ?? []), recap].slice(-MAX_RECAPS)
  }

  /** Prompt, den der Nutzer in den laufenden Turn nachgeschoben hat (kein eigener `user`-Eintrag). */
  private feedAttachment(d: Obj): void {
    const t = this.last
    const a = d.attachment
    if (!t || !isObj(a) || a.type !== 'queued_command' || a.commandMode !== 'prompt') return
    if (!isObj(a.origin) || a.origin.kind !== 'human') return
    const text = promptText(a.prompt)
    // Meldungen von Hintergrund-Tasks und anderen Sessions kommen auf demselben Weg, sind aber keine Prompts.
    if (!text || text.startsWith('<')) return
    if (!t.asides?.includes(text)) t.asides = [...(t.asides ?? []), text]
    for (const k of findTickets(text)) if (!t.tickets.includes(k)) t.tickets.push(k)
  }

  private feedAssistant(d: Obj): void {
    const at = Date.parse(str(d.timestamp) ?? '') || 0
    if (at) this.extend(at)
    const t = this.last
    const msg = d.message
    if (!t || !isObj(msg) || !Array.isArray(msg.content)) return
    if (d.isSidechain !== true) {
      const said = msg.content
        .filter((c): c is Obj => isObj(c) && c.type === 'text' && typeof c.text === 'string')
        .map((c) => c.text as string)
        .join('\n')
      if (said.trim()) t.reply = clipText(said, MAX_REPLY)
    }
    for (const c of msg.content) {
      if (!isObj(c) || c.type !== 'tool_use' || !isObj(c.input)) continue
      const name = String(c.name)
      if (EDIT_TOOLS.has(name)) {
        const file = str(c.input.file_path) ?? str(c.input.notebook_path)
        if (file && isAbsPath(file) && !t.files.includes(file)) t.files.push(file)
      } else if (name === 'ExitPlanMode') {
        const plan = str(c.input.plan)
        if (plan) t.planTitle = planTitle(plan) ?? t.planTitle
        if (t.plan) t.planExitId = str(c.id) ?? undefined
      } else if (/ticket/i.test(name)) {
        for (const k of findTickets(JSON.stringify(c.input))) if (!t.tickets.includes(k)) t.tickets.push(k)
      }
    }
  }
}

/** v2: Turns tragen zusätzlich Antwort, nachgeschobene Prompts und Rückblicke. */
const CACHE_VERSION = 2

interface Cache {
  v: number
  path: string | null
  offset: number
  activity: SessionActivity
}

const CHUNK = 4 * 1024 * 1024

/**
 * Liest das Transcript einer Session inkrementell und merkt sich Turns + Lese-Position in `cacheDir`,
 * damit nach einem Neustart nicht alles neu gelesen wird.
 */
export class ActivityReader {
  private parser: ActivityParser
  private path: string | null = null
  private offset = 0
  private loaded = false
  /** Cache aus älterer Version: einmal ganz neu lesen, sobald das Transcript erreichbar ist. */
  private reparse = false
  private lastSearch = 0
  private dirty = false

  constructor(
    readonly sessionId: string,
    private cacheDir: string,
  ) {
    this.parser = new ActivityParser(sessionId)
  }

  get activity(): SessionActivity {
    return this.parser.activity
  }

  /** Das Transcript lag beim letzten Lesen noch da. */
  get found(): boolean {
    return this.path !== null
  }

  private get cacheFile(): string {
    return join(this.cacheDir, `${this.sessionId}.json`)
  }

  private async load(): Promise<void> {
    if (this.loaded) return
    this.loaded = true
    const raw = parseJson(await readFile(this.cacheFile, 'utf8').catch(() => ''))
    if (isObj(raw) && typeof raw.v === 'number' && isObj(raw.activity) && Array.isArray(raw.activity.turns)) {
      const c = raw as unknown as Cache
      this.path = c.path
      this.offset = c.offset
      this.parser = new ActivityParser(this.sessionId, c.activity)
      // Ältere Turns bleiben stehen, falls es das Transcript nicht mehr gibt (aufgeräumt, Ordner umbenannt).
      this.reparse = c.v < CACHE_VERSION
    }
  }

  private chain: Promise<unknown> = Promise.resolve()

  /** Nacheinander ausführen – zwei gleichzeitige Leseläufe würden Zeilen doppelt einlesen. */
  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.chain.then(fn, fn)
    this.chain = next.catch(() => undefined)
    return next
  }

  /** Neue Zeilen lesen. Liefert true, wenn sich etwas geändert hat. */
  update(): Promise<boolean> {
    return this.serial(() => this.read())
  }

  save(): Promise<void> {
    return this.serial(() => this.write())
  }

  private async read(): Promise<boolean> {
    await this.load()
    if (!this.path) {
      if (Date.now() - this.lastSearch < 30_000) return false
      this.lastSearch = Date.now()
      this.path = await findTranscript(this.sessionId)
      if (!this.path) return false
    }
    let size: number
    try {
      size = (await stat(this.path)).size
    } catch {
      this.path = null
      return false
    }
    if (size < this.offset || this.reparse) {
      // Datei ersetzt oder Cache aus älterer Version – neu anfangen.
      this.offset = 0
      this.parser = new ActivityParser(this.sessionId)
      this.reparse = false
      this.dirty = true
    }
    if (size === this.offset) return false
    const fh = await open(this.path, 'r')
    try {
      let carry = Buffer.alloc(0)
      let pos = this.offset
      while (pos < size) {
        const len = Math.min(CHUNK, size - pos)
        const buf = Buffer.alloc(len)
        const { bytesRead } = await fh.read(buf, 0, len, pos)
        if (bytesRead <= 0) break
        pos += bytesRead
        const data = carry.length
          ? Buffer.concat([carry, buf.subarray(0, bytesRead)])
          : buf.subarray(0, bytesRead)
        const nl = data.lastIndexOf(10)
        if (nl < 0) {
          carry = data
          continue
        }
        // An Zeilenumbrüchen getrennt – UTF-8 bleibt dabei heil.
        for (const line of data.subarray(0, nl).toString('utf8').split('\n')) this.parser.feedLine(line)
        carry = data.subarray(nl + 1)
        this.offset = pos - carry.length
      }
    } finally {
      await fh.close()
    }
    this.dirty = true
    return true
  }

  private async write(): Promise<void> {
    if (!this.dirty) return
    this.dirty = false
    const data: Cache = { v: CACHE_VERSION, path: this.path, offset: this.offset, activity: this.activity }
    try {
      await mkdir(this.cacheDir, { recursive: true })
      const tmp = `${this.cacheFile}.tmp`
      await writeFile(tmp, JSON.stringify(data))
      await rename(tmp, this.cacheFile)
    } catch (e) {
      console.error('[stellwerk] Zeiterfassung: Cache speichern', e)
    }
  }
}
