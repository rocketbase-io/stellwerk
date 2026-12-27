import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
  existsSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { setLanguage } from '../src/shared/i18n'
import { TranscriptState } from '../src/main/claude/transcript'
import { installStatusLine, SCRIPT_NAME, SCRIPT_NAME_PS } from '../src/main/claude/statusline'
import { buildGroupContext, GroupContextWriter } from '../src/main/groupContext'
import {
  installGroupHook,
  uninstallGroupHook,
  HOOK_SCRIPT_NAME,
  HOOK_SCRIPT_NAME_PS,
  CONTEXT_DIR_NAME,
} from '../src/main/claude/hooks'
import { samePath } from '../src/shared/paths'
import { groupMessages } from '../src/shared/peers'
import { findConflicts, type ConflictInput } from '../src/main/conflicts'
import { lastCommitAt, parsePorcelainZ, readDirty } from '../src/main/inspect/git'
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
  sectionId: null,
  customName: null,
  cwd: '/p',
  process: 'zsh',
  tool: 'claude',
  git: { branch: 'develop', worktree: null, ahead: 0, behind: 0 },
  claude: null,
  pendingResume: null,
  unseen: null,
  conflicts: [],
  edits: [],
  pins: [],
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
  groups: [
    {
      id: 'g',
      name: 'stellwerk',
      cwd: '/p',
      collapsed: false,
      description: '',
      sections: [],
      color: 'violet',
      mark: 'logo',
      emoji: '',
      initials: '',
      logo: '',
      watermark: false,
      runs: [],
    },
  ],
  tabs: [
    tab('a', { claude: claude('A', [agreement]) }),
    tab('b', {
      claude: claude('B', [{ ...agreement, direction: 'in', peer: 'A' }], 'Tab-Gruppen'),
      git: { branch: 'feature', worktree: 'wt', ahead: 0, behind: 0 },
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
  beforeAll(() => setLanguage('de'))
  afterAll(() => setLanguage('en'))
  it('ohne Konflikt: nur die anderen Sessions und die Commit-Regel, keine Absprachen', () => {
    const ctx = buildGroupContext(state(), 'a')!
    expect(ctx).toContain('„stellwerk“')
    expect(ctx).toContain('„B“: Thema: Tab-Gruppen · Ordner: /p/wt · Branch: feature · Worktree: wt')
    expect(ctx).toContain('kein `git add -A`')
    expect(ctx).toContain('keine Ankündigungen, Bestätigungen')
    expect(ctx).not.toContain('Konflikt –')
    expect(ctx).not.toContain('A macht X')
    expect(ctx).not.toContain('„C“')
  })
  it('gleicher Ordner allein ist kein Alarm mehr', () => {
    const s = state()
    s.tabs[1].cwd = '/p'
    const ctx = buildGroupContext(s, 'a')!
    expect(ctx).not.toContain('selben Ordner')
    expect(ctx).not.toContain('⚠')
  })
  it('mit Konflikt: konkrete Dateien, Namen und die letzten Absprachen', () => {
    const s = state()
    s.tabs[0].conflicts = [{ file: '/p/src/main/TabManager.ts', peerTabIds: ['b'], peers: ['B'] }]
    const ctx = buildGroupContext(s, 'a')!
    expect(ctx).toContain('- `src/main/TabManager.ts` – auch geändert von „B“')
    expect(ctx).toContain('per SendMessage abstimmen')
    expect(ctx).toContain('A → B: Absprache: A macht X')
  })
  it('lässt ein Thema weg, das nur den Namen wiederholt, und kürzt lange Absprachen', () => {
    const s = state()
    s.tabs[1].claude!.title = 'B'
    s.tabs[0].claude!.messages = [{ ...agreement, text: `Absprache: ${'x'.repeat(400)}` }]
    s.tabs[0].conflicts = [{ file: '/p/x.ts', peerTabIds: ['b'], peers: ['B'] }]
    const ctx = buildGroupContext(s, 'a')!
    expect(ctx).toContain('„B“: Ordner: /p/wt')
    expect(ctx).toMatch(/x…\n/)
    expect(ctx).not.toContain('x'.repeat(200))
  })
  it('englisch: dieselben Bausteine, Absprachen heißen „Agreement:“', () => {
    setLanguage('en')
    try {
      const s = state()
      s.tabs[0].conflicts = [{ file: '/p/src/main/TabManager.ts', peerTabIds: ['b'], peers: ['B'] }]
      const ctx = buildGroupContext(s, 'a')!
      expect(ctx).toContain('[stellwerk] Project “stellwerk”')
      expect(ctx).toContain('“B”: Topic: Tab-Gruppen · Folder: /p/wt · Branch: feature · Worktree: wt')
      expect(ctx).toContain('Start such decisions with “Agreement:”')
      expect(ctx).toContain('- `src/main/TabManager.ts` – also changed by “B”')
      expect(ctx).toContain('Recent agreements:')
    } finally {
      setLanguage('de')
    }
  })
  it('null ohne Gruppe, ohne Claude oder ohne andere Sessions', () => {
    expect(buildGroupContext(state(), 'c')).toBeNull()
    expect(buildGroupContext(state(), 'd')).toBeNull()
    const s = state()
    s.tabs = s.tabs.filter((t) => t.id !== 'b')
    expect(buildGroupContext(s, 'a')).toBeNull()
  })
})

describe('Konflikterkennung', () => {
  const session = (tabId: string, edited: Record<string, number>, groupId = 'g'): ConflictInput => ({
    tabId,
    groupId,
    name: tabId.toUpperCase(),
    edited: new Map(Object.entries(edited)),
  })

  it('Transcript sammelt geänderte Dateien (auch aus Subagents), mit letztem Zeitpunkt', () => {
    const t = new TranscriptState()
    const edit = (name: string, input: object, at: string, side = false): string =>
      JSON.stringify({
        type: 'assistant',
        timestamp: at,
        isSidechain: side,
        message: { id: `${name}${at}`, content: [{ type: 'tool_use', name, input }] },
      })
    t.feedLine(edit('Edit', { file_path: '/r/a.ts' }, '2026-12-10T10:00:00Z'))
    t.feedLine(edit('Write', { file_path: '/r/b.ts' }, '2026-12-10T10:01:00Z', true))
    t.feedLine(edit('NotebookEdit', { notebook_path: '/r/n.ipynb' }, '2026-12-10T10:02:00Z'))
    t.feedLine(edit('Edit', { file_path: '/r/a.ts' }, '2026-12-10T10:03:00Z'))
    t.feedLine(edit('Read', { file_path: '/r/c.ts' }, '2026-12-10T10:04:00Z'))
    t.feedLine(edit('Edit', { file_path: 'relativ.ts' }, '2026-12-10T10:05:00Z'))
    expect([...t.edited.keys()].sort()).toEqual(['/r/a.ts', '/r/b.ts', '/r/n.ipynb'])
    expect(t.edited.get('/r/a.ts')).toBe(Date.parse('2026-12-10T10:03:00Z'))
  })

  it('Konflikt nur bei offener Datei, die zwei Sessions derselben Gruppe nach dem letzten Commit geändert haben', async () => {
    const sessions = [
      session('a', { '/r/x.ts': 200, '/r/clean.ts': 200, '/r/old.ts': 50 }),
      session('b', { '/r/x.ts': 300, '/r/clean.ts': 300, '/r/old.ts': 400 }),
      session('c', { '/r/x.ts': 300 }, 'andere-gruppe'),
    ]
    const dirty = new Set(['/r/x.ts', '/r/old.ts'])
    const commits: Record<string, number> = { '/r/x.ts': 100, '/r/old.ts': 100 }
    const found = await findConflicts(
      sessions,
      (f) => dirty.has(f),
      async (f) => commits[f] ?? 0,
    )
    // x.ts: beide nach dem Commit → Konflikt. clean.ts: nicht offen. old.ts: A hat vor dem Commit geändert.
    expect(found.get('a')).toEqual([{ file: '/r/x.ts', peerTabIds: ['b'], peers: ['B'] }])
    expect(found.get('b')).toEqual([{ file: '/r/x.ts', peerTabIds: ['a'], peers: ['A'] }])
    expect(found.has('c')).toBe(false)
  })

  it('parsePorcelainZ: geänderte, neue und umbenannte Dateien', () => {
    const out = [' M src/a.ts', '?? neu.ts', 'R  neu-name.ts', 'alt-name.ts', 'D  weg.ts', ''].join('\0')
    expect([...parsePorcelainZ('/r', out, 'linux')].sort()).toEqual([
      '/r/alt-name.ts',
      '/r/neu-name.ts',
      '/r/neu.ts',
      '/r/src/a.ts',
      '/r/weg.ts',
    ])
    // Windows: git nennt die Wurzel mit `/`, die Pfade stehen danach so da wie in den Transcripts.
    expect([...parsePorcelainZ('c:/r', out, 'win32')].sort()).toEqual([
      'C:\\r\\alt-name.ts',
      'C:\\r\\neu-name.ts',
      'C:\\r\\neu.ts',
      'C:\\r\\src\\a.ts',
      'C:\\r\\weg.ts',
    ])
  })

  it('mit echtem git: offen nach Änderung, erledigt nach Commit', async () => {
    // Lange Namen wie in git und den Transcripts (der Temp-Ordner hat unter Windows oft Kurznamen).
    const repo = realpathSync.native(mkdtempSync(join(tmpdir(), 'stellwerk-git-')))
    const git = (...args: string[]): string =>
      execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args]).toString()
    try {
      git('init', '-q')
      writeFileSync(join(repo, 'a.ts'), '1')
      git('add', 'a.ts')
      git('commit', '-q', '-m', 'eins')
      const file = join(repo, 'a.ts')
      // Verglichen wird wie in TabManager über `pathKey`: unter Windows zählen Trenner und Großschreibung nicht.
      const open = async (): Promise<string[]> =>
        [...(await readDirty(repo))!.files].filter((f) => samePath(f, file))
      expect(await open()).toEqual([])
      writeFileSync(file, '2')
      const files = [...(await readDirty(repo))!.files]
      expect(await open(), `${file} nicht in ${JSON.stringify(files)}`).toHaveLength(1)
      expect(await lastCommitAt(repo, file)).toBeGreaterThan(0)
      git('commit', '-q', '-am', 'zwei')
      expect(await open()).toEqual([])
    } finally {
      rmSync(repo, { recursive: true, force: true })
    }
  })
})

describe('Gruppen-Hook', () => {
  let root: string
  let dir: string
  let claudeDir: string
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- Testzugriff auf verschachteltes JSON
  const settings = (): Record<string, any> =>
    JSON.parse(readFileSync(join(claudeDir, 'settings.json'), 'utf8'))
  // Wie Claude den Hook startet: unter Windows das PowerShell-Skript (`hookCommand`), sonst das für /bin/sh.
  const win = process.platform === 'win32'
  const runHook = (arg: string, tabId: string, dataDir?: string): string => {
    const ps = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File']
    const [cmd, args] = win
      ? ['powershell.exe', [...ps, join(dir, HOOK_SCRIPT_NAME_PS), arg]]
      : ['/bin/sh', [join(dir, HOOK_SCRIPT_NAME), arg]]
    return execFileSync(cmd, args, {
      input: '{}',
      env: { ...process.env, STELLWERK_TAB_ID: tabId, STELLWERK_DATA_DIR: dataDir },
    }).toString()
  }
  // Jeder Start von PowerShell kostet etwa eine Sekunde.
  const SCRIPT_TIMEOUT = 120_000

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'stellwerk-hook-'))
    dir = join(root, 'stellwerk data')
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
    expect(s.statusLine.command).toContain(win ? SCRIPT_NAME_PS : SCRIPT_NAME)
    expect(s.hooks.SessionStart).toHaveLength(1)
  })

  it(
    'Skript: Start gibt immer aus, Prompt nur bei Änderung',
    async () => {
      await installGroupHook(dir)
      const writer = new GroupContextWriter(join(dir, CONTEXT_DIR_NAME))
      await writer.update(state())
      expect(runHook('start', 'a')).toContain('“B”')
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
    },
    SCRIPT_TIMEOUT,
  )

  it(
    'Skript: STELLWERK_DATA_DIR schlägt den Ordner des Skripts (Dev-Modus neben der App)',
    async () => {
      await installGroupHook(dir)
      const dev = join(root, 'stellwerk dev')
      await new GroupContextWriter(join(dev, CONTEXT_DIR_NAME)).update(state())
      expect(runHook('start', 'a')).toBe('')
      expect(runHook('start', 'a', dev)).toContain('“B”')
      expect(runHook('prompt', 'a', dev)).toBe('')
    },
    SCRIPT_TIMEOUT,
  )
})
