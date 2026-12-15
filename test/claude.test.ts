import { describe, expect, it } from 'vitest'
import { parseAccount } from '../src/main/claude/account'
import { parseSessionFile } from '../src/main/claude/sessions'
import { TranscriptState } from '../src/main/claude/transcript'

const assistant = (id: string, usage: object, extra: object = {}): string =>
  JSON.stringify({ type: 'assistant', message: { id, usage }, ...extra })

describe('TranscriptState', () => {
  it('summiert Tokens und zählt doppelte message.id nur einmal (letzter Stand)', () => {
    const t = new TranscriptState()
    t.feedLine(JSON.stringify({ type: 'user', cwd: '/p', gitBranch: 'main' }))
    t.feedLine(
      assistant('m1', {
        input_tokens: 10,
        cache_creation_input_tokens: 100,
        cache_read_input_tokens: 0,
        output_tokens: 5,
      }),
    )
    t.feedLine(
      assistant('m1', {
        input_tokens: 10,
        cache_creation_input_tokens: 100,
        cache_read_input_tokens: 0,
        output_tokens: 50,
      }),
    )
    t.feedLine(
      assistant('m2', {
        input_tokens: 2,
        cache_creation_input_tokens: 20,
        cache_read_input_tokens: 110,
        output_tokens: 8,
      }),
    )
    expect(t.tokens).toEqual({ total: 160 + 140, output: 58, context: 132 })
    expect(t.cwd).toBe('/p')
    expect(t.branch).toBe('main')
  })

  it('Nebenstränge zählen zur Summe, aber nicht zum Kontext', () => {
    const t = new TranscriptState()
    t.feedLine(assistant('a', { input_tokens: 1, cache_read_input_tokens: 999, output_tokens: 1 }))
    t.feedLine(assistant('b', { input_tokens: 5, output_tokens: 1 }, { isSidechain: true }))
    expect(t.tokens?.context).toBe(1000)
    expect(t.tokens?.total).toBe(1007)
  })

  it('Titel, kaputte Zeilen und fehlende Felder', () => {
    const t = new TranscriptState()
    expect(t.tokens).toBeNull()
    t.feedLine('{kaputt')
    t.feedLine('')
    t.feedLine(JSON.stringify({ type: 'ai-title', aiTitle: 'Erster' }))
    t.feedLine(JSON.stringify({ type: 'ai-title', aiTitle: 'Zweiter' }))
    t.feedLine(JSON.stringify({ type: 'custom-title', customTitle: 'Mein Name' }))
    t.feedLine(JSON.stringify({ type: 'assistant', message: { id: 'x' } }))
    t.feedLine(assistant('y', {}))
    expect(t.title).toBe('Zweiter')
    expect(t.customTitle).toBe('Mein Name')
    expect(t.tokens).toEqual({ total: 0, output: 0, context: 0 })
  })
})

describe('parseAccount', () => {
  const full = {
    oauthAccount: {
      accountUuid: 'acc-1',
      emailAddress: 'a@b.c',
      displayName: 'Ada',
      organizationName: 'Org',
      organizationType: 'claude_max',
    },
    cachedUsageUtilization: {
      fetchedAtMs: 1000,
      accountUuid: 'acc-1',
      utilization: {
        five_hour: {
          utilization: 34,
          utilization_precise: 33.1,
          resets_at: '2026-12-04T23:40:00.704095+00:00',
        },
        seven_day: { utilization: 45, resets_at: null },
      },
    },
  }

  it('liest Konto und Limits', () => {
    expect(parseAccount(full)).toEqual({
      loggedIn: true,
      displayName: 'Ada',
      email: 'a@b.c',
      organizationName: 'Org',
      plan: 'claude_max',
      fiveHour: { utilization: 33.1, resetsAt: Date.parse('2026-12-04T23:40:00.704Z') },
      sevenDay: { utilization: 45, resetsAt: null },
      fetchedAt: 1000,
    })
  })

  it('verwirft Limits eines anderen Kontos', () => {
    const other = {
      ...full,
      cachedUsageUtilization: { ...full.cachedUsageUtilization, accountUuid: 'acc-2' },
    }
    const a = parseAccount(other)
    expect(a.fiveHour).toBeNull()
    expect(a.fetchedAt).toBeNull()
  })

  it('übersteht fehlende Felder', () => {
    expect(parseAccount(null).loggedIn).toBe(false)
    expect(parseAccount({}).loggedIn).toBe(false)
    const a = parseAccount({ oauthAccount: { emailAddress: 'x@y.z' }, cachedUsageUtilization: 'kaputt' })
    expect(a).toMatchObject({
      loggedIn: true,
      email: 'x@y.z',
      displayName: null,
      fiveHour: null,
      sevenDay: null,
    })
  })
})

describe('parseSessionFile', () => {
  it('liest Session-Datei', () => {
    expect(
      parseSessionFile(42, {
        sessionId: 's1',
        name: 'stellwerk-ab',
        nameSource: 'auto',
        status: 'waiting',
        waitingFor: 'permission prompt',
        cwd: '/p',
      }),
    ).toEqual({
      pid: 42,
      sessionId: 's1',
      name: 'stellwerk-ab',
      nameIsAuto: true,
      status: 'waiting',
      waitingFor: 'permission prompt',
      statusSince: null,
      cwd: '/p',
    })
  })
  it('ohne sessionId → null', () => {
    expect(parseSessionFile(1, { name: 'x' })).toBeNull()
    expect(parseSessionFile(1, [])).toBeNull()
  })
})
