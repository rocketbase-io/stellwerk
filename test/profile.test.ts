import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { resolveProfile, syncProfile } from '../src/main/profile'
import { DEFAULT_STORE, normalizeStore } from '../src/main/store'

describe('resolveProfile', () => {
  it('installierte App: eigener Ordner, ändert Claudes Einstellungen, übernimmt nie', () => {
    expect(resolveProfile('/d', true, { PITSTOP_DEV_SYNC: '1' })).toEqual({
      userData: '/d/pitstop',
      claudeData: '/d/pitstop',
      ownsClaudeSettings: true,
      syncFrom: null,
    })
  })

  it('Dev: getrennte Daten, liest Limits der installierten App', () => {
    expect(resolveProfile('/d', false, {})).toEqual({
      userData: '/d/pitstop-dev',
      claudeData: '/d/pitstop',
      ownsClaudeSettings: false,
      syncFrom: null,
    })
    expect(resolveProfile('/d', false, { PITSTOP_DEV_SYNC: '1' }).syncFrom).toBe('/d/pitstop')
  })

  it('Testinstanz: Claudes Einstellungen nur mit eigenem Claude-Ordner', () => {
    const env = { PITSTOP_USER_DATA: '/t' }
    expect(resolveProfile('/d', false, env).ownsClaudeSettings).toBe(false)
    expect(resolveProfile('/d', false, { CLAUDE_CONFIG_DIR: '/c' }).ownsClaudeSettings).toBe(false)
    expect(resolveProfile('/d', false, { ...env, CLAUDE_CONFIG_DIR: '/c' })).toMatchObject({
      userData: '/t',
      claudeData: '/t',
      ownsClaudeSettings: true,
    })
  })

  it('übernimmt nie in den Ordner der installierten App', () => {
    const env = { PITSTOP_USER_DATA: '/d/pitstop/', PITSTOP_DEV_SYNC: '1' }
    expect(resolveProfile('/d', false, env).syncFrom).toBeNull()
  })
})

describe('syncProfile', () => {
  let root: string
  let from: string
  let to: string
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'pitstop-profile-'))
    from = join(root, 'pitstop')
    to = join(root, 'pitstop-dev')
  })
  afterEach(() => rmSync(root, { recursive: true, force: true }))

  it('übernimmt Gruppen, Tabs und Zeiten ohne offene Sessions', () => {
    const source = normalizeStore({
      ...DEFAULT_STORE,
      groups: [{ id: 'g', name: 'Projekt', cwd: '/p' }],
      tabs: [{ id: 't', cwd: '/p', groupId: 'g', sessionId: 's' }],
      sessionSpans: [{ sessionId: 's', groupId: 'g', from: 1, to: 2 }],
    })
    const before = JSON.stringify(source)
    mkdirSync(join(from, 'time'), { recursive: true })
    writeFileSync(join(from, 'state.json'), before)
    writeFileSync(join(from, 'time', 'time.json'), '{"manual":[]}')
    mkdirSync(join(to, 'time'), { recursive: true })
    writeFileSync(join(to, 'time', 'alt.json'), '{}')

    expect(syncProfile(from, to)).toBe(true)
    const dev = JSON.parse(readFileSync(join(to, 'state.json'), 'utf8'))
    expect(dev.groups).toEqual(source.groups)
    expect(dev.tabs).toEqual([{ ...source.tabs[0], sessionId: null }])
    expect(dev.sessionSpans).toEqual(source.sessionSpans)
    expect(dev.history).toEqual([])
    expect(dev.timeSummaries).toBe(false)
    expect(existsSync(join(to, 'time', 'time.json'))).toBe(true)
    expect(existsSync(join(to, 'time', 'alt.json'))).toBe(false)
    expect(readFileSync(join(from, 'state.json'), 'utf8')).toBe(before)
  })

  it('lässt den Dev-Stand stehen, wenn es nichts oder nur Kaputtes zu übernehmen gibt', () => {
    mkdirSync(to)
    writeFileSync(join(to, 'state.json'), 'dev')
    expect(syncProfile(from, to)).toBe(false)
    mkdirSync(from)
    writeFileSync(join(from, 'state.json'), '{kaputt')
    expect(syncProfile(from, to)).toBe(false)
    expect(readFileSync(join(to, 'state.json'), 'utf8')).toBe('dev')
  })
})
