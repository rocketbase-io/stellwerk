import { randomUUID } from 'node:crypto'
import { mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { ActivityReader, type SessionActivity } from '../claude/activity'
import { findTranscript } from '../claude/transcript'
import { isObj, parseJson } from '../claude/util'
import { readCommits, type FoundCommit } from './commits'
import type { SessionSpan, Store } from '../store'
import { autoText, blockFiles, buildBlocks, isNoise, pickTopic, turnPrompts, type RawBlock } from './blocks'
import {
  EDITS_PART,
  monthKey,
  monthRange,
  newestEdits,
  packBlocks,
  packEdits,
  parseBlocks,
  parseEdits,
  PART_RE,
  withEdit,
  type SharedBlock,
  type SharedEdit,
} from './journal'
import { Summarizer, normalizeSegments, runClaude, type Segment, type SummaryInput } from './summarize'
import { relativeTo } from '@shared/paths'
import { BLOCK_GAP_MS, MIN } from '@shared/time'
import { t } from '@shared/i18n'
import type {
  AppState,
  ManualEntryInput,
  TabGroup,
  TimeBlock,
  TimeBlockEdit,
  TimeCommit,
  TimeQuery,
} from '@shared/types'

const TICK_MS = 30_000
/** So oft wird ein offener Span höchstens im Store gesichert. */
const SPAN_SAVE_MS = 60_000
const GIT_CACHE_MS = 60_000
/** So oft sucht die Zeiterfassung im Hintergrund nach geschlossenen Blöcken ohne Zusammenfassung. */
const SWEEP_MS = 5 * MIN
/** So weit zurück; ältere bekommen ihren Text, sobald man sie ansieht. */
const SWEEP_BACK_MS = 14 * 24 * 60 * MIN
/** Platz für Claudes Ergebnisse im Prompt der Zusammenfassung (Zeichen, über alle Turns). */
const RESULT_BUDGET = 5000

/** Eigene Angaben zu einem Block; fehlende Felder kommen weiter automatisch. */
interface TextOverride {
  title?: string
  description?: string
  /** Woher Titel/Beschreibung stammen (fehlt = automatisch). */
  source?: 'claude' | 'manual'
  /** Thema von Hand gesetzt (null = bewusst keins). */
  topic?: string | null
  /** Claude hat den Block in eigenständige Aufträge geteilt (erster Abschnitt = dieser Block). */
  segments?: Segment[]
  /** Stand der Zusammenfassung (`SUMMARY_VERSION`); ältere Texte von Claude werden einmal neu geschrieben. */
  v?: number
  /** Letzte Änderung von Hand: entscheidet gegen Änderungen anderer Geräte, die jüngere gewinnt. */
  at?: number
}

/** 2: Zusammenfassung kennt Claudes Ergebnisse, nicht nur die Prompts. */
const SUMMARY_VERSION = 2

interface ManualEntry extends ManualEntryInput {
  id: string
  at?: number
}

interface TimeFile {
  v: 1
  texts: Record<string, TextOverride>
  manual: ManualEntry[]
  /** Eigene Änderungen an Blöcken anderer Geräte. */
  edits?: SharedEdit[]
  /** Monate und Blöcke, die für den Sync neu zu rechnen sind. */
  dirty?: string[]
  dirtyIds?: string[]
}

/** Projekte, wie der Sync sie kennt: Gruppe hier ⇄ Projekt im Briefkasten. */
export interface SharedIds {
  project(groupId: string): string | null
  group(project: string): string | null
}

/** Zeiten eines anderen eigenen Geräts, wie sie zuletzt aus dem Briefkasten kamen. */
interface RemoteDevice {
  name: string
  months: Record<string, SharedBlock[]>
  edits: SharedEdit[]
}

const DEVICE_RE = /^[\w-]{1,64}$/
const BOX_RE = /^[0-9a-f]{8,64}$/
const TRANSCRIPT_CACHE_MS = 60_000

/** Was die Zeiterfassung von einem Host braucht, auf dem ein Projekt liegt. */
export interface TimeRemote {
  /** Turns einer Session aus ihrem Transcript auf dem Host; `found`: das Transcript liegt noch dort. */
  activity(sessionId: string): Promise<{ activity: SessionActivity; found: boolean }>
  commits(cwd: string, from: number, to: number): Promise<FoundCommit[]>
}

/** Liest die Turns einer Session: lokal aus dem Transcript, sonst über den Host. */
interface Reader {
  readonly activity: SessionActivity
  readonly found: boolean
  update(): Promise<boolean>
  save(): Promise<void>
}

/**
 * Turns einer Session auf einem Host. Der letzte Stand liegt auch hier (`<sid>.remote.json`): ohne Verbindung zeigt
 * die Zeiterfassung, was sie zuletzt wusste.
 */
class RemoteReader implements Reader {
  activity: SessionActivity
  found = false
  private loaded = false
  private sig = ''
  private dirty = false

  constructor(
    private sessionId: string,
    private cacheDir: string,
    private remote: TimeRemote,
  ) {
    this.activity = { sessionId, title: null, name: null, turns: [] }
  }

  private get file(): string {
    return join(this.cacheDir, `${this.sessionId}.remote.json`)
  }

  async update(): Promise<boolean> {
    if (!this.loaded) {
      this.loaded = true
      const raw = parseJson(await readFile(this.file, 'utf8').catch(() => ''))
      if (isObj(raw) && isObj(raw.activity) && Array.isArray(raw.activity.turns)) {
        this.activity = raw.activity as unknown as SessionActivity
        this.sig = JSON.stringify(this.activity)
      }
    }
    const next = await this.remote.activity(this.sessionId).catch(() => null)
    if (!next) return false
    this.found = next.found
    const sig = JSON.stringify(next.activity)
    // Ein leerer Stand ersetzt keinen vorhandenen: das Transcript ist dann drüben nur aufgeräumt.
    if (sig === this.sig || (!next.activity.turns.length && this.activity.turns.length)) return false
    this.activity = next.activity
    this.sig = sig
    this.dirty = true
    return true
  }

  async save(): Promise<void> {
    if (!this.dirty) return
    this.dirty = false
    await mkdir(this.cacheDir, { recursive: true })
    await writeFile(this.file, JSON.stringify({ activity: this.activity }))
  }
}

/**
 * Zeiterfassung: merkt sich, wann welche Claude-Session in welcher Gruppe lief (Spans im Store), liest die
 * Transcripts dieser Sessions zu Turns und baut daraus Arbeitsblöcke. Texte von Claude und von Hand sowie
 * manuelle Einträge liegen in `<dir>/time.json`, Turn-Caches in `<dir>/turns/`.
 */
export class TimeTracker {
  private readers = new Map<string, Reader>()
  /** Laufende Sessions → Gruppe. */
  private live = new Map<string, string>()
  private texts: Record<string, TextOverride> = {}
  private manual: ManualEntry[] = []
  private timer: NodeJS.Timeout | null = null
  private lastSpanSave = 0
  private lastSweep = 0
  private gitCache = new Map<string, { at: number; commits: FoundCommit[] }>()
  private summarizer: Summarizer
  private changeTimer: NodeJS.Timeout | null = null
  private shared: SharedIds | null = null
  /** Eigene Änderungen an Blöcken anderer Geräte, je Block. */
  private foreign: Record<string, SharedEdit> = {}
  private remote = new Map<string, RemoteDevice>()
  /** Briefkasten, zu dem `remote` und das Veröffentlichte gehören. */
  private box: string | null = null
  /** Veröffentlichte Teile (Monat → Inhalt), wie sie zuletzt an den Sync gingen. */
  private parts: Record<string, Buffer> | null = null
  /** Block → Monat, in dem er veröffentlicht steht. */
  private published = new Map<string, string>()
  /** Monate und Blöcke, deren veröffentlichter Stand nicht mehr stimmt; steht mit in `time.json`. */
  private dirty = new Set<string>()
  private dirtyIds = new Set<string>()
  /** Alles neu rechnen: erstes Mal oder anderer Briefkasten. */
  private full = false
  private transcripts = new Map<string, { at: number; found: boolean }>()

  constructor(
    private store: Store,
    private dir: string,
    private groups: () => TabGroup[],
    private onChanged: () => void,
    /** Liegt die Gruppe auf einem Host: dessen Seite (Transcripts und git liegen dort). */
    private remoteOf?: (groupId: string) => TimeRemote | null,
  ) {
    this.summarizer = new Summarizer(
      (prompt) => runClaude(prompt, join(dir, 'tmp')),
      (id, s, input) => {
        if (this.texts[id]?.source === 'manual') return
        const segments = normalizeSegments(s, input)
        const head = segments?.[0] ?? s
        this.texts[id] = {
          ...this.texts[id],
          title: head.title,
          description: head.description,
          source: 'claude',
          v: SUMMARY_VERSION,
          ...(segments ? { segments } : {}),
        }
        this.touchId(id)
        void this.saveFile()
        this.changed()
      },
    )
  }

  /** Verbindet die Zeiterfassung mit dem Sync; ohne ihn bleibt alles beim Gerät. */
  setShared(ids: SharedIds): void {
    this.shared = ids
  }

  private get file(): string {
    return join(this.dir, 'time.json')
  }

  async start(): Promise<void> {
    const raw = parseJson(await readFile(this.file, 'utf8').catch(() => ''))
    if (isObj(raw)) {
      if (isObj(raw.texts)) this.texts = raw.texts as Record<string, TextOverride>
      if (Array.isArray(raw.manual))
        this.manual = (raw.manual as ManualEntry[]).filter((m) => isObj(m) && m.id)
      for (const e of parseEdits(Buffer.from(JSON.stringify({ v: 1, edits: raw.edits ?? [] }))))
        this.foreign[e.id] = e
      const strings = (v: unknown): string[] =>
        Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').slice(0, 5000) : []
      this.dirty = new Set(strings(raw.dirty).filter((m) => PART_RE.test(m)))
      this.dirtyIds = new Set(strings(raw.dirtyIds))
    }
    await this.loadRemote()
    this.timer = setInterval(() => void this.tick(), TICK_MS)
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer)
    this.extendLive(true)
    for (const r of this.readers.values()) void r.save()
  }

  setSummaries(on: boolean): void {
    if (!on) this.summarizer.clear()
    else this.changed()
  }

  // ---------- Erfassung ----------

  /** Aktuellen Zustand der Tabs übernehmen: welche Session läuft in welcher Gruppe. */
  observe(state: AppState): void {
    const next = new Map<string, string>()
    for (const t of state.tabs) if (t.claude?.sessionId && t.groupId) next.set(t.claude.sessionId, t.groupId)
    const changed = next.size !== this.live.size || [...next].some(([s, g]) => this.live.get(s) !== g)
    this.live = next
    this.extendLive(changed)
  }

  private extendLive(force: boolean): void {
    const now = Date.now()
    let structural = false
    const spans = this.store.data.sessionSpans
    for (const [sessionId, groupId] of this.live) {
      let last: SessionSpan | undefined
      for (let i = spans.length - 1; i >= 0; i--)
        if (spans[i].sessionId === sessionId) {
          last = spans[i]
          break
        }
      if (last && last.groupId === groupId && now - last.to <= BLOCK_GAP_MS) last.to = now
      else {
        spans.push({ sessionId, groupId, from: now, to: now })
        structural = true
      }
    }
    if (structural || force || now - this.lastSpanSave > SPAN_SAVE_MS) {
      this.lastSpanSave = now
      this.store.update(() => {})
    }
  }

  private async tick(): Promise<void> {
    this.extendLive(false)
    let changed = false
    for (const sid of this.live.keys()) {
      const r = this.reader(sid)
      if (await r.update()) {
        changed = true
        await r.save()
      }
    }
    // Offene Blöcke wachsen, geschlossene bekommen ihre Zusammenfassung → Renderer neu laden lassen.
    if (changed || this.live.size > 0) this.changed()
    this.sweep()
  }

  /**
   * Zusammenfassungen entstehen beim Abfragen der Blöcke – ohne offene Zeit-Ansicht fragt niemand. Darum hier
   * regelmäßig selbst fragen, sonst stehen tagelang nur automatische Texte da.
   */
  private sweep(): void {
    const now = Date.now()
    if (!this.store.data.timeSummaries || now - this.lastSweep < SWEEP_MS) return
    this.lastSweep = now
    void this.blocks({ from: now - SWEEP_BACK_MS, to: now }).catch((e) =>
      console.error('[stellwerk] Zeiterfassung: Zusammenfassungen', e),
    )
  }

  private reader(sid: string): Reader {
    let r = this.readers.get(sid)
    if (!r) {
      const remote = this.remoteOf?.(this.groupOfSession(sid) ?? '')
      r = remote
        ? new RemoteReader(sid, join(this.dir, 'turns'), remote)
        : new ActivityReader(sid, join(this.dir, 'turns'))
      this.readers.set(sid, r)
    }
    return r
  }

  /** Gruppe, in der eine Session läuft oder zuletzt lief. */
  private groupOfSession(sid: string): string | null {
    const live = this.live.get(sid)
    if (live) return live
    let last: SessionSpan | null = null
    for (const s of this.store.data.sessionSpans)
      if (s.sessionId === sid && (!last || s.to > last.to)) last = s
    return last?.groupId ?? null
  }

  private changed(): void {
    if (this.changeTimer) return
    this.changeTimer = setTimeout(() => {
      this.changeTimer = null
      this.onChanged()
    }, 300)
  }

  // ---------- Abfrage ----------

  /**
   * Blöcke dieses Geräts und, mit Sync, die der anderen eigenen Geräte. `quiet`: nur lesen, keine
   * Zusammenfassungen anstoßen (Export über lange Zeiträume).
   */
  async blocks(q: TimeQuery, opts: { quiet?: boolean } = {}): Promise<TimeBlock[]> {
    const edits = this.edits()
    const out: TimeBlock[] = []
    const taken = new Set<string>()
    for (const b of await this.ownBlocks(q, opts)) {
      taken.add(b.id)
      const next = withEdit(b, this.ownAt(b.id), edits.get(b.id))
      if (next) out.push(next)
    }
    out.push(...(await this.remoteBlocks(q, taken, edits)))
    return out.filter((b) => b.end >= q.from && b.start < q.to).sort((a, b) => a.start - b.start)
  }

  /** Jüngste Änderung je Block, von hier und von den anderen Geräten. */
  private edits(): Map<string, SharedEdit> {
    return newestEdits([Object.values(this.foreign), ...[...this.remote.values()].map((d) => d.edits)])
  }

  /** Wann der eigene Stand eines Blocks zuletzt von Hand geändert wurde. */
  private ownAt(id: string): number {
    return (this.manual.find((m) => m.id === id) ?? this.texts[id])?.at ?? 0
  }

  private async hasTranscript(sid: string): Promise<boolean> {
    const hit = this.transcripts.get(sid)
    if (hit && Date.now() - hit.at < TRANSCRIPT_CACHE_MS) return hit.found
    const found = this.remoteOf?.(this.groupOfSession(sid) ?? '')
      ? this.reader(sid).found
      : (await findTranscript(sid)) !== null
    this.transcripts.set(sid, { at: Date.now(), found })
    if (this.transcripts.size > 2000) this.transcripts.delete(this.transcripts.keys().next().value!)
    return found
  }

  /** Blöcke anderer Geräte im Zeitraum, deren Projekt es hier gibt. Was schon in `taken` steht, kommt nicht doppelt. */
  private async remoteBlocks(
    q: TimeQuery,
    taken: Set<string>,
    edits: Map<string, SharedEdit>,
  ): Promise<TimeBlock[]> {
    const shared = this.shared
    if (!shared || !this.remote.size) return []
    const groups = new Set(this.groups().map((g) => g.id))
    // Ein Block steht im Monat seines Beginns und kann in den nächsten reichen.
    const first = monthKey(q.from - 40 * 24 * 60 * MIN)
    const last = monthKey(q.to)
    const now = Date.now()
    const out: TimeBlock[] = []
    for (const dev of this.remote.values())
      for (const [month, list] of Object.entries(dev.months)) {
        if (month < first || month > last) continue
        for (const b of list) {
          if (taken.has(b.id)) continue
          const groupId = shared.group(b.project)
          if (!groupId || !groups.has(groupId) || (q.groupId && groupId !== q.groupId)) continue
          const block = withEdit(
            {
              id: b.id,
              groupId,
              sessionId: b.session,
              kind: b.kind,
              topic: b.topic,
              start: b.start,
              end: b.end,
              agentMs: b.agentMs,
              title: b.title,
              description: b.description,
              source: b.source,
              commits: b.commits,
              files: b.files,
              prompts: b.prompts,
              open: b.open && now - b.end < 2 * BLOCK_GAP_MS,
              transcript: false,
              device: dev.name,
            },
            b.at,
            edits.get(b.id),
          )
          if (!block || block.end < q.from || block.start >= q.to) continue
          taken.add(b.id)
          if (block.sessionId) block.transcript = await this.hasTranscript(block.sessionId)
          out.push(block)
        }
      }
    return out
  }

  private async ownBlocks(q: TimeQuery, opts: { quiet?: boolean } = {}): Promise<TimeBlock[]> {
    const from = q.from - BLOCK_GAP_MS
    const to = q.to + BLOCK_GAP_MS
    const spans = this.store.data.sessionSpans
    const sids = new Set(
      spans
        .filter((s) => s.to >= from && s.from <= to && (!q.groupId || s.groupId === q.groupId))
        .map((s) => s.sessionId),
    )
    const activities = []
    const found = new Set<string>()
    for (const sid of sids) {
      const r = this.reader(sid)
      if (await r.update()) await r.save()
      activities.push(r.activity)
      if (r.found) found.add(sid)
    }
    /** Texte der Abschnitte 2+ geteilter Blöcke (eigene Änderungen in `texts` gehen vor). */
    const segText = new Map<string, TextOverride>()
    const raw = buildBlocks(activities, spans)
      .flatMap((b) => this.split(b, segText))
      .filter((b) => b.end >= q.from && b.start < q.to && (!q.groupId || b.groupId === q.groupId))

    const groups = new Map(this.groups().map((g) => [g.id, g]))
    const commitsByBlock = await this.assignCommits(raw, groups, q)
    const now = Date.now()
    const result: TimeBlock[] = []
    for (const b of raw) {
      const group = groups.get(b.groupId)
      if (!group) continue
      const session = activities.find((a) => a.sessionId === b.sessionId)!
      const commits = commitsByBlock.get(b.id) ?? []
      const auto = autoText(b, session, commits)
      const text = this.texts[b.id] ?? segText.get(b.id)
      const open = now - b.end < BLOCK_GAP_MS && this.live.has(b.sessionId)
      // Rückfrage nach einer Pause, einzelnes /compact …: kein Eintrag (außer er wurde von Hand beschriftet).
      if (!open && !text?.source && isNoise(b, commits)) continue
      const topic = text?.topic !== undefined ? text.topic : pickTopic(b.turns, commits)
      result.push({
        id: b.id,
        groupId: b.groupId,
        sessionId: b.sessionId,
        kind: b.kind,
        topic,
        start: b.start,
        end: b.end,
        agentMs: b.agentMs,
        title: text?.title ?? auto.title,
        description: text?.description ?? auto.description,
        source: text?.source ?? 'auto',
        commits,
        files: blockFiles(b.turns).length,
        prompts: b.turns.reduce((n, t) => n + turnPrompts(t).length, 0),
        open,
        transcript: found.has(b.sessionId),
      })
      // Ältere Texte von Claude kannten nur die Prompts – neu schreiben, solange das Transcript das Ergebnis hergibt.
      const own = this.texts[b.id]
      const outdated =
        own?.source === 'claude' &&
        (own.v ?? 1) < SUMMARY_VERSION &&
        !own.segments &&
        b.turns.some((turn) => turn.reply)
      if (!opts.quiet && !open && (!text?.source || outdated) && this.store.data.timeSummaries)
        this.summarizer.enqueue(b.id, this.summaryInput(b, group, commits, topic))
    }
    for (const m of this.manual) {
      if (m.end < q.from || m.start >= q.to || (q.groupId && m.groupId !== q.groupId)) continue
      if (!groups.has(m.groupId)) continue
      result.push({
        id: m.id,
        groupId: m.groupId,
        sessionId: null,
        kind: 'manual',
        topic: m.topic,
        start: m.start,
        end: m.end,
        agentMs: 0,
        title: m.title,
        description: m.description,
        source: 'manual',
        commits: [],
        files: 0,
        prompts: 0,
        open: false,
        transcript: false,
      })
    }
    return result.sort((a, b) => a.start - b.start)
  }

  /** Block an den von Claude erkannten Auftragsgrenzen teilen (Abschnitt 2+ bekommt id `session:turn`). */
  private split(b: RawBlock, segText: Map<string, TextOverride>): RawBlock[] {
    const segs = this.texts[b.id]?.segments
    if (!segs || segs.length < 2) return [b]
    const cuts = segs.slice(1).map((g) => b.turns.findIndex((t) => t.uuid === g.turn))
    if (cuts.some((c) => c <= 0)) return [b]
    const bounds = [0, ...cuts, b.turns.length]
    const total = Math.max(1, b.end - b.start)
    const parts: RawBlock[] = []
    for (let n = 0; n < bounds.length - 1; n++) {
      const turns = b.turns.slice(bounds[n], bounds[n + 1])
      const start = n === 0 ? b.start : Math.max(b.start, turns[0].start)
      const end = n === bounds.length - 2 ? b.end : Math.min(b.end, b.turns[bounds[n + 1]].start)
      const id = n === 0 ? b.id : `${b.sessionId}:${segs[n].turn}`
      if (n > 0) {
        const own = this.texts[id]
        const seg = { title: segs[n].title, description: segs[n].description, source: 'claude' as const }
        segText.set(id, own?.source ? own : { ...own, ...seg })
      }
      parts.push({ ...b, id, turns, start, end, agentMs: Math.round((b.agentMs * (end - start)) / total) })
    }
    return parts
  }

  private summaryInput(
    b: RawBlock,
    group: TabGroup,
    commits: TimeCommit[],
    topic: string | null,
  ): SummaryInput {
    // Turns mit Prompt des Nutzers; ohne (Task-Meldung, Nachricht einer anderen Session) zählt nur, was Claude
    // daraufhin gemeldet hat – sonst bliebe von selbstständiger Arbeit nichts übrig.
    const asked = b.turns.filter((turn) => turnPrompts(turn).length > 0 || turn.reply)
    const perResult = Math.max(120, Math.floor(RESULT_BUDGET / Math.max(1, asked.length)))
    return {
      project: group.name,
      projectDescription: group.description,
      kind: b.kind,
      minutes: Math.round((b.end - b.start) / MIN),
      topic,
      prompts: asked.map((turn) => turnPrompts(turn).join(' · ') || t('time:summary.noPrompt')),
      results: asked.map((turn) => (turn.reply ? turn.reply.slice(0, perResult) : null)),
      recaps: b.turns.flatMap((turn) => turn.recaps ?? []).slice(-3),
      turnIds: asked.map((t) => t.uuid),
      turnStarts: asked.map((t) => t.start),
      end: b.end,
      planTitles: [...new Set(b.turns.map((t) => t.planTitle).filter((p): p is string => Boolean(p)))],
      commits: commits.map((c) => c.subject),
      files: blockFiles(b.turns).map((f) => relativeTo(group.cwd, f) || f),
    }
  }

  /**
   * Eigene Commits im Gruppenordner dem Block zuordnen, in dessen Zeitraum sie fallen. Bei parallelen Sessions
   * gewinnt der Block, dessen Session die meisten Dateien des Commits geändert hat, sonst der jüngste.
   */
  private async assignCommits(
    raw: RawBlock[],
    groups: Map<string, TabGroup>,
    q: TimeQuery,
  ): Promise<Map<string, TimeCommit[]>> {
    const out = new Map<string, TimeCommit[]>()
    for (const gid of new Set(raw.map((b) => b.groupId))) {
      const g = groups.get(gid)
      if (!g) continue
      const commits = await this.commits(gid, g.cwd, q.from - BLOCK_GAP_MS, q.to + BLOCK_GAP_MS)
      const blocks = raw.filter((b) => b.groupId === gid)
      const filesOf = new Map(blocks.map((b) => [b.id, new Set(blockFiles(b.turns))]))
      for (const { commit, files } of commits) {
        const score = (b: RawBlock): number => files.filter((f) => filesOf.get(b.id)!.has(f)).length
        const hit = blocks
          .filter((b) => commit.at >= b.start - MIN && commit.at <= b.end + 2 * MIN)
          .sort((a, b) => score(b) - score(a) || b.start - a.start)[0]
        if (!hit) continue
        const list = out.get(hit.id) ?? []
        list.push(commit)
        out.set(hit.id, list)
      }
    }
    for (const list of out.values()) list.sort((a, b) => a.at - b.at)
    return out
  }

  private async commits(groupId: string, cwd: string, from: number, to: number): Promise<FoundCommit[]> {
    const key = `${groupId}|${cwd}|${Math.floor(from / MIN)}|${Math.floor(to / MIN)}`
    const hit = this.gitCache.get(key)
    if (hit && Date.now() - hit.at < GIT_CACHE_MS) return hit.commits
    const remote = this.remoteOf?.(groupId)
    // Ohne Verbindung zum Host: keine Commits, und nichts merken – beim nächsten Mal erneut fragen.
    const commits = remote
      ? await remote.commits(cwd, from, to).catch(() => null)
      : await readCommits(cwd, from, to)
    if (!commits) return []
    this.gitCache.set(key, { at: Date.now(), commits })
    if (this.gitCache.size > 200) this.gitCache.delete(this.gitCache.keys().next().value!)
    return commits
  }

  // ---------- Bearbeiten ----------

  async edit(id: string, e: TimeBlockEdit): Promise<void> {
    const now = Date.now()
    const win = this.edits().get(id)
    const m = this.manual.find((x) => x.id === id)
    if (m) {
      // Eine jüngere Änderung eines anderen Geräts gilt schon: von ihr aus weiter, sonst ginge sie hier verloren.
      if (win && win.at > (m.at ?? 0) && !win.deleted) {
        if (win.title) m.title = win.title
        if (win.description !== undefined) m.description = win.description
        if (win.topic !== undefined) m.topic = win.topic
        if (win.start !== undefined && win.end !== undefined) {
          m.start = win.start
          m.end = win.end
        }
      }
      this.touch(m.start)
      if (e.title !== undefined) m.title = e.title.trim() || m.title
      if (e.description !== undefined) m.description = e.description
      if (e.topic !== undefined) m.topic = e.topic?.trim() || null
      if (e.start !== undefined && e.end !== undefined && e.end > e.start) {
        m.start = e.start
        m.end = e.end
      }
      m.at = now
      this.touch(m.start)
    } else if (this.isRemote(id)) {
      // Der Block gehört einem anderen Gerät: die Änderung geht als eigener Eintrag mit, dort gewinnt die jüngste.
      const next: SharedEdit = { ...win, id, at: now }
      delete next.deleted
      if (e.title?.trim()) next.title = e.title.trim()
      if (e.description !== undefined) next.description = e.description
      if (e.topic !== undefined) next.topic = e.topic?.trim() || null
      if (e.start !== undefined && e.end !== undefined && e.end > e.start) {
        next.start = e.start
        next.end = e.end
      }
      this.foreign[id] = next
    } else {
      const cur = this.texts[id] ?? {}
      const next: TextOverride = e.reset ? { topic: cur.topic } : { ...cur }
      if (win && win.at > (cur.at ?? 0) && !e.reset) {
        const shown = await this.findBlock(id)
        if (shown && (win.title !== undefined || win.description !== undefined)) {
          next.title = shown.title
          next.description = shown.description
          next.source = 'manual'
        }
        if (win.topic !== undefined) next.topic = win.topic
      }
      if (e.title !== undefined || e.description !== undefined) {
        const base = next.source ? next : await this.findBlock(id)
        next.title = e.title?.trim() || base?.title || ''
        next.description = e.description ?? base?.description ?? ''
        next.source = 'manual'
      }
      if (e.topic !== undefined) next.topic = e.topic?.trim() || null
      next.at = now
      this.texts[id] = next
      this.touchId(id)
    }
    await this.saveFile()
    this.changed()
  }

  private isRemote(id: string): boolean {
    for (const dev of this.remote.values())
      for (const list of Object.values(dev.months)) if (list.some((b) => b.id === id)) return true
    return false
  }

  /** Aktuellen Block suchen (für die Übernahme der automatischen Texte beim ersten Bearbeiten). */
  private async findBlock(id: string): Promise<TimeBlock | null> {
    const sid = id.split(':')[0]
    const spans = this.store.data.sessionSpans.filter((s) => s.sessionId === sid)
    if (!spans.length) return null
    const from = Math.min(...spans.map((s) => s.from))
    const to = Math.max(...spans.map((s) => s.to)) + 1
    return (await this.blocks({ from, to })).find((b) => b.id === id) ?? null
  }

  async addManual(input: ManualEntryInput): Promise<string> {
    const id = `m:${randomUUID()}`
    this.manual.push({
      id,
      groupId: input.groupId,
      start: Math.min(input.start, input.end),
      end: Math.max(input.start, input.end),
      title: input.title.trim() || t('time:manual.defaultTitle'),
      description: input.description,
      topic: input.topic?.trim() || null,
      at: Date.now(),
    })
    this.touch(Math.min(input.start, input.end))
    await this.saveFile()
    this.changed()
    return id
  }

  async removeManual(id: string): Promise<void> {
    const own = this.manual.find((m) => m.id === id)
    if (own) this.touch(own.start)
    else if (this.isRemote(id)) this.foreign[id] = { id, at: Date.now(), deleted: true }
    this.manual = this.manual.filter((m) => m.id !== id)
    await this.saveFile()
    this.changed()
  }

  // ---------- Sync mit den eigenen anderen Geräten ----------

  private touch(start: number): void {
    this.dirty.add(monthKey(start))
  }

  /** Der Monat eines Blocks steht erst fest, wenn das Veröffentlichte geladen ist. */
  private touchId(id: string): void {
    this.dirtyIds.add(id)
  }

  private journalDir(box: string): string {
    return join(this.dir, 'journal', box)
  }

  /**
   * Gehört das Gemerkte zu einem anderen Briefkasten (Sync neu eingerichtet), gilt nichts davon mehr: die Projekte
   * heißen dort anders.
   */
  private async useBox(box: string): Promise<void> {
    if (this.box !== box) {
      this.box = box
      this.remote.clear()
      this.foreign = {}
      this.parts = null
      await rm(join(this.dir, 'journal'), { recursive: true, force: true }).catch(() => undefined)
      await this.saveRemote()
      await this.saveFile()
    }
    if (this.parts) return
    // Zuletzt Veröffentlichtes von der Platte: so wird nach einem Neustart nur der jüngste Zeitraum neu gerechnet.
    this.parts = {}
    this.published.clear()
    this.full = true
    const names = await readdir(this.journalDir(box)).catch(() => [] as string[])
    for (const name of names) {
      const part = name.replace(/\.json$/, '')
      if (!PART_RE.test(part) || part === EDITS_PART) continue
      const data = await readFile(join(this.journalDir(box), name)).catch(() => null)
      if (!data) continue
      this.parts[part] = data
      for (const b of parseBlocks(data)) this.published.set(b.id, part)
      this.full = false
    }
  }

  /**
   * Was die anderen Geräte von hier bekommen: eigene Blöcke je Monat (UTC) und eigene Änderungen an fremden Blöcken.
   * Neu gerechnet werden der laufende und der vorige Monat und was sich sonst geändert hat; der Rest bleibt Byte für
   * Byte gleich, damit der Sync ihn nicht erneut überträgt.
   */
  async journal(box: string): Promise<Record<string, Buffer>> {
    const shared = this.shared
    if (!shared || !BOX_RE.test(box)) return {}
    await this.useBox(box)
    const parts = this.parts!
    const now = Date.now()
    const recent = [monthKey(now), monthKey(monthRange(monthKey(now)).from - 1)]
    let months: string[]
    const pending = this.dirty.size + this.dirtyIds.size > 0
    for (const id of this.dirtyIds) {
      const month = this.published.get(id)
      if (month) this.dirty.add(month)
    }
    if (this.full) {
      let first = now
      for (const span of this.store.data.sessionSpans) first = Math.min(first, span.from)
      for (const m of this.manual) first = Math.min(first, m.start)
      months = []
      for (let t = first; monthKey(t) <= recent[0]; t = monthRange(monthKey(t)).to) months.push(monthKey(t))
      for (const k of Object.keys(parts)) delete parts[k]
      this.published.clear()
    } else months = [...new Set([...this.dirty, ...recent])]
    this.dirty = new Set()
    this.dirtyIds = new Set()
    this.full = false
    const edits = this.edits()
    const dir = this.journalDir(box)
    await mkdir(dir, { recursive: true }).catch(() => undefined)
    for (const month of months) {
      const { from, to } = monthRange(month)
      const before = new Set(this.readers.keys())
      const list: SharedBlock[] = []
      for (const b of await this.ownBlocks({ from, to }, { quiet: true })) {
        // Ein Block steht im Monat seines Beginns, auch wenn er in den nächsten reicht.
        if (b.start < from || b.start >= to) continue
        const project = shared.project(b.groupId)
        if (!project) continue
        const at = this.ownAt(b.id)
        const e = edits.get(b.id)
        const r = withEdit(b, at, e)
        if (!r) continue
        list.push({
          id: r.id,
          project,
          session: r.sessionId,
          kind: r.kind,
          topic: r.topic,
          start: r.start,
          end: r.end,
          agentMs: r.agentMs,
          title: r.title,
          description: r.description,
          source: r.source,
          commits: r.commits,
          files: r.files,
          prompts: r.prompts,
          open: r.open,
          at: e && e.at > at ? e.at : at,
        })
        this.published.set(b.id, month)
      }
      // Alte Monate laden viele Sessions; nur behalten, was ohnehin gebraucht wird.
      for (const sid of this.readers.keys())
        if (!before.has(sid) && !this.live.has(sid)) this.readers.delete(sid)
      const file = join(dir, `${month}.json`)
      if (!list.length) {
        delete parts[month]
        await rm(file, { force: true }).catch(() => undefined)
        continue
      }
      const data = packBlocks(list)
      if (parts[month]?.equals(data)) continue
      parts[month] = data
      await writeFile(`${file}.tmp`, data)
        .then(() => rename(`${file}.tmp`, file))
        .catch((err) => console.error('[stellwerk] Zeiterfassung: Stand für den Sync speichern', err))
    }
    if (pending) await this.saveFile()
    const mine = Object.values(this.foreign)
    const out = { ...parts }
    if (mine.length) out[EDITS_PART] = packEdits(mine)
    return out
  }

  /** Teile eines anderen Geräts aus dem Briefkasten; null = der Teil ist dort weg. Alles wird geprüft. */
  async applyRemote(
    box: string,
    device: string,
    name: string,
    parts: Record<string, Buffer | null>,
  ): Promise<void> {
    if (!BOX_RE.test(box) || !DEVICE_RE.test(device)) return
    await this.useBox(box)
    const dev = this.remote.get(device) ?? { name: '', months: {}, edits: [] }
    dev.name = name.slice(0, 60) || '?'
    for (const [part, data] of Object.entries(parts)) {
      if (!PART_RE.test(part)) continue
      if (part === EDITS_PART) {
        for (const e of dev.edits) this.touchId(e.id)
        dev.edits = data ? parseEdits(data) : []
        for (const e of dev.edits) this.touchId(e.id)
      } else if (data) dev.months[part] = parseBlocks(data)
      else delete dev.months[part]
    }
    if (Object.keys(dev.months).length || dev.edits.length) this.remote.set(device, dev)
    else this.remote.delete(device)
    await this.saveRemote()
    this.changed()
  }

  private get remoteFile(): string {
    return join(this.dir, 'remote.json')
  }

  private async loadRemote(): Promise<void> {
    const raw = parseJson(await readFile(this.remoteFile, 'utf8').catch(() => ''))
    if (!isObj(raw) || typeof raw.box !== 'string' || !isObj(raw.devices)) return
    this.box = raw.box
    for (const [id, d] of Object.entries(raw.devices)) {
      if (!DEVICE_RE.test(id) || !isObj(d)) continue
      const months: RemoteDevice['months'] = {}
      for (const [month, blocks] of Object.entries(isObj(d.months) ? d.months : {}))
        if (PART_RE.test(month) && month !== EDITS_PART)
          months[month] = parseBlocks(Buffer.from(JSON.stringify({ v: 1, blocks })))
      this.remote.set(id, {
        name: typeof d.name === 'string' ? d.name.slice(0, 60) : '?',
        months,
        edits: parseEdits(Buffer.from(JSON.stringify({ v: 1, edits: d.edits ?? [] }))),
      })
    }
  }

  private savingRemote = Promise.resolve()
  private saveRemote(): Promise<void> {
    this.savingRemote = this.savingRemote.then(async () => {
      try {
        await mkdir(this.dir, { recursive: true })
        const tmp = `${this.remoteFile}.tmp`
        await writeFile(
          tmp,
          JSON.stringify({ v: 1, box: this.box, devices: Object.fromEntries(this.remote) }),
        )
        await rename(tmp, this.remoteFile)
      } catch (e) {
        console.error('[stellwerk] Zeiterfassung: Zeiten anderer Geräte speichern', e)
      }
    })
    return this.savingRemote
  }

  private saving = Promise.resolve()
  private saveFile(): Promise<void> {
    this.saving = this.saving.then(async () => {
      const data: TimeFile = {
        v: 1,
        texts: this.texts,
        manual: this.manual,
        edits: Object.values(this.foreign),
        dirty: [...this.dirty],
        dirtyIds: [...this.dirtyIds],
      }
      try {
        await mkdir(this.dir, { recursive: true })
        const tmp = `${this.file}.tmp`
        await writeFile(tmp, JSON.stringify(data, null, 1))
        await rename(tmp, this.file)
      } catch (e) {
        console.error('[stellwerk] Zeiterfassung speichern', e)
      }
    })
    return this.saving
  }
}
