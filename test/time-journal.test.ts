import { mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { normalizeStore } from '../src/main/store'
import type { Store } from '../src/main/store'
import {
  EDITS_PART,
  monthKey,
  monthRange,
  newestEdits,
  packBlocks,
  packEdits,
  parseBlocks,
  parseEdits,
  withEdit,
  type SharedBlock,
} from '../src/main/time/journal'
import { TimeTracker } from '../src/main/time/TimeTracker'
import { setLanguage } from '../src/shared/i18n'
import type { TabGroup, TimeBlock } from '../src/shared/types'

const shared = (patch: Partial<SharedBlock> = {}): SharedBlock => ({
  id: 'm:1',
  project: 'p1',
  session: null,
  kind: 'manual',
  topic: null,
  start: 1000,
  end: 2000,
  agentMs: 0,
  title: 'Termin',
  description: '',
  source: 'manual',
  commits: [],
  files: 0,
  prompts: 0,
  open: false,
  at: 5,
  ...patch,
})

describe('Zeiten im Sync: Format', () => {
  it('ordnet Monate in UTC', () => {
    expect(monthKey(Date.UTC(2026, 11, 31, 23, 59))).toBe('2026-12')
    expect(monthKey(Date.UTC(2027, 0, 1))).toBe('2027-01')
    expect(monthRange('2026-12')).toEqual({ from: Date.UTC(2026, 11, 1), to: Date.UTC(2027, 0, 1) })
  })

  it('nimmt nur brauchbare Blöcke und kürzt, was zu lang ist', () => {
    const data = Buffer.from(
      JSON.stringify({
        v: 1,
        blocks: [
          shared({ title: 'x'.repeat(1000) }),
          shared({ id: 'm:1' }),
          shared({ id: 'm:2', end: 10 }),
          shared({ id: '../x' }),
          shared({ id: 'm:3', project: 'a/b' }),
          { ...shared({ id: 'm:4' }), kind: 'pause' },
          { ...shared({ id: 'm:5' }), agentMs: 1e9, commits: [{ hash: 'zz', at: 1 }], source: 'x' },
        ],
      }),
    )
    const blocks = parseBlocks(data)
    expect(blocks.map((b) => b.id)).toEqual(['m:1', 'm:5'])
    expect(blocks[0].title).toHaveLength(300)
    expect(blocks[1]).toMatchObject({ agentMs: 1000, commits: [], source: 'auto' })
    expect(parseBlocks(Buffer.from('kein json'))).toEqual([])
    expect(parseBlocks(packBlocks([shared()]))).toEqual([shared()])
  })

  it('liest Änderungen und behält je Block die jüngste', () => {
    const edits = parseEdits(
      packEdits([
        { id: 'a', at: 5, title: 'neu', topic: null },
        { id: 'b', at: 7, start: 9, end: 3 },
        { id: 'c', at: 8, deleted: true },
      ]),
    )
    expect(edits).toEqual([
      { id: 'a', at: 5, title: 'neu', topic: null },
      { id: 'b', at: 7 },
      { id: 'c', at: 8, deleted: true },
    ])
    const newest = newestEdits([
      edits,
      [{ id: 'a', at: 9, title: 'jünger' }],
      [{ id: 'a', at: 2, title: 'alt' }],
    ])
    expect(newest.get('a')?.title).toBe('jünger')
  })

  it('legt nur jüngere Änderungen über einen Block', () => {
    const b: TimeBlock = {
      id: 's:1',
      groupId: 'g',
      sessionId: 's',
      kind: 'build',
      topic: 'A-1',
      start: 100,
      end: 200,
      agentMs: 50,
      title: 'Titel',
      description: 'Text',
      source: 'claude',
      commits: [],
      files: 0,
      prompts: 1,
      open: false,
      transcript: true,
    }
    expect(withEdit(b, 10, { id: b.id, at: 5, title: 'alt' })).toBe(b)
    expect(withEdit(b, 10, { id: b.id, at: 20, title: 'neu', topic: null })).toMatchObject({
      title: 'neu',
      description: 'Text',
      source: 'manual',
      topic: null,
    })
    // Zeiten und Löschen gelten nur für eigene Einträge.
    expect(withEdit(b, 0, { id: b.id, at: 1, start: 1, end: 2, deleted: true })).toMatchObject({ start: 100 })
    const manual: TimeBlock = { ...b, kind: 'manual' }
    expect(withEdit(manual, 0, { id: b.id, at: 1, start: 1, end: 2 })).toMatchObject({ start: 1, end: 2 })
    expect(withEdit(manual, 0, { id: b.id, at: 1, deleted: true })).toBeNull()
  })
})

describe('Zeiten im Sync: zwei Geräte', () => {
  const BOX = 'ab'.repeat(16)
  let root = ''
  const before = process.env.CLAUDE_CONFIG_DIR

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'stellwerk-time-'))
    process.env.CLAUDE_CONFIG_DIR = join(root, 'claude')
    setLanguage('de')
  })
  afterEach(() => {
    if (before === undefined) delete process.env.CLAUDE_CONFIG_DIR
    else process.env.CLAUDE_CONFIG_DIR = before
    rmSync(root, { recursive: true, force: true })
  })

  /** Gerät mit einem Projekt, das im Briefkasten `p1` heißt und hier `<name>-g`. */
  const device = (name: string): { tracker: TimeTracker; group: string; dir: string } => {
    const group = `${name}-g`
    const groups: TabGroup[] = normalizeStore({
      groups: [{ id: group, cwd: join(root, name), name: 'Projekt' }],
    }).groups
    const store = { data: normalizeStore(null), update: () => undefined } as unknown as Store
    const dir = join(root, name, 'time')
    const tracker = new TimeTracker(
      store,
      dir,
      () => groups,
      () => undefined,
    )
    tracker.setShared({
      project: (g) => (g === group ? 'p1' : null),
      group: (p) => (p === 'p1' ? group : null),
    })
    return { tracker, group, dir }
  }
  const day = Date.UTC(2026, 10, 10, 9)
  const all = { from: Date.UTC(2026, 0, 1), to: Date.UTC(2027, 11, 1) }

  it('eigene Einträge erscheinen auf dem anderen Gerät, Änderungen gehen zurück, die jüngste gewinnt', async () => {
    const a = device('a')
    const b = device('b')
    const id = await a.tracker.addManual({
      groupId: a.group,
      start: day,
      end: day + 3_600_000,
      title: 'Workshop',
      description: '',
      topic: null,
    })
    const out = await a.tracker.journal(BOX)
    expect(Object.keys(out)).toEqual(['2026-11'])
    expect(readdirSync(join(a.dir, 'journal', BOX))).toEqual(['2026-11.json'])

    await b.tracker.applyRemote(BOX, 'dev-a', 'Mac A', out)
    const [seen] = await b.tracker.blocks(all)
    expect(seen).toMatchObject({ id, groupId: b.group, title: 'Workshop', device: 'Mac A', kind: 'manual' })

    // B benennt um: die Änderung reist als eigener Teil, A zeigt und veröffentlicht sie.
    await b.tracker.edit(id, { title: 'Workshop mit Kunde', topic: 'CODE-7' })
    expect((await b.tracker.blocks(all))[0]).toMatchObject({ title: 'Workshop mit Kunde', topic: 'CODE-7' })
    const back = await b.tracker.journal(BOX)
    expect(Object.keys(back)).toEqual([EDITS_PART])
    await a.tracker.applyRemote(BOX, 'dev-b', 'Mac B', back)
    expect((await a.tracker.blocks(all))[0]).toMatchObject({ title: 'Workshop mit Kunde', topic: 'CODE-7' })
    expect((await a.tracker.blocks(all))[0].device).toBeUndefined()
    const again = await a.tracker.journal(BOX)
    expect(parseBlocks(again['2026-11'])[0]).toMatchObject({ title: 'Workshop mit Kunde', topic: 'CODE-7' })

    // A ändert danach selbst: das ist jünger und gilt, das Thema von B bleibt.
    await a.tracker.edit(id, { title: 'Workshop, Tag 1' })
    await b.tracker.applyRemote(BOX, 'dev-a', 'Mac A', await a.tracker.journal(BOX))
    expect((await b.tracker.blocks(all))[0]).toMatchObject({ title: 'Workshop, Tag 1', topic: 'CODE-7' })

    // B löscht: bei A verschwindet der Eintrag aus Anzeige und Veröffentlichtem.
    await b.tracker.removeManual(id)
    expect(await b.tracker.blocks(all)).toEqual([])
    await a.tracker.applyRemote(BOX, 'dev-b', 'Mac B', await b.tracker.journal(BOX))
    expect(await a.tracker.blocks(all)).toEqual([])
    expect(await a.tracker.journal(BOX)).toEqual({})
  })

  it('unveränderte Monate bleiben Byte für Byte gleich, ein Neustart rechnet nur den jüngsten Zeitraum neu', async () => {
    const a = device('a')
    const entry = { groupId: a.group, title: 'Alt', description: '', topic: null }
    await a.tracker.addManual({ ...entry, start: day, end: day + 60_000 })
    const first = await a.tracker.journal(BOX)
    await a.tracker.addManual({ ...entry, title: 'Neu', start: Date.now() - 120_000, end: Date.now() })
    const second = await a.tracker.journal(BOX)
    expect(second['2026-11'].equals(first['2026-11'])).toBe(true)
    expect(Object.keys(second).sort()).toEqual(['2026-11', monthKey(Date.now())].sort())

    const again = device('a')
    await again.tracker.start()
    again.tracker.stop()
    const third = await again.tracker.journal(BOX)
    expect(Object.keys(third).sort()).toEqual(Object.keys(second).sort())
    expect(third['2026-11'].equals(first['2026-11'])).toBe(true)
  })

  it('ein anderer Briefkasten verwirft, was zum alten gehörte, und Projekte ohne Zuordnung bleiben weg', async () => {
    const a = device('a')
    const b = device('b')
    await a.tracker.addManual({
      groupId: a.group,
      start: day,
      end: day + 60_000,
      title: 'Eintrag',
      description: '',
      topic: null,
    })
    const parts = await a.tracker.journal(BOX)
    const foreign = packBlocks(
      parseBlocks(parts['2026-11']).map((x) => ({ ...x, id: 'm:fremd', project: 'p9' })),
    )
    await b.tracker.applyRemote(BOX, 'dev-a', 'Mac A', { ...parts, '2026-10': foreign })
    expect((await b.tracker.blocks(all)).map((x) => x.title)).toEqual(['Eintrag'])
    await b.tracker.applyRemote('cd'.repeat(16), 'dev-c', 'Mac C', {})
    expect(await b.tracker.blocks(all)).toEqual([])
  })
})
