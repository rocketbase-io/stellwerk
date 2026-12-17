import { describe, expect, it } from 'vitest'
import {
  blockBar,
  formatTokens,
  levelClass,
  relativeTime,
  resetLabel,
  resetShort,
  shortPath,
  tabName,
} from '../src/renderer/src/format'
import type { TabState } from '../src/shared/types'
import { setLanguage } from '../src/shared/i18n'

const tab = (over: Partial<TabState>): TabState => ({
  id: '1',
  groupId: null,
  sectionId: null,
  customName: null,
  cwd: '/Users/x/workspace/projekt',
  process: 'zsh',
  tool: 'none',
  git: null,
  claude: null,
  pendingResume: null,
  unseen: null,
  conflicts: [],
  edits: [],
  pins: [],
  ...over,
})

const claude = {
  sessionId: 's',
  name: 'auto-name',
  nameIsAuto: true,
  title: 'KI-Titel',
  status: 'idle',
  waitingFor: null,
  tokens: null,
  messages: [],
}

describe('format', () => {
  it('Tokens', () => {
    expect(formatTokens(950)).toBe('950')
    expect(formatTokens(9_340)).toBe('9.3k')
    expect(formatTokens(93_400)).toBe('93k')
    expect(formatTokens(1_234_000)).toBe('1.23M')
  })
  it('Balken und Stufen', () => {
    expect(blockBar(50, 10)).toBe('█████░░░░░')
    expect(blockBar(150, 4)).toBe('████')
    expect([levelClass(70), levelClass(71), levelClass(91)]).toEqual(['ok', 'warn', 'crit'])
  })
  it('Reset-Text', () => {
    const now = new Date(2026, 11, 4, 12, 0).getTime()
    expect(resetLabel(now + 5 * 60_000, now)).toBe('Reset in 5 min')
    expect(resetLabel(now + 134 * 60_000, now)).toBe('Reset in 2 h 14 min')
    expect(resetLabel(new Date(2026, 11, 8, 1, 0).getTime(), now)).toBe('Reset Tue 01:00')
    expect(resetShort(now + 5 * 60_000, now)).toBe('5 min')
    expect(resetShort(now + 125 * 60_000, now)).toBe('2 h 05')
    expect(resetShort(new Date(2026, 11, 8, 1, 0).getTime(), now)).toBe('Tue 01:00')
    expect(resetShort(now - 1, now)).toBe('now')
  })
  it('Reset-Text und relative Zeit auf Deutsch', () => {
    const now = new Date(2026, 11, 4, 12, 0).getTime()
    setLanguage('de')
    try {
      expect(resetLabel(new Date(2026, 11, 8, 1, 0).getTime(), now)).toBe('Reset Di 01:00')
      expect(resetShort(now - 1, now)).toBe('jetzt')
      expect(relativeTime(now - 5 * 60_000, now)).toBe('vor 5 min')
      expect(relativeTime(now - 3 * 86_400_000, now)).toBe('vor 3 Tagen')
    } finally {
      setLanguage('en')
    }
  })
  it('Relative Zeit', () => {
    const now = new Date(2026, 11, 4, 12, 0).getTime()
    expect(relativeTime(now - 10_000, now)).toBe('just now')
    expect(relativeTime(now - 5 * 60_000, now)).toBe('5 min ago')
    expect(relativeTime(now - 2 * 3_600_000, now)).toBe('2 h ago')
    expect(relativeTime(now - 86_400_000, now)).toBe('yesterday')
    expect(relativeTime(now - 3 * 86_400_000, now)).toBe('3 days ago')
  })
  it('Pfade', () => {
    expect(shortPath('/Users/x/workspace/rocketbase/rcktbs-content', '/Users/x')).toBe('~/w/r/rcktbs-content')
    expect(shortPath('/Users/x/code', '/Users/x')).toBe('~/code')
  })
  it('Tab-Name: eigener > Claude-Name (manuell) > KI-Titel > Ordner', () => {
    expect(tabName(tab({}), '/Users/x')).toBe('projekt')
    expect(tabName(tab({ claude }), '/Users/x')).toBe('KI-Titel')
    expect(tabName(tab({ claude: { ...claude, nameIsAuto: false } }), '/Users/x')).toBe('auto-name')
    expect(tabName(tab({ claude, customName: 'Meins' }), '/Users/x')).toBe('Meins')
  })
})
