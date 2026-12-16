import { describe, expect, it } from 'vitest'
import { ActivityParser, findTickets, type SessionActivity, type Turn } from '../src/main/claude/activity'
import { autoText, buildBlocks, cleanPrompt, isNoise, pickTopic, turnPrompts } from '../src/main/time/blocks'
import { buildSummaryPrompt, normalizeSegments, parseSummary, Summarizer } from '../src/main/time/summarize'
import { unionMs, weekStart, isoWeek } from '../src/shared/time'
import { setLanguage } from '../src/shared/i18n'

const T0 = Date.parse('2026-12-07T09:00:00.000Z')
const at = (min: number): string => new Date(T0 + min * 60_000).toISOString()

const user = (min: number, content: unknown, extra: Record<string, unknown> = {}): string =>
  JSON.stringify({
    type: 'user',
    uuid: `u${min}`,
    timestamp: at(min),
    permissionMode: 'auto',
    gitBranch: 'develop',
    message: { role: 'user', content },
    ...extra,
  })
const assistant = (min: number, tools: { name: string; input: unknown }[] = []): string =>
  JSON.stringify({
    type: 'assistant',
    timestamp: at(min),
    message: {
      role: 'assistant',
      content: [{ type: 'text', text: 'ok' }, ...tools.map((t) => ({ type: 'tool_use', ...t }))],
    },
  })

function parse(lines: string[]): SessionActivity {
  const p = new ActivityParser('s1')
  for (const l of lines) p.feedLine(l)
  return p.activity
}

describe('ActivityParser', () => {
  it('erkennt Turns, Plan-Modus, Plan-Titel und geänderte Dateien', () => {
    const a = parse([
      JSON.stringify({ type: 'api-request-blob', sessionId: 's1', huge: 'x' }),
      user(0, 'Plane die Zeiterfassung', { permissionMode: 'plan' }),
      assistant(3, [{ name: 'ExitPlanMode', input: { plan: 'Intro\n# Zeiterfassung bauen\n…' } }]),
      user(4, [{ type: 'tool_result', content: 'ok' }]),
      user(5, 'Los geht’s'),
      assistant(9, [{ name: 'Edit', input: { file_path: '/p/a.ts' } }]),
      assistant(12, [{ name: 'Write', input: { file_path: '/p/a.ts' } }]),
      JSON.stringify({ type: 'ai-title', aiTitle: 'Zeiten' }),
    ])
    expect(a.title).toBe('Zeiten')
    expect(a.turns).toHaveLength(2)
    expect(a.turns[0]).toMatchObject({ plan: true, planTitle: 'Zeiterfassung bauen', start: T0 })
    expect(a.turns[0].end).toBe(T0 + 4 * 60_000)
    expect(a.turns[1]).toMatchObject({ plan: false, prompt: 'Los geht’s', files: ['/p/a.ts'] })
    expect(a.turns[1].end).toBe(T0 + 12 * 60_000)
  })

  it('nach freigegebenem Plan beginnt die Umsetzung als eigener Turn', () => {
    const exit = (min: number, id: string): string =>
      JSON.stringify({
        type: 'assistant',
        timestamp: at(min),
        message: { content: [{ type: 'tool_use', id, name: 'ExitPlanMode', input: { plan: '# P' } }] },
      })
    const result = (min: number, id: string, err?: boolean): string =>
      user(min, [{ type: 'tool_result', tool_use_id: id, is_error: err, content: 'x' }])
    const a = parse([
      user(0, 'plane', { permissionMode: 'plan' }),
      exit(5, 'a'),
      result(6, 'a', true),
      exit(8, 'b'),
      result(10, 'b'),
      assistant(30, [{ name: 'Edit', input: { file_path: '/p/x.ts' } }]),
    ])
    expect(a.turns.map((t) => [t.plan, t.start, t.end])).toEqual([
      [true, T0, T0 + 10 * 60_000],
      [false, T0 + 10 * 60_000, T0 + 30 * 60_000],
    ])
    expect(a.turns[1]).toMatchObject({ planTitle: 'P', files: ['/p/x.ts'] })
  })

  it('Sidechain und Meta-Nachrichten', () => {
    const a = parse([
      user(0, 'Hallo'),
      user(1, 'subagent prompt', { isSidechain: true }),
      user(2, 'Nachricht einer anderen Session', { isMeta: true }),
      user(3, 'This session is being continued …', { isCompactSummary: true }),
    ])
    expect(a.turns).toHaveLength(2)
    expect(a.turns[0].end).toBe(T0 + 60_000)
    expect(a.turns[1].prompt).toBeNull()
    expect(a.turns[1].end).toBe(T0 + 3 * 60_000)
  })

  it('Claudes Ergebnis, nachgeschobene Prompts und Rückblicke', () => {
    const queued = (min: number, prompt: string, kind = 'human'): string =>
      JSON.stringify({
        type: 'attachment',
        timestamp: at(min),
        attachment: { type: 'queued_command', commandMode: 'prompt', prompt, origin: { kind } },
      })
    const a = parse([
      user(0, 'bau die Kopfzeile um'),
      assistant(1),
      queued(2, 'und teste es'),
      queued(2, '<task-notification>fertig</task-notification>', 'task-notification'),
      JSON.stringify({
        type: 'assistant',
        timestamp: at(3),
        message: {
          role: 'assistant',
          content: [{ type: 'text', text: 'Kopfzeile  umgebaut,\nTests grün.' }],
        },
      }),
      JSON.stringify({ type: 'system', subtype: 'away_summary', content: 'Ziel: schlanke Kopfzeile.' }),
      queued(4, 'ist alles committed?'),
      user(5, 'ist alles committed?'),
    ])
    expect(a.turns).toHaveLength(2)
    expect(a.turns[0]).toMatchObject({
      reply: 'Kopfzeile umgebaut, Tests grün.',
      asides: ['und teste es'],
      recaps: ['Ziel: schlanke Kopfzeile.'],
    })
    expect(turnPrompts(a.turns[0])).toEqual(['bau die Kopfzeile um', 'und teste es'])
    expect(cleanPrompt('/compact')).toBe('')
  })

  it('Tickets', () => {
    expect(findTickets('CODE-15.3 und UTF-8, SHA-256, AB-12')).toEqual(['CODE-15.3', 'AB-12'])
  })
})

const turn = (start: number, end: number, extra: Partial<Turn> = {}): Turn => ({
  uuid: `t${start}`,
  start: T0 + start * 60_000,
  end: T0 + end * 60_000,
  plan: false,
  prompt: `p${start}`,
  planTitle: null,
  files: [],
  branch: null,
  tickets: [],
  ...extra,
})
const span = (from: number, to: number, groupId = 'g', sessionId = 's1') => ({
  sessionId,
  groupId,
  from: T0 + from * 60_000,
  to: T0 + to * 60_000,
})
const session = (turns: Turn[], sessionId = 's1'): SessionActivity => ({
  sessionId,
  title: null,
  name: null,
  turns,
})

describe('buildBlocks', () => {
  it('fasst Turns mit Pausen < 15 Min. zusammen und trennt bei längerer Pause', () => {
    const b = buildBlocks([session([turn(0, 5), turn(15, 20), turn(50, 55)])], [span(0, 60)])
    expect(b).toHaveLength(2)
    expect(b[0]).toMatchObject({ start: T0, end: T0 + 20 * 60_000, agentMs: 10 * 60_000, kind: 'build' })
    expect(b[1].id).toBe('s1:t50')
  })

  it('zählt nur Turns innerhalb der stellwerk-Spans, Gruppe kommt aus dem Span', () => {
    const b = buildBlocks([session([turn(0, 5), turn(100, 110)])], [span(90, 120, 'g2')])
    expect(b).toHaveLength(1)
    expect(b[0].groupId).toBe('g2')
  })

  it('Planung vor Umsetzung = zwei Blöcke ohne Lücke, Mini-Planung wird geschluckt', () => {
    const b = buildBlocks(
      [session([turn(0, 10, { plan: true }), turn(14, 30), turn(31, 32, { plan: true }), turn(33, 40)])],
      [span(0, 60)],
    )
    expect(b.map((x) => x.kind)).toEqual(['plan', 'build'])
    expect(b[0].end).toBe(b[1].start)
    expect(b[1].end).toBe(T0 + 40 * 60_000)
  })

  it('parallele Sessions ergeben eigene Blöcke', () => {
    const b = buildBlocks(
      [session([turn(0, 30)]), session([turn(10, 40, { uuid: 'x' })], 's2')],
      [span(0, 60), span(0, 60, 'g', 's2')],
    )
    expect(b).toHaveLength(2)
    expect(unionMs(b)).toBe(40 * 60_000)
  })
})

describe('Thema und Texte', () => {
  it('Ticket schlägt Branch, Unternummern zählen für das Ticket', () => {
    expect(pickTopic([turn(0, 1, { branch: 'feature/CODE-15-zeit', tickets: ['CODE-15.3'] })], [])).toBe(
      'CODE-15',
    )
    expect(pickTopic([turn(0, 1, { branch: 'feature/zeiten' })], [])).toBe('feature/zeiten')
    expect(pickTopic([turn(0, 1, { branch: 'develop' })], [])).toBeNull()
  })

  it('automatischer Text: Plan-Titel zuerst', () => {
    const [b] = buildBlocks(
      [session([turn(0, 5, { planTitle: 'Plan X', files: ['/p/a.ts'] })])],
      [span(0, 10)],
    )
    const t = autoText(b, { name: null, title: 'KI', turns: b.turns }, [
      { hash: 'h', subject: 'feat: x', at: 0 },
    ])
    expect(t.title).toBe('Plan X')
    expect(t.description).toContain('✓ feat: x')
    expect(t.description).toContain('1 file changed: a.ts')
  })

  it('automatischer Text: Session-Titel nur für den ersten Block, sonst eigener Prompt', () => {
    const s = {
      ...session([
        turn(0, 5, {
          prompt: '<pasted_content id="1">pnpm run dev\nError: ECONNREFUSED</pasted_content> warum?',
        }),
        turn(60, 65, { prompt: 'wie ist der Zugang, der angelegt wurde? Bitte prüfen.' }),
      ]),
      title: 'Backend startet nicht',
    }
    const [first, later] = buildBlocks([s], [span(0, 70)])
    expect(autoText(first, s, []).title).toBe('Backend startet nicht')
    expect(autoText(first, s, []).description).toContain('[pasted] warum?')
    expect(autoText(later, s, []).title).toBe('wie ist der Zugang, der angelegt wurde?')
    expect(cleanPrompt('<task-notification><task-id>x</task-id></task-notification>')).toBe('')
  })

  it('automatischer Text: Commit vor Floskel, kurze Rückfrage nie als Titel; leere Blöcke sind kein Eintrag', () => {
    const s = session([
      turn(0, 12, { prompt: 'sry. computer is in ruhezustand.' }),
      turn(60, 60.5, { prompt: 'ok ist alles committed?' }),
      turn(120, 120.5, { prompt: 'mach das', files: ['/p/a.ts'] }),
    ])
    const [first, question, edit] = buildBlocks([s], [span(0, 130)])
    const commit = { hash: 'h', subject: 'feat(editor): Phasen 0, 2 und 3', at: 0 }
    expect(autoText(first, s, [commit]).title).toBe('Phasen 0, 2 und 3')
    expect(autoText(question, { ...s, title: 'Editor als IDE' }, []).title).toBe('Editor als IDE')
    expect(isNoise(question, [])).toBe(true)
    expect(isNoise(question, [commit])).toBe(false)
    expect(isNoise(edit, [])).toBe(false)
    expect(isNoise(first, [])).toBe(false)
  })

  it('Aufteilung durch Claude: nur lange Blöcke, Abschnitte mindestens 20 Min., höchstens 4', () => {
    const min = (m: number): number => T0 + m * 60_000
    const input = {
      project: 'p',
      projectDescription: '',
      kind: 'build' as const,
      minutes: 120,
      topic: null,
      prompts: ['a', 'b', 'c', 'd'],
      planTitles: [],
      commits: [],
      files: [],
      turnIds: ['t1', 't2', 't3', 't4'],
      turnStarts: [min(0), min(10), min(40), min(110)],
      end: min(120),
    }
    expect(buildSummaryPrompt(input)).toContain('"segments"')
    expect(
      buildSummaryPrompt({ ...input, end: min(30), turnStarts: [min(0), min(5), min(10), min(20)] }),
    ).not.toContain('"segments"')
    const reply = JSON.stringify({
      result: JSON.stringify({
        segments: [
          { from: 1, title: 'A', description: 'a' },
          { from: 2, title: 'zu früh', description: '' },
          { from: 3, title: 'C', description: 'c' },
          { from: 4, title: 'zu kurz am Ende', description: '' },
        ],
      }),
    })
    const s = parseSummary(reply)!
    expect(s.title).toBe('A')
    expect(normalizeSegments(s, input)).toEqual([
      { turn: 't1', title: 'A', description: 'a' },
      { turn: 't3', title: 'C', description: 'c' },
    ])
    // Ein Abschnitt → keine Aufteilung
    expect(normalizeSegments(parseSummary('{"segments":[{"from":1,"title":"A"}]}')!, input)).toBeNull()
  })

  it('Zusammenfassung: Prompt und Antwort', () => {
    const prompt = buildSummaryPrompt({
      project: 'stellwerk',
      projectDescription: '',
      kind: 'build',
      minutes: 30,
      topic: null,
      prompts: ['mach'],
      planTitles: [],
      commits: [],
      files: [],
    })
    expect(prompt).toContain('Project: stellwerk')
    expect(prompt).toContain('title: in English')
    const rich = buildSummaryPrompt({
      project: 'stellwerk',
      projectDescription: '',
      kind: 'build',
      minutes: 30,
      topic: null,
      prompts: ['ok', 'mach'],
      results: [null, 'Kopfzeile umgebaut'],
      recaps: ['Ziel: schlanke Kopfzeile'],
      planTitles: [],
      commits: [],
      files: [],
    })
    expect(rich).toContain('- ok\n- mach\n   → Kopfzeile umgebaut')
    expect(rich).toContain('- Ziel: schlanke Kopfzeile')
    expect(parseSummary(JSON.stringify({ result: '```json\n{"title":"T","description":"D"}\n```' }))).toEqual(
      {
        title: 'T',
        description: 'D',
      },
    )
    expect(parseSummary('kaputt')).toBeNull()
  })
})

describe('Summarizer', () => {
  it('arbeitet nacheinander ab und pausiert nach drei Fehlschlägen', async () => {
    const input = {
      project: 'p',
      projectDescription: '',
      kind: 'build' as const,
      minutes: 1,
      topic: null,
      prompts: [],
      planTitles: [],
      commits: [],
      files: [],
    }
    let calls = 0
    const results: string[] = []
    const s = new Summarizer(
      async () => {
        calls++
        return calls === 1 ? '{"title":"T","description":"D"}' : null
      },
      (id) => results.push(id),
    )
    for (const id of ['a', 'b', 'c', 'd', 'e']) s.enqueue(id, input)
    await new Promise((r) => setTimeout(r, 20))
    expect(results).toEqual(['a'])
    expect(calls).toBe(4) // b, c, d schlagen fehl → Pause, e wartet
  })
})

describe('shared/time', () => {
  it('Vereinigung, Wochenanfang, KW', () => {
    expect(
      unionMs([
        { start: 0, end: 10 },
        { start: 5, end: 15 },
        { start: 20, end: 25 },
      ]),
    ).toBe(20)
    expect(unionMs([{ start: 0, end: 10 }], 5, 8)).toBe(3)
    expect(new Date(weekStart(Date.parse('2026-12-11T12:00:00'))).getDay()).toBe(1)
    expect(isoWeek(Date.parse('2026-12-11T12:00:00'))).toBe(50)
  })
})

describe('Zeiterfassung auf Deutsch', () => {
  it('Prompt für Claude und automatischer Text folgen der UI-Sprache', () => {
    setLanguage('de')
    try {
      const prompt = buildSummaryPrompt({
        project: 'stellwerk',
        projectDescription: '',
        kind: 'plan',
        minutes: 30,
        topic: null,
        prompts: ['mach'],
        planTitles: [],
        commits: [],
        files: [],
      })
      expect(prompt).toContain('Projekt: stellwerk')
      expect(prompt).toContain('- title: Deutsch, höchstens 60 Zeichen')
      expect(prompt).toContain('Art: Planung (Plan-Modus), Dauer 30 min')
      expect(cleanPrompt('<pasted_content>x</pasted_content> warum?')).toBe('[eingefügt] warum?')
    } finally {
      setLanguage('en')
    }
  })
})
