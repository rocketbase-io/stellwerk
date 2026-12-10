import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { TranscriptState } from '../src/main/claude/transcript'
import { installStatusLine } from '../src/main/claude/statusline'
import { buildGroupContext, GroupContextWriter } from '../src/main/groupContext'
import {
  installGroupHook,
  uninstallGroupHook,
  HOOK_SCRIPT_NAME,
  CONTEXT_DIR_NAME,
} from '../src/main/claude/hooks'
import { groupMessages } from '../src/shared/peers'
import type { AppState, ClaudeInfo, PeerMessage, TabState } from '../src/shared/types'

const ts = '2026-12-10T22:22:41.229Z'
const incoming = (body: string): string =>
  `<cross-session-message from="uds:/tmp/x.sock" from-name="Gruppen" from-mode="prompting">\n${body}\n</cross-session-message>`

describe('TranscriptState: Nachrichten', () => {
  it('liest gesendete und empfangene Nachrichten, doppelte nur einmal', () => {
    const t = new TranscriptState()
    t.feedLine(
      JSON.stringify({
        type: 'assistant',
        timestamp: ts,
        message: {
          id: 'm1',
          content: [
            { type: 'tool_use', name: 'SendMessage', input: { to: 'Gruppen [43005a]', message: 'Hallo?' } },
          ],
        },
      }),
    )
    t.feedLine(
      JSON.stringify({
        type: 'queue-operation',
        timestamp: ts,
        content: incoming('Absprache: ich nehme TabManager'),
      }),
    )
    t.feedLine(
      JSON.stringify({
        type: 'user',
        timestamp: ts,
        message: {
          role: 'user',
          content: `Another Claude session sent a message:\n${incoming('Absprache: ich nehme TabManager')}`,
        },
      }),
    )
    // Nachricht an einen eigenen Subagent zählt nicht
    t.feedLine(
      JSON.stringify({
        type: 'assistant',
        message: {
          content: [
            { type: 'tool_use', name: 'SendMessage', input: { to: 'ac2a62908bf897a9d', message: 'x' } },
          ],
        },
      }),
    )
    expect(t.messages).toEqual([
      { at: Date.parse(ts), direction: 'out', peer: 'Gruppen', text: 'Hallo?', agreement: false },
      {
        at: Date.parse(ts),
        direction: 'in',
        peer: 'Gruppen',
        text: 'Absprache: ich nehme TabManager',
        agreement: true,
      },
    ])
  })
})

const claude = (name: string, messages: PeerMessage[] = [], title = 'Thema'): ClaudeInfo => ({
  sessionId: name,
  name,
  nameIsAuto: true,
  title,
  status: 'busy',
  waitingFor: null,
  tokens: null,
  messages,
})
const tab = (id: string, over: Partial<TabState>): TabState => ({
  id,
  groupId: 'g',
  customName: null,
  cwd: '/p',
  process: 'zsh',
  tool: 'claude',
  git: { branch: 'develop', worktree: null },
  claude: null,
  pendingResume: null,
  unseen: null,
  ...over,
})

const agreement: PeerMessage = {
  at: 1,
  direction: 'out',
  peer: 'B',
  text: 'Absprache: A macht X',
  agreement: true,
}
const state = (): AppState => ({
  activeTabId: 'a',
  groups: [{ id: 'g', name: 'pitstop', cwd: '/p', collapsed: false }],
  tabs: [
    tab('a', { claude: claude('A', [agreement]) }),
    tab('b', {
      claude: claude('B', [{ ...agreement, direction: 'in', peer: 'A' }], 'Tab-Gruppen'),
      git: { branch: 'feature', worktree: 'wt' },
      cwd: '/p/wt',
    }),
    tab('c', { groupId: null, claude: claude('C') }),
    tab('d', { tool: 'none', claude: null }),
  ],
})

describe('groupMessages', () => {
  it('fasst Senden und Empfangen derselben Nachricht zusammen', () => {
    const msgs = groupMessages(state().tabs.slice(0, 2))
    expect(msgs).toHaveLength(1)
    expect(msgs[0]).toMatchObject({ from: 'A', to: 'B', agreement: true })
  })
})

describe('buildGroupContext', () => {
  it('nennt die anderen Sessions der Gruppe und die Absprachen', () => {
    const ctx = buildGroupContext(state(), 'a')!
    expect(ctx).toContain('„pitstop“')
    expect(ctx).toContain('„B“: Thema: Tab-Gruppen · Ordner: /p/wt · Branch: feature · Worktree: wt')
    expect(ctx).toContain('A → B: Absprache: A macht X')
    expect(ctx).not.toContain('„C“')
    expect(ctx).not.toContain('selben Ordner')
  })
  it('lässt ein Thema weg, das nur den Namen wiederholt, und kürzt lange Absprachen', () => {
    const s = state()
    s.tabs[1].claude!.title = 'B'
    s.tabs[0].claude!.messages = [{ ...agreement, text: `Absprache: ${'x'.repeat(400)}` }]
    const ctx = buildGroupContext(s, 'a')!
    expect(ctx).toContain('„B“: Ordner: /p/wt')
    expect(ctx).toMatch(/x…\n/)
    expect(ctx).not.toContain('x'.repeat(200))
  })
  it('warnt bei gleichem Ordner', () => {
    const s = state()
    s.tabs[1].cwd = '/p'
    expect(buildGroupContext(s, 'a')).toContain('selben Ordner')
  })
  it('null ohne Gruppe, ohne Claude oder ohne andere Sessions', () => {
    expect(buildGroupContext(state(), 'c')).toBeNull()
    expect(buildGroupContext(state(), 'd')).toBeNull()
    const s = state()
    s.tabs = s.tabs.filter((t) => t.id !== 'b')
    expect(buildGroupContext(s, 'a')).toBeNull()
  })
})

describe('Gruppen-Hook', () => {
  let root: string
  let dir: string
  let claudeDir: string
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- Testzugriff auf verschachteltes JSON
  const settings = (): Record<string, any> =>
    JSON.parse(readFileSync(join(claudeDir, 'settings.json'), 'utf8'))
  const runHook = (arg: string, tabId: string): string =>
    execFileSync('/bin/sh', [join(dir, HOOK_SCRIPT_NAME), arg], {
      input: '{}',
      env: { ...process.env, PITSTOP_TAB_ID: tabId },
    }).toString()

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'pitstop-hook-'))
    dir = join(root, 'pitstop data')
    claudeDir = join(root, 'claude')
    process.env.CLAUDE_CONFIG_DIR = claudeDir
  })
  afterEach(() => {
    delete process.env.CLAUDE_CONFIG_DIR
    rmSync(root, { recursive: true, force: true })
  })

  it('trägt sich neben fremden Hooks ein und wieder aus', async () => {
    mkdirSync(claudeDir, { recursive: true })
    const foreign = { matcher: 'Bash', hooks: [{ type: 'command', command: 'echo fremd' }] }
    writeFileSync(
      join(claudeDir, 'settings.json'),
      JSON.stringify({ hooks: { UserPromptSubmit: [foreign] } }),
    )
    await installGroupHook(dir)
    await installGroupHook(dir) // zweimal → kein doppelter Eintrag
    const h = settings().hooks
    expect(h.UserPromptSubmit).toHaveLength(2)
    expect(h.UserPromptSubmit[0]).toEqual(foreign)
    expect(h.SessionStart).toHaveLength(1)
    await uninstallGroupHook()
    expect(settings().hooks).toEqual({ UserPromptSubmit: [foreign] })
  })

  it('Statusline und Hook gleichzeitig einrichten: beide landen in settings.json', async () => {
    await Promise.all([installGroupHook(dir), installStatusLine(dir), installGroupHook(dir)])
    const s = settings()
    expect(s.statusLine.command).toContain('statusline.sh')
    expect(s.hooks.SessionStart).toHaveLength(1)
  })

  it('Skript: Start gibt immer aus, Prompt nur bei Änderung', async () => {
    await installGroupHook(dir)
    const writer = new GroupContextWriter(join(dir, CONTEXT_DIR_NAME))
    await writer.update(state())
    expect(runHook('start', 'a')).toContain('„B“')
    expect(runHook('prompt', 'a')).toBe('')
    expect(runHook('prompt', 'c')).toBe('')
    expect(runHook('prompt', 'unbekannt')).toBe('')

    const s = state()
    s.tabs[1].claude!.title = 'Neues Thema'
    await writer.update(s)
    expect(runHook('prompt', 'a')).toContain('Neues Thema')
    expect(runHook('start', 'a')).toContain('Neues Thema')

    await writer.update(null)
    expect(existsSync(join(dir, CONTEXT_DIR_NAME, 'a.txt'))).toBe(false)
    expect(runHook('start', 'a')).toBe('')
  })
})
