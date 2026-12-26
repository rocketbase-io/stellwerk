import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { join, relative } from 'node:path'
import { ActivityReader } from '../claude/activity'
import { isObj, parseJson } from '../claude/util'
import { run } from '../inspect/exec'
import type { SessionSpan, Store } from '../store'
import { autoText, blockFiles, buildBlocks, isNoise, pickTopic, turnPrompts, type RawBlock } from './blocks'
import { Summarizer, normalizeSegments, runClaude, type Segment, type SummaryInput } from './summarize'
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
}

/** 2: Zusammenfassung kennt Claudes Ergebnisse, nicht nur die Prompts. */
const SUMMARY_VERSION = 2

interface ManualEntry extends ManualEntryInput {
  id: string
}

interface TimeFile {
  v: 1
  texts: Record<string, TextOverride>
  manual: ManualEntry[]
}

/**
 * Zeiterfassung: merkt sich, wann welche Claude-Session in welcher Gruppe lief (Spans im Store), liest die
 * Transcripts dieser Sessions zu Turns und baut daraus Arbeitsblöcke. Texte von Claude und von Hand sowie
 * manuelle Einträge liegen in `<dir>/time.json`, Turn-Caches in `<dir>/turns/`.
 */
export class TimeTracker {
  private readers = new Map<string, ActivityReader>()
  /** Laufende Sessions → Gruppe. */
  private live = new Map<string, string>()
  private texts: Record<string, TextOverride> = {}
  private manual: ManualEntry[] = []
  private timer: NodeJS.Timeout | null = null
  private lastSpanSave = 0
  private lastSweep = 0
  private gitCache = new Map<string, { at: number; commits: { commit: TimeCommit; files: string[] }[] }>()
  private repoCache = new Map<string, { email: string | null; root: string }>()
  private summarizer: Summarizer
  private changeTimer: NodeJS.Timeout | null = null

  constructor(
    private store: Store,
    private dir: string,
    private groups: () => TabGroup[],
    private onChanged: () => void,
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
        void this.saveFile()
        this.changed()
      },
    )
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
    }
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

  private reader(sid: string): ActivityReader {
    let r = this.readers.get(sid)
    if (!r) {
      r = new ActivityReader(sid, join(this.dir, 'turns'))
      this.readers.set(sid, r)
    }
    return r
  }

  private changed(): void {
    if (this.changeTimer) return
    this.changeTimer = setTimeout(() => {
      this.changeTimer = null
      this.onChanged()
    }, 300)
  }

  // ---------- Abfrage ----------

  /** `quiet`: nur lesen, keine Zusammenfassungen anstoßen (Export über lange Zeiträume). */
  async blocks(q: TimeQuery, opts: { quiet?: boolean } = {}): Promise<TimeBlock[]> {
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
      files: blockFiles(b.turns).map((f) => (f.startsWith(group.cwd) ? relative(group.cwd, f) : f)),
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
      const commits = await this.commits(g.cwd, q.from - BLOCK_GAP_MS, q.to + BLOCK_GAP_MS)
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

  private async commits(
    cwd: string,
    from: number,
    to: number,
  ): Promise<{ commit: TimeCommit; files: string[] }[]> {
    const key = `${cwd}|${Math.floor(from / MIN)}|${Math.floor(to / MIN)}`
    const hit = this.gitCache.get(key)
    if (hit && Date.now() - hit.at < GIT_CACHE_MS) return hit.commits
    if (!this.repoCache.has(cwd)) {
      const email = (await run('git', ['-C', cwd, 'config', 'user.email']))?.trim() || null
      const root = (await run('git', ['-C', cwd, 'rev-parse', '--show-toplevel']))?.trim() || cwd
      this.repoCache.set(cwd, { email, root })
    }
    const { email, root } = this.repoCache.get(cwd)!
    const out = await run(
      'git',
      [
        '-C',
        cwd,
        'log',
        '--all',
        '--name-only',
        `--since=@${Math.floor(from / 1000)}`,
        `--until=@${Math.ceil(to / 1000)}`,
        '--format=%x1e%H%x09%ct%x09%ae%x09%s',
      ],
      5000,
    )
    const seen = new Set<string>()
    const commits: { commit: TimeCommit; files: string[] }[] = []
    for (const rec of (out ?? '').split('\x1e')) {
      const [head, ...fileLines] = rec.split('\n')
      const [hash, ct, ae, ...rest] = head.split('\t')
      if (!hash || !ct || seen.has(hash) || (email && ae !== email)) continue
      seen.add(hash)
      commits.push({
        commit: { hash, at: Number(ct) * 1000, subject: rest.join('\t') },
        files: fileLines.filter(Boolean).map((f) => join(root, f)),
      })
    }
    this.gitCache.set(key, { at: Date.now(), commits })
    if (this.gitCache.size > 200) this.gitCache.delete(this.gitCache.keys().next().value!)
    return commits
  }

  // ---------- Bearbeiten ----------

  async edit(id: string, e: TimeBlockEdit): Promise<void> {
    const m = this.manual.find((x) => x.id === id)
    if (m) {
      if (e.title !== undefined) m.title = e.title.trim() || m.title
      if (e.description !== undefined) m.description = e.description
      if (e.topic !== undefined) m.topic = e.topic?.trim() || null
      if (e.start !== undefined && e.end !== undefined && e.end > e.start) {
        m.start = e.start
        m.end = e.end
      }
    } else {
      const cur = this.texts[id] ?? {}
      const next: TextOverride = e.reset ? { topic: cur.topic } : { ...cur }
      if (e.title !== undefined || e.description !== undefined) {
        const base = cur.source ? cur : await this.findBlock(id)
        next.title = e.title?.trim() || base?.title || ''
        next.description = e.description ?? base?.description ?? ''
        next.source = 'manual'
      }
      if (e.topic !== undefined) next.topic = e.topic?.trim() || null
      if (Object.keys(next).length) this.texts[id] = next
      else delete this.texts[id]
    }
    await this.saveFile()
    this.changed()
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
    })
    await this.saveFile()
    this.changed()
    return id
  }

  async removeManual(id: string): Promise<void> {
    this.manual = this.manual.filter((m) => m.id !== id)
    await this.saveFile()
    this.changed()
  }

  private saving = Promise.resolve()
  private saveFile(): Promise<void> {
    this.saving = this.saving.then(async () => {
      const data: TimeFile = { v: 1, texts: this.texts, manual: this.manual }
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
