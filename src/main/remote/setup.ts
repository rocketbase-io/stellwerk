import { ipcMain, safeStorage } from 'electron'
import { keychainAvailable } from '../keychain'
import { hostname, networkInterfaces } from 'node:os'
import { folderName, tabName } from '@shared/names'
import {
  cleanSize,
  isLocalAddress,
  isRemoteId,
  isRemoteMode,
  repoKey,
  type RemoteSettings,
  type RemoteState,
  type TermSize,
  type WireTab,
} from '@shared/remote'
import { IPC, type AppState } from '@shared/types'
import { isBroadRoot } from '../files/guard'
import { readRemotes } from '../git/remotes'
import { createDiscovery } from './discovery'
import { createHandoff } from './handoff'
import { RemoteService } from './RemoteService'
import { createTransport } from './transport'

// Verbindet den Dienst mit stellwerk: Store, Tabs, Terminal-Wege und IPC. Alles, was der Dienst darf, steht hier.

export interface RemoteHost {
  settings(): RemoteSettings
  save(change: (s: RemoteSettings) => void): void
  state(): AppState
  home: string
  /** Dev-Instanz: bekommt einen eigenen Namen, damit zwei Instanzen auf einem Rechner unterscheidbar sind. */
  dev: boolean
  replay(id: string): string
  /** Ausgabe an das Terminal im Renderer (wie die eines eigenen Tabs). */
  output(id: string, data: string): void
  write(tabId: string, data: string): void
  resize(tabId: string, cols: number, rows: number): void
  /** Tab im Projekt, der die übernommene Session als eigene fortsetzt; liefert seine Kennung. */
  createTab(groupId: string, sessionId: string): string
  /** Gemerkte Ausgabe eines entfernten Terminals verwerfen. */
  forget(remoteId: string): void
  send(channel: string, ...args: unknown[]): void
}

export interface Remote {
  service: RemoteService
  /** Größe aus dem eigenen Fenster; gilt nicht, solange ein anderes Gerät steuert. */
  localResize(tabId: string, cols: number, rows: number): void
  /** Ausgabe eines eigenen Terminals. */
  output(tabId: string, data: string): void
  tabsChanged(state: AppState): void
  registerIpc(): void
}

const REPO_TTL_MS = 5 * 60_000

export function setupRemote(host: RemoteHost): Remote {
  /** Zuletzt gesetzte Größe je eigenem Tab. */
  const sizes = new Map<string, TermSize>()
  /** Tabs, deren Größe gerade ein anderes Gerät bestimmt. */
  const owned = new Set<string>()
  /** Projektordner → Schlüssel des Repos. */
  const repos = new Map<string, { key: string | null; at: number }>()
  let last: RemoteState | null = null

  const setSize = (tabId: string, size: TermSize): void => {
    sizes.set(tabId, size)
    host.resize(tabId, size.cols, size.rows)
    service.sizeChanged(tabId, size)
  }

  function wireTabs(): WireTab[] {
    const s = host.state()
    return s.tabs.map((x): WireTab => {
      const group = x.groupId ? s.groups.find((g) => g.id === x.groupId) : undefined
      return {
        id: x.id,
        name: tabName(x, host.home),
        project: group?.name ?? null,
        repo: group ? (repos.get(group.cwd)?.key ?? null) : null,
        folder: folderName(x.cwd, host.home),
        branch: x.git?.branch ?? null,
        tool: x.tool,
        claudeStatus: x.claude?.status ?? null,
        sessionId: x.claude?.sessionId ?? null,
      }
    })
  }

  const service: RemoteService = new RemoteService({
    settings: host.settings,
    save: host.save,
    // Immer die Async-Aufrufe: synchron stünde die App, solange macOS nach dem Schlüsselbund fragt.
    keychain: {
      available: keychainAvailable,
      encrypt: async (text) => (await safeStorage.encryptStringAsync(text)).toString('base64'),
      decrypt: async (data) => (await safeStorage.decryptStringAsync(Buffer.from(data, 'base64'))).result,
    },
    hostName: () =>
      `${hostname().replace(/\.(local|lan|localdomain|fritz\.box)$/i, '')}${host.dev ? ' (Dev)' : ''}`,
    addresses: () =>
      Object.values(networkInterfaces())
        .flatMap((list) => list ?? [])
        .filter((a) => a.family === 'IPv4' && !a.internal && isLocalAddress(a.address))
        .map((a) => a.address),
    transport: createTransport(),
    discovery: createDiscovery(),
    tabs: wireTabs,
    groups: () => host.state().groups.map((g) => ({ id: g.id, repo: repos.get(g.cwd)?.key ?? null })),
    replay: host.replay,
    size: (tabId) => sizes.get(tabId) ?? null,
    write: host.write,
    setOwner: (tabId, size) => {
      if (size) {
        owned.add(tabId)
        setSize(tabId, size)
      } else if (!owned.delete(tabId)) return
      // Das eigene Fenster zeigt das Terminal in der Größe des steuernden Geräts bzw. passt es wieder selbst ein.
      host.send(IPC.remoteSize, tabId, size)
    },
    output: host.output,
    onState: (s) => {
      last = s
      host.send(IPC.remoteChanged, s)
    },
    serve: (kind, body) => handoff.serve(kind, body),
    forget: host.forget,
  })

  const handoff = createHandoff({
    tab: (tabId) => {
      const x = host.state().tabs.find((y) => y.id === tabId)
      return x ? { cwd: x.cwd, sessionId: x.claude?.sessionId ?? null } : null
    },
    remoteTab: (id) => service.state().tabs.find((x) => x.remoteId === id) ?? null,
    group: (id) => host.state().groups.find((g) => g.id === id) ?? null,
    request: (deviceId, kind, body, timeoutMs, maxBytes) =>
      service.request(deviceId, kind, body, timeoutMs, maxBytes),
    createTab: host.createTab,
  })

  /** Repos der Projektordner nachlesen; danach sehen andere Geräte die Zuordnung. */
  async function refreshRepos(state: AppState): Promise<void> {
    const now = Date.now()
    const dirs = new Set(state.groups.map((g) => g.cwd))
    for (const dir of repos.keys()) if (!dirs.has(dir)) repos.delete(dir)
    let changed = false
    for (const dir of dirs) {
      const have = repos.get(dir)
      if (have && now - have.at < REPO_TTL_MS) continue
      repos.set(dir, { key: have?.key ?? null, at: now })
      // Im Home und darüber läuft kein git (macOS fragte sonst für jeden geschützten Ordner).
      if (isBroadRoot(dir)) continue
      const { remotes } = await readRemotes(dir).catch(() => ({ remotes: [] }))
      const origin = remotes.find((r) => r.name === 'origin') ?? remotes[0]
      const key = origin ? repoKey(origin.host, origin.path) : null
      if (key !== (have?.key ?? null)) changed = true
      repos.set(dir, { key, at: now })
    }
    if (changed) service.tabsChanged()
  }

  return {
    service,
    localResize(tabId, cols, rows) {
      const size = cleanSize(cols, rows)
      if (!size) return
      if (owned.has(tabId)) return
      setSize(tabId, size)
    },
    output: (tabId, data) => service.output(tabId, data),
    tabsChanged(state) {
      const ids = new Set(state.tabs.map((x) => x.id))
      for (const id of sizes.keys()) if (!ids.has(id)) sizes.delete(id)
      for (const id of owned) if (!ids.has(id)) owned.delete(id)
      if (!host.settings().enabled) return
      service.tabsChanged()
      void refreshRepos(state)
    },
    registerIpc() {
      ipcMain.handle(IPC.remoteState, () => last ?? service.state())
      ipcMain.on(IPC.remoteSet, (_e, change: unknown) => {
        const c = typeof change === 'object' && change !== null ? (change as Record<string, unknown>) : {}
        if (typeof c.name === 'string') service.setName(c.name)
        if (typeof c.enabled === 'boolean')
          void service.setEnabled(c.enabled).then(() => c.enabled && void refreshRepos(host.state()))
      })
      ipcMain.on(IPC.remotePair, (_e, id: unknown) => {
        if (typeof id === 'string') void service.pair(id)
      })
      ipcMain.on(IPC.remotePairAnswer, (_e, ok: unknown) => service.confirmPairing(ok === true))
      ipcMain.on(IPC.remoteConnect, (_e, address: unknown) => {
        if (typeof address === 'string') void service.connectAddress(address)
      })
      ipcMain.on(IPC.remoteUnpair, (_e, id: unknown) => {
        if (typeof id === 'string') service.unpair(id)
      })
      ipcMain.on(IPC.remoteOpen, (_e, id: unknown, mode: unknown, cols: unknown, rows: unknown) => {
        if (typeof id === 'string' && isRemoteId(id) && isRemoteMode(mode))
          service.open(id, mode, cleanSize(cols, rows))
      })
      ipcMain.on(IPC.remoteClose, (_e, id: unknown) => {
        if (typeof id === 'string') service.close(id)
      })
      ipcMain.on(IPC.remoteKick, (_e, tabId: unknown) => {
        if (typeof tabId === 'string') service.kick(tabId)
      })
      ipcMain.on(IPC.remoteClearError, () => service.clearError())
      ipcMain.on(IPC.remotePairable, (_e, on: unknown) => service.setPairable(on === true))
      ipcMain.handle(IPC.remoteTakeOverPlan, (_e, id: unknown) =>
        typeof id === 'string' ? handoff.plan(id) : { ok: false, error: '' },
      )
      ipcMain.handle(IPC.remoteTakeOver, (_e, id: unknown, withCode: unknown) =>
        typeof id === 'string' ? handoff.run(id, withCode === true) : { ok: false, error: '' },
      )
    },
  }
}
