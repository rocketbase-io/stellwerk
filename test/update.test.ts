import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { releaseVersion } from '../scripts/release-version.mjs'
import { missing, sign } from '../scripts/sign-windows.mjs'
import { UpdateService, type UpdateDriver } from '../src/main/update/UpdateService'
import { normalizeStore } from '../src/main/store'
import { releasePage, type UpdateChannel, type UpdateState } from '../src/shared/update'

describe('Versionsnummer', () => {
  const v = (o: Partial<Parameters<typeof releaseVersion>[0]>): string =>
    releaseVersion({ channel: 'release', base: '0.1.0', tags: [], run: '57', ...o })

  it('erstes Release nimmt package.json, danach zählt der Patch hoch', () => {
    expect(v({})).toBe('0.1.0')
    expect(v({ tags: ['v0.1.0', 'v0.1.9', 'v0.1.10'] })).toBe('0.1.11')
    expect(v({ tags: ['v0.1.0'], base: '0.2.0' })).toBe('0.2.0')
  })

  it('Vorabversionen liegen zwischen dem letzten und dem nächsten stabilen Release', () => {
    expect(v({ channel: 'develop' })).toBe('0.1.0-dev.57')
    expect(v({ channel: 'develop', tags: ['v0.1.0', 'develop-latest'] })).toBe('0.1.1-dev.57')
    expect(v({ channel: 'develop', tags: ['v0.1.0'], base: '0.2.0' })).toBe('0.2.0-dev.57')
  })

  it('eingegebene Version: gültig, neu und nicht älter als die letzte', () => {
    const tags = ['v0.2.0']
    expect(v({ tags, input: 'v1.0.0' })).toBe('1.0.0')
    expect(() => v({ tags, input: '1.0' })).toThrow(/Ungültige/)
    expect(() => v({ tags, input: '0.2.0' })).toThrow(/gibt es schon/)
    expect(() => v({ tags, input: '0.1.5' })).toThrow(/älter/)
  })
})

describe('Updates', () => {
  let events: Parameters<UpdateDriver['on']>[0]
  let feeds: [string, boolean][]
  let found: string | null
  let fail: boolean
  let rejected: boolean
  let staged: string | null
  let installed: number
  let channel: UpdateChannel
  let automatic: boolean
  let last: UpdateState | null

  const driver: UpdateDriver = {
    setFeed: (url, pre) => feeds.push([url, pre]),
    check: async () => {
      if (fail) throw new Error('offline')
      if (!found) return false
      if (found === staged) return true
      events.available(found)
      events.progress(50.7)
      if (rejected) throw new Error('Code signature did not pass validation')
      staged = found
      events.downloaded(found)
      return true
    },
    install: () => installed++,
    on: (e) => (events = e),
  }
  const make = (d: UpdateDriver | null = driver): UpdateService =>
    new UpdateService({
      driver: d,
      current: '0.1.0',
      channel: () => channel,
      automatic: () => automatic,
      onState: (s) => (last = s),
    })

  beforeEach(() => {
    vi.useFakeTimers()
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    feeds = []
    found = null
    fail = false
    rejected = false
    staged = null
    installed = 0
    channel = 'stable'
    automatic = true
    last = null
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('sucht nach dem Start und alle vier Stunden, spielt aber nichts von selbst ein', async () => {
    found = '0.2.0'
    const u = make()
    u.start()
    expect(u.install()).toBe(false)
    await vi.advanceTimersByTimeAsync(20_000)
    expect(last).toMatchObject({ status: 'ready', version: '0.2.0' })
    await vi.advanceTimersByTimeAsync(4 * 60 * 60_000)
    expect(feeds).toHaveLength(2)
    expect(last).toMatchObject({ status: 'ready', version: '0.2.0' })
    expect(installed).toBe(0)
    expect(u.install()).toBe(true)
    expect(installed).toBe(1)
  })

  it('jeder Kanal hat seine Quelle; ein Wechsel sucht sofort', async () => {
    const u = make()
    await u.check()
    channel = 'preview'
    u.changed()
    await vi.advanceTimersByTimeAsync(0)
    expect(feeds).toEqual([
      ['https://github.com/rocketbase-io/stellwerk/releases/latest/download', false],
      ['https://github.com/rocketbase-io/stellwerk/releases/download/develop-latest', true],
    ])
    expect(last?.channel).toBe('preview')
  })

  it('ohne Automatik nur auf Wunsch', async () => {
    automatic = false
    const u = make()
    u.start()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(feeds).toEqual([])
    expect(await u.check()).toBe('none')
  })

  it('Fehler: zurück auf Anfang, ein geladenes Update bleibt bereit', async () => {
    const u = make()
    fail = true
    expect(await u.check()).toBe('failed')
    expect(u.get().status).toBe('idle')
    fail = false
    found = '0.2.0'
    expect(await u.check()).toBe('found')
    fail = true
    expect(await u.check()).toBe('failed')
    expect(u.get()).toMatchObject({ status: 'ready', version: '0.2.0' })
  })

  it('lehnt macOS die Signatur ab, ist nichts bereit und nichts einzuspielen', async () => {
    const u = make()
    found = '0.2.0'
    rejected = true
    expect(await u.check()).toBe('failed')
    expect(u.get()).toMatchObject({ status: 'idle', version: null })
    expect(u.install()).toBe(false)
    expect(installed).toBe(0)
  })

  it('selbst gebaute App: aus', async () => {
    const u = make(null)
    u.start()
    expect(u.get().status).toBe('off')
    expect(await u.check()).toBe('off')
  })

  it('Einstellungen: Standard nach der laufenden Version, Automatik an', () => {
    expect(normalizeStore({})).toMatchObject({ updateChannel: null, autoUpdate: true })
    expect(normalizeStore({ updateChannel: 'preview', autoUpdate: false })).toMatchObject({
      updateChannel: 'preview',
      autoUpdate: false,
    })
    expect(normalizeStore({ updateChannel: 'x' }).updateChannel).toBeNull()
  })

  it('Seite mit den Änderungen', () => {
    expect(releasePage('0.2.0')).toMatch(/tag\/v0\.2\.0$/)
    expect(releasePage('0.2.1-dev.5')).toMatch(/tag\/develop-latest$/)
  })
})

describe('Windows-Signatur', () => {
  const env = { WINDOWS_SIGN_ENDPOINT: 'https://x', WINDOWS_SIGN_ACCOUNT: 'a', WINDOWS_SIGN_PROFILE: 'p' }

  it('nennt fehlende Einstellungen und signiert dann nicht stillschweigend', async () => {
    expect(missing(env)).toBeNull()
    expect(missing({ ...env, WINDOWS_SIGN_PROFILE: '' })).toContain('WINDOWS_SIGN_PROFILE')
    vi.stubEnv('WINDOWS_SIGN_ACCOUNT', '')
    await expect(sign({ path: 'x.exe' })).rejects.toThrow('WINDOWS_SIGN_ACCOUNT')
    vi.unstubAllEnvs()
  })
})
