import { describe, expect, it } from 'vitest'
import { CLAUDE_KEEP_DAYS, KEEP_CHOICES, keepDays, setKeepDays } from '../src/shared/retention'

describe('Aufbewahrung der Claude-Transcripts', () => {
  it('liest die Tage und fällt bei Unbrauchbarem auf Claudes Standard zurück', () => {
    expect(keepDays(null)).toBe(CLAUDE_KEEP_DAYS)
    expect(keepDays({})).toBe(CLAUDE_KEEP_DAYS)
    expect(keepDays({ cleanupPeriodDays: 365 })).toBe(365)
    for (const v of [0, -5, 1.5, '90', null, Number.NaN, 1e9])
      expect(keepDays({ cleanupPeriodDays: v })).toBe(CLAUDE_KEEP_DAYS)
  })

  it('trägt eine längere Frist ein und lässt alles andere stehen', () => {
    const data: Record<string, unknown> = { statusLine: { type: 'command' } }
    expect(setKeepDays(data, 365)).toBe(true)
    expect(data).toEqual({ statusLine: { type: 'command' }, cleanupPeriodDays: 365 })
    expect(setKeepDays(data, 365)).toBe(false)
  })

  it('entfernt den Eintrag beim Standard, statt ihn festzuschreiben', () => {
    const data: Record<string, unknown> = { cleanupPeriodDays: 90 }
    expect(setKeepDays(data, CLAUDE_KEEP_DAYS)).toBe(true)
    expect(data).toEqual({})
    expect(setKeepDays(data, CLAUDE_KEEP_DAYS)).toBe(false)
  })

  it('weist unbrauchbare Tage ab', () => {
    const data: Record<string, unknown> = { cleanupPeriodDays: 90 }
    for (const v of [0, -1, 2.5, Number.NaN, 1e9]) expect(setKeepDays(data, v)).toBe(false)
    expect(data.cleanupPeriodDays).toBe(90)
  })

  it('beginnt die Auswahl mit Claudes Standard und steigt an', () => {
    expect(KEEP_CHOICES[0]).toBe(CLAUDE_KEEP_DAYS)
    expect([...KEEP_CHOICES]).toEqual([...KEEP_CHOICES].sort((a, b) => a - b))
  })
})
