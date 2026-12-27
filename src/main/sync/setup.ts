import { ipcMain, safeStorage } from 'electron'
import { keychainAvailable } from '../keychain'
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { readFile, stat } from 'node:fs/promises'
import { hostname } from 'node:os'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { t } from '@shared/i18n'
import { repoKey } from '@shared/remote'
import { cleanLocal, type SyncResult, type SyncState } from '@shared/sync'
import { IPC } from '@shared/types'
import { exportSession, importSession, sessionStamp } from '../claude/sessionFiles'
import { isBroadRoot, isProtectedDir } from '../files/guard'
import { run } from '../inspect/exec'
import { readRemotes } from '../git/remotes'
import { SyncService, type SyncDeps } from './SyncService'

// Verbindet den Sync mit stellwerk: Schlüsselbund, Dateien, git und IPC.

export type SyncHost = Pick<
  SyncDeps,
  | 'settings'
  | 'save'
  | 'data'
  | 'home'
  | 'applySettings'
  | 'syncGroup'
  | 'dissolveGroup'
  | 'orderGroups'
  | 'takeTabs'
  | 'idleTabs'
  | 'isBusy'
  | 'flushStore'
  | 'timeOut'
  | 'timeIn'
> & {
  /** App-Daten; dort liegt, was sich der Sync merkt. */
  dir: string
  dev: boolean
  pickFolder(title: string): Promise<string | null>
  send(channel: string, ...args: unknown[]): void
}

/** Kennung des Rechners: macOS aus ioreg, Linux aus `/etc/machine-id` (systemd, bei D-Bus als Ausweichdatei). */
async function machineId(): Promise<string | null> {
  if (process.platform === 'darwin') {
    const out = await run('/usr/sbin/ioreg', ['-rd1', '-c', 'IOPlatformExpertDevice'])
    return /"IOPlatformUUID" = "([^"]+)"/.exec(out ?? '')?.[1] ?? null
  }
  if (process.platform === 'linux')
    for (const file of ['/etc/machine-id', '/var/lib/dbus/machine-id']) {
      const id = (await readFile(file, 'utf8').catch(() => '')).trim()
      if (id) return id
    }
  return null
}

/** Kennzeichen dieses Rechners, nur als Prüfsumme gemerkt und nie übertragen. */
async function machine(): Promise<string | null> {
  const id = await machineId()
  return id ? createHash('sha256').update(id).digest('hex').slice(0, 16) : null
}

const REPO_TTL_MS = 5 * 60_000

export interface Sync {
  service: SyncService
  registerIpc(): void
}

export function setupSync(host: SyncHost): Sync {
  const file = join(host.dir, 'sync', 'memory.json')
  const repos = new Map<string, { at: number; key: Promise<string | null> }>()

  /** Liegt der Ordner in einem, für den macOS um Zugriff bittet? */
  const isProtected = (dir: string): boolean => {
    const first = relative(host.home, resolve(dir)).split(sep)[0]
    return !!first && first !== '..' && isProtectedDir(join(host.home, first), host.home)
  }

  const service: SyncService = new SyncService({
    ...host,
    // Immer die Async-Aufrufe: synchron stünde die App, solange macOS nach dem Schlüsselbund fragt.
    keychain: {
      available: keychainAvailable,
      encrypt: async (text) => (await safeStorage.encryptStringAsync(text)).toString('base64'),
      decrypt: async (data) => (await safeStorage.decryptStringAsync(Buffer.from(data, 'base64'))).result,
    },
    deviceName: () =>
      `${hostname().replace(/\.(local|lan|localdomain|fritz\.box)$/i, '')}${host.dev ? ' (Dev)' : ''}`.slice(
        0,
        60,
      ),
    isFolder: async (path) =>
      !isProtected(path) &&
      (await stat(path).then(
        (s) => s.isDirectory(),
        () => false,
      )),
    repoOf: (dir) => {
      const have = repos.get(dir)
      if (have && Date.now() - have.at < REPO_TTL_MS) return have.key
      const key = (async () => {
        // Im Home und darüber läuft kein git (macOS fragte sonst für jeden geschützten Ordner).
        if (isBroadRoot(dir)) return null
        const { remotes } = await readRemotes(dir).catch(() => ({ remotes: [] }))
        const origin = remotes.find((r) => r.name === 'origin') ?? remotes[0]
        return origin ? repoKey(origin.host, origin.path) : null
      })()
      repos.set(dir, { at: Date.now(), key })
      return key
    },
    machine,
    sessionStamp,
    exportSession,
    importSession: (id, cwd, files) => importSession(id, cwd, files, true),
    applyLocal: (values) => host.send(IPC.syncLocal, cleanLocal(values)),
    readMemory: () => {
      try {
        return JSON.parse(readFileSync(file, 'utf8')) as unknown
      } catch {
        return null
      }
    },
    writeMemory: (memory) => {
      if (!memory) return rmSync(dirname(file), { recursive: true, force: true })
      try {
        mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
        writeFileSync(`${file}.tmp`, JSON.stringify(memory), { mode: 0o600 })
        renameSync(`${file}.tmp`, file)
      } catch (e) {
        console.error('[stellwerk] Sync-Stand nicht gespeichert', e)
      }
    },
    onState: (s: SyncState) => host.send(IPC.syncChanged, s),
  })

  const text = (v: unknown): string => (typeof v === 'string' ? v.slice(0, 1000) : '')
  return {
    service,
    registerIpc() {
      ipcMain.handle(IPC.syncState, () => service.state())
      ipcMain.handle(IPC.syncCreate, (_e, server: unknown) => service.create(text(server)))
      ipcMain.handle(IPC.syncJoin, (_e, code: unknown) => service.join(text(code)))
      ipcMain.handle(IPC.syncCode, () => service.code())
      ipcMain.handle(IPC.syncLeave, (_e, erase: unknown) => service.leave(erase === true))
      ipcMain.handle(IPC.syncTake, () => service.take())
      ipcMain.on(IPC.syncNow, () => void service.run())
      ipcMain.handle(IPC.syncLocate, async (_e, id: unknown): Promise<SyncResult | null> => {
        const p = service.state().missing.find((x) => x.id === id)
        if (!p) return null
        const dir = await host.pickFolder(t('sync:missing.pick', { name: p.name }))
        return dir ? service.locate(p.id, dir) : null
      })
      ipcMain.on(IPC.syncLocal, (_e, values: unknown) => service.setLocal(cleanLocal(values)))
    },
  }
}
