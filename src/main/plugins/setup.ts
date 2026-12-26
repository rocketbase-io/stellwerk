import { app, ipcMain, net, safeStorage, utilityProcess, type BrowserWindow } from 'electron'
import { keychainAvailable } from '../keychain'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { t } from '@shared/i18n'
import type { AskOptions } from '@shared/dialogs'
import type { ActionRequest, LoadRequest } from '@shared/plugin-api'
import { isPluginView, PLUGIN_SCHEME, type PluginViewKey, type ViewBounds } from '@shared/plugins'
import { IPC } from '@shared/types'
import type { Store } from '../store'
import { execCommand, type ApiDeps } from './api'
import { download, parseRepo, splitRepo, type FetchUrl } from './install'
import type { ParsedManifest } from './manifest'
import { builtFolder, PluginService } from './PluginService'
import type { ForkHost } from './PluginProcess'
import { errorMessage, type HostMessage } from './protocol'
import { UrlViews } from './urlViews'
import { handlePluginScheme } from './webview'

export interface PluginsDeps {
  store: Store
  userData: string
  lang(): string
  getWin(): BrowserWindow | null
  send(channel: string, ...args: unknown[]): void
  ask(o: AskOptions): Promise<string>
  pickFolder(title: string): Promise<string | null>
  api: Omit<ApiDeps, 'confirm'>
  /** Themes, Menü oder Ansichten haben sich geändert. */
  onChange(): void
}

export interface Plugins {
  service: PluginService
  urls: UrlViews
  addFolder(): Promise<void>
  runCommand(pluginId: string, id: string, groupId: string | null): Promise<void>
}

/** Prozess eines Plugins: Node ohne Fenster, Ausgabe landet im Protokoll. */
const fork =
  (id: string, dir: string): ForkHost =>
  (on) => {
    const env: NodeJS.ProcessEnv = { ...process.env }
    for (const k of Object.keys(env)) if (/^(ELECTRON_|VITE_|STELLWERK_|NODE_OPTIONS$)/.test(k)) delete env[k]
    const child = utilityProcess.fork(join(__dirname, 'pluginHost.js'), [], {
      serviceName: `stellwerk-plugin ${id}`,
      stdio: 'pipe',
      env,
      // Im asar gibt es keinen Arbeitsordner.
      ...(dir.includes('.asar') ? {} : { cwd: dir }),
    })
    child.stdout?.on('data', (d: Buffer) => on.output(d.toString('utf8')))
    child.stderr?.on('data', (d: Buffer) => on.output(d.toString('utf8')))
    child.on('message', (m: HostMessage) => on.message(m))
    child.on('exit', (code) => on.exit(code))
    return { post: (m) => child.postMessage(m), kill: () => void child.kill() }
  }

/**
 * Prozesse der Oberflächen eines Plugins beenden, wenn es angehalten wird. Chromium lässt den Prozess eines entfernten
 * iframes weiterlaufen, solange darin eine Endlosschleife steckt – und eine neu geladene Oberfläche käme hinein.
 */
function killFrames(getWin: () => BrowserWindow | null, id: string): void {
  const frames = getWin()?.webContents.mainFrame.framesInSubtree ?? []
  const own = (f: Electron.WebFrameMain): boolean => f.url.startsWith(`${PLUGIN_SCHEME}://${id}/`)
  const others = new Set(frames.filter((f) => !own(f)).map((f) => f.osProcessId))
  const alive = new Set(app.getAppMetrics().map((m) => m.pid))
  for (const pid of new Set(frames.filter(own).map((f) => f.osProcessId)))
    if (!others.has(pid) && alive.has(pid)) process.kill(pid, 'SIGKILL')
}

const permissionText = (p: string): string => {
  if (p === 'project:read') return t('plugins:permission.projectRead')
  if (p === 'tabs:read') return t('plugins:permission.tabsRead')
  if (p === 'terminal:create') return t('plugins:permission.terminalCreate')
  if (p === 'secrets') return t('plugins:permission.secrets')
  return t('plugins:permission.exec', { command: p.replace(/^exec:/, '') })
}

export function setupPlugins(deps: PluginsDeps): Plugins {
  const tell = async (kind: 'error' | 'info', message: string): Promise<void> => {
    await deps.ask({
      kind,
      message,
      buttons: [{ id: 'ok', label: t('app:dialog.ok'), role: 'primary' }],
      cancel: 'ok',
    })
  }
  const showError = (e: unknown): Promise<void> => tell('error', errorMessage(e))
  /** „Abbrechen“ und ein Knopf; `careful` = Fokus auf „Abbrechen“. */
  const confirm = async (
    kind: AskOptions['kind'],
    o: { message: string; detail?: string; ok: string; careful?: boolean; danger?: boolean },
  ): Promise<boolean> =>
    (await deps.ask({
      kind,
      message: o.message,
      detail: o.detail,
      buttons: [
        { id: 'cancel', label: t('plugins:dialog.cancel') },
        { id: 'ok', label: o.ok, role: o.danger ? 'danger' : 'primary' },
      ],
      cancel: 'cancel',
      focus: o.careful ? 'cancel' : 'ok',
    })) === 'ok'

  /** Änderungen bündeln: ein Statuswechsel zieht oft mehrere nach sich. */
  let timer: NodeJS.Timeout | null = null
  const changed = (): void => {
    timer ??= setTimeout(() => {
      timer = null
      const state = service.state()
      const views = new Map(state.views.map((v) => [v.key, v]))
      urls.prune((key, g) => {
        const v = views.get(key)
        return !!v && (g === null || !v.groups || v.groups.includes(g))
      })
      deps.send(IPC.pluginsChanged, state)
      deps.onChange()
    }, 50)
  }

  const service: PluginService = new PluginService({
    store: deps.store,
    builtinDir: join(__dirname, '../plugins'),
    userData: deps.userData,
    lang: deps.lang,
    api: {
      ...deps.api,
      confirm: (o) => confirm('question', o),
    },
    fork,
    crypto: {
      available: keychainAvailable,
      encrypt: async (text) => (await safeStorage.encryptStringAsync(text)).toString('base64'),
      decrypt: async (data) => (await safeStorage.decryptStringAsync(Buffer.from(data, 'base64'))).result,
    },
    onChange: changed,
    onHalt: (id) => killFrames(deps.getWin, id),
    onViewRefresh: (key) => deps.send(IPC.pluginViewRefresh, key),
    onWebviewMessage: (key, data, g) => deps.send(IPC.pluginWebviewMessage, key, data, g),
  })
  const urls = new UrlViews(
    deps.getWin,
    (key, g) => service.viewUrl(key, g),
    (s) => deps.send(IPC.pluginUrlState, s),
  )

  /** Rechte und Herkunft zeigen. true = einverstanden. */
  const consent = async (
    parsed: ParsedManifest,
    kind: 'enable' | 'install' | 'update',
    origin: string | null,
    permissions: string[],
  ): Promise<boolean> => {
    const m = parsed.manifest!
    const detail = [
      origin && t('plugins:dialog.from', { origin }),
      permissions.length &&
        [
          kind === 'update' ? t('plugins:dialog.wantsNew') : t('plugins:dialog.wants'),
          ...permissions.map((p) => `• ${permissionText(p)}`),
        ].join('\n'),
      m.main ? t('plugins:dialog.codeWarning') : t('plugins:dialog.noCode'),
    ]
      .filter(Boolean)
      .join('\n\n')
    const ok = { enable: 'ok', install: 'okInstall', update: 'okUpdate' } as const
    return confirm(m.main ? 'warning' : 'question', {
      message: t(`plugins:dialog.${kind}`, { name: m.name, version: m.version }),
      detail,
      ok: t(`plugins:dialog.${ok[kind]}`),
      careful: true,
    })
  }

  const addFolder = async (): Promise<void> => {
    const dir = await deps.pickFolder(t('plugins:dialog.chooseFolder'))
    if (dir) await linkFolder(dir)
  }
  const linkFolder = async (picked: string): Promise<void> => {
    const dir = builtFolder(picked)
    const parsed = service.manifestIn(dir)
    if (!parsed.manifest) {
      await showError(t('plugins:errors.invalidManifest', { error: parsed.error }))
      return
    }
    const { id, main, permissions } = parsed.manifest
    if (main && !existsSync(join(dir, main))) {
      await showError(t('plugins:errors.mainMissing', { main, dir }))
      return
    }
    if (!(await consent(parsed, 'enable', dir, permissions))) return
    try {
      service.add(id, dir, { source: 'folder', path: dir, repo: null })
    } catch (e) {
      await showError(e)
    }
  }

  // net.fetch bricht bei `redirect: 'manual'` ab; den Download privater Assets (Weiterleitung ohne Token) übernimmt
  // daher Nodes fetch, alles andere geht über Chromium (Proxy, Zertifikate des Systems).
  const fetchUrl: FetchUrl = (url, init) =>
    init?.redirect === 'manual' ? fetch(url, init) : net.fetch(url, init)
  /** Token der GitHub CLI für private Repos; null ohne `gh` oder Anmeldung. */
  const ghToken = async (): Promise<string | null> => {
    const r = await execCommand('gh', ['auth', 'token', '--hostname', 'github.com'], {
      cwd: homedir(),
      timeoutMs: 10_000,
      input: '',
    })
    const token = r.code === 0 ? r.stdout.trim() : ''
    return /^[\w-]+$/.test(token) ? token : null
  }

  /** Aus dem neuesten Release eines Repos installieren; `update` = ID des Plugins, das aktualisiert wird. */
  const installFrom = async (input: string, update: string | null): Promise<void> => {
    const repo = parseRepo(input)
    try {
      if (!repo) throw new Error(t('plugins:errors.invalidRepo'))
      const { dir, cleanup } = await download(repo, service.installDir, fetchUrl, ghToken)
      try {
        const parsed = service.manifestIn(dir)
        if (!parsed.manifest) throw new Error(t('plugins:errors.invalidManifest', { error: parsed.error }))
        const { id, name, version, permissions } = parsed.manifest
        if (update && id !== update) throw new Error(t('plugins:errors.otherId', { id }))
        const old = service.state().plugins.find((p) => p.id === id)
        if (old?.source === 'builtin') throw new Error(t('plugins:errors.builtinId', { id }))
        if (old?.source === 'github' && old.origin === repo && old.version === version) {
          await tell('info', t('plugins:dialog.upToDate', { name, version }))
          return
        }
        // Beim Aktualisieren aus derselben Quelle nur zeigen, was neu hinzukommt.
        const same = old?.source === 'github' && old.origin === repo && old.state !== 'consent'
        const asks = same ? permissions.filter((p) => !old.permissions.includes(p)) : permissions
        const { repo: path, name: sub } = splitRepo(repo)
        const where = `github.com/${path}${sub ? ` (${sub})` : ''}`
        if (!(await consent(parsed, same ? 'update' : 'install', where, asks))) return
        service.install(id, dir, repo)
        urls.reset(id)
      } finally {
        cleanup()
      }
    } catch (e) {
      await showError(e)
    }
  }

  const setEnabled = async (id: string, on: boolean): Promise<void> => {
    const info = service.state().plugins.find((p) => p.id === id)
    if (!info) return
    const fresh = service.newPermissions(id)
    if (on && info.source !== 'builtin' && fresh.length) {
      const parsed = service.manifestIn(service.dir(id)!)
      if (!parsed.manifest || !(await consent(parsed, 'enable', info.origin, fresh))) return
    }
    service.setEnabled(id, on)
  }

  const remove = async (id: string): Promise<void> => {
    const info = service.state().plugins.find((p) => p.id === id)
    if (!info || info.source === 'builtin') return
    const sure = await confirm('warning', {
      message: t('plugins:dialog.remove', { name: info.name }),
      detail: t(info.source === 'folder' ? 'plugins:dialog.removeFolder' : 'plugins:dialog.removeDetail'),
      ok: t('plugins:dialog.removeOk'),
      careful: true,
      danger: true,
    })
    if (sure) service.remove(id)
  }

  const runCommand = (pluginId: string, id: string, groupId: string | null): Promise<void> =>
    service.runCommand(pluginId, id, groupId).catch(async (e) => void (await showError(e)))

  handlePluginScheme((id, path) => service.file(id, path))

  const groupId = (v: unknown): string | null => (typeof v === 'string' ? v : null)
  const viewKey = (v: unknown): PluginViewKey => {
    if (!isPluginView(v)) throw new Error('invalid view')
    return v
  }
  const strings = (v: unknown): Record<string, string> =>
    Object.fromEntries(
      Object.entries((v ?? {}) as Record<string, unknown>).filter(
        (e): e is [string, string] => typeof e[1] === 'string',
      ),
    )
  ipcMain.handle(IPC.pluginsState, () => service.state())
  ipcMain.handle(IPC.pluginViewLoad, (_e, key: unknown, req: LoadRequest) =>
    service.loadView(viewKey(key), {
      groupId: groupId(req?.groupId),
      expanded: Array.isArray(req?.expanded) ? req.expanded.map(String).slice(0, 200) : [],
      filters: strings(req?.filters),
    }),
  )
  ipcMain.handle(IPC.pluginViewAction, (_e, key: unknown, req: ActionRequest) =>
    service.viewAction(viewKey(key), {
      groupId: groupId(req?.groupId),
      itemId: String(req?.itemId),
      actionId: String(req?.actionId),
    }),
  )
  ipcMain.handle(IPC.pluginCommand, (_e, id: string, cmd: string, g: unknown) =>
    runCommand(String(id), String(cmd), groupId(g)),
  )
  ipcMain.handle(IPC.pluginSetEnabled, (_e, id: string, on: boolean) => setEnabled(String(id), on === true))
  ipcMain.handle(IPC.pluginSetSetting, async (_e, id: string, key: string, value: unknown) => {
    try {
      await service.setSetting(String(id), String(key), value)
      urls.reset(String(id))
    } catch (e) {
      await showError(e)
    }
  })
  ipcMain.handle(IPC.pluginRemove, (_e, id: string) => remove(String(id)))
  ipcMain.handle(IPC.pluginReload, (_e, id: string) => {
    service.reload(String(id))
    urls.reset(String(id))
  })
  ipcMain.handle(IPC.pluginLog, (_e, id: string) => service.log(String(id)))
  ipcMain.handle(IPC.pluginInstall, (_e, repo: unknown) => installFrom(String(repo), null))
  ipcMain.handle(IPC.pluginUpdate, (_e, id: unknown) => {
    const info = service.state().plugins.find((p) => p.id === id)
    if (info?.source === 'github' && info.origin) return installFrom(info.origin, info.id)
    return undefined
  })
  ipcMain.handle(IPC.pluginAddFolder, () => addFolder())
  ipcMain.on(IPC.pluginWebviewPost, (_e, key: unknown, data: unknown, g: unknown) => {
    service
      .webviewMessage(viewKey(key), data, groupId(g))
      .catch((e) => console.error('[stellwerk] Plugin-Nachricht', errorMessage(e)))
  })
  ipcMain.handle(IPC.pluginUrlShow, (_e, key: unknown, g: unknown, b: ViewBounds | null) =>
    urls.show(
      viewKey(key),
      groupId(g),
      b && { x: Number(b.x), y: Number(b.y), width: Number(b.width), height: Number(b.height) },
    ),
  )
  ipcMain.on(IPC.pluginUrlNavigate, (_e, key: unknown, g: unknown, what: unknown) => {
    if (what === 'back' || what === 'reload' || what === 'home' || what === 'external')
      urls.navigate(viewKey(key), groupId(g), what)
  })

  return { service, urls, addFolder, runCommand }
}
