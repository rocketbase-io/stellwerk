import {
  availableLanguages,
  language,
  languageName,
  locale,
  resolveLang,
  setLanguage,
  t,
  type LanguageChoice,
} from '@shared/i18n'
import {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  ipcMain,
  Menu,
  nativeTheme,
  net,
  powerMonitor,
  systemPreferences,
  shell,
  screen,
  type MenuItemConstructorOptions,
} from 'electron'
import { PROJECT_BAR_LAYOUTS, normalizeProjectBar, type ProjectBarSettings } from '@shared/projectBar'
import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, relative } from 'node:path'
import { Dictation, helperPath } from './speech/dictation'
import { writeNew } from './plugins/saveFile'
import { migrateLegacyData, resolveProfile, STATE_NAME, syncProfile, TIME_DIR_NAME } from './profile'
import { normalizeStore, Store, type Appearance } from './store'
import { TabManager } from './TabManager'
import { BrowserViews, isWebUrl } from './browser/BrowserViews'
import { AccountWatcher } from './claude/account'
import { installStatusLine, liveLimitsFile, uninstallStatusLine } from './claude/statusline'
import { changeSettings, loadSettings } from './claude/settings'
import { exportName, exportRows, timeCsv, timeJson } from '../shared/timeExport'
import { CLAUDE_KEEP_DAYS, KEEP_CHOICES, keepDays, setKeepDays } from '../shared/retention'
import { CONTEXT_DIR_NAME, installGroupHook, uninstallGroupHook } from './claude/hooks'
import { buildGroupContext, GroupContextWriter } from './groupContext'
import { installDevHooks } from './devHooks'
import { Notifier, formatDuration } from './notify/Notifier'
import { IMAGE_MIME } from '@shared/images'
import { cleanLogoPath } from '@shared/project'
import { toPosix } from '@shared/paths'
import { isRunId, runId, type RunAction } from '@shared/run'
import type { ViewBounds } from '@shared/plugins'
import { folderName } from '@shared/names'
import {
  lookGround,
  IPC,
  type AppState,
  type CreateTabOptions,
  type GitAction,
  type GitDiffSpec,
  type GitLogOptions,
  type GroupPatch,
  type InitialState,
  isLoginPage,
  type LookSettings,
  LSP_SERVERS,
  type ManualEntryInput,
  type FileImportResult,
  type FileWriteOptions,
  type MenuCommand,
  type LspLang,
  type SearchOptions,
  type TimeBlockEdit,
  type TimeExportQuery,
  type TimeQuery,
  type TestRun,
} from '@shared/types'
import type { ProjectInfo, TabInfo } from '@shared/plugin-api'
import { isPluginLspKey, PLUGIN_SCHEME } from '@shared/plugins'
import { isBroadRoot, isInside, resolveInside } from './files/guard'
import { importEntries } from './files/import'
import { clipboardText, copiedFiles } from './files/copied'
import { handlePreviewScheme, PREVIEW_PRIVILEGES } from './files/preview'
import { Dialogs } from './dialogs'
import { tidyMenu, type MenuAction, type MenuItem } from '@shared/menu'
import { loginPath } from './git/run'
import { HostManager, NODE_VERSION, sshControlDir, type Forward } from './host/HostManager'
import { hostChoices, parseContainers } from './host/discover'
import { uploadEntries } from './host/upload'
import { dispatch, remoteProxy, type Remote } from './host/rpc'
import {
  createServices,
  type GitSnapshot,
  type GitViewArgs,
  type GitViewMethod,
  type HostApi,
  type HostEvent,
} from './host/services'
import {
  commandLine,
  hostCommand,
  hostKey,
  hostLabel,
  isSshTarget,
  normalizeHost,
  parseDevContainerUp,
  runScript,
  sameHost,
  terminalScript,
  type HostRef,
} from '@shared/host'
import { quote, shellLine, userShell } from './pty/env'
import { readFile, rm } from 'node:fs/promises'
import { readBuilders } from './files/builders'
import { readGit } from './inspect/git'
import { PtyManager, type PtyLaunch } from './pty/PtyManager'
import { readProcTable } from './inspect/ProcessTree'
import { findProgram, killTree, withPath } from './proc/program'
import { createDriver } from './update/driver'
import { UpdateService } from './update/UpdateService'
import type { UpdateChannel } from '@shared/update'
import { RunManager } from './run/RunManager'
import { Previews } from './run/Previews'
import { listeningPorts, probe } from './run/detect'
import { buildReport, tailOf } from './run/report'
import { suggestRuns } from './run/suggest'
import { DebugManager } from './debug/DebugManager'
import { AutoFetch } from './git/autofetch'
import { readRemotes } from './git/remotes'
import { setupPlugins, type Plugins } from './plugins/setup'
import { registerPluginScheme } from './plugins/webview'
import { TimeTracker } from './time/TimeTracker'
import { setupRemote } from './remote/setup'
import { setupSync } from './sync/setup'
import { statsReport, STATS_EVERY_MS, withoutSystem, type StatsReport } from '@shared/stats'
import { isWayland } from './notify/wayland'
import { DEFAULT_SYNC_SERVER } from '@shared/sync'
import type { SyncedSettings } from './sync/SyncService'
import { isRemoteId } from '@shared/remote'
import { appUserModelId, isBareAlt, OTHER_KEYS } from './desktop'

app.setName('stellwerk')
// Vor dem ersten Fenster: danach hat Windows es schon unter einer anderen Kennung in die Taskleiste gelegt.
if (process.platform === 'win32') app.setAppUserModelId(appUserModelId(app.isPackaged))
// macOS ergänzt im Menü „Darstellung“ sonst selbst einen zweiten Eintrag für Vollbild.
if (process.platform === 'darwin')
  systemPreferences.setUserDefault('NSFullScreenMenuItemEverywhere', 'boolean', false)
// Dev-Modus (und Tests per STELLWERK_USER_DATA) mit eigenen App-Daten, getrennt von der installierten App.
const profile = resolveProfile(app.getPath('appData'), app.isPackaged, process.env)
const migratedFrom = migrateLegacyData(app.getPath('appData'), profile.userData)
if (migratedFrom) console.log('[stellwerk] App-Daten übernommen aus', migratedFrom)
app.setPath('userData', profile.userData)
// Höchstens eine Instanz je App-Daten, sonst überschreiben sich zwei gegenseitig den Stand.
if (!app.requestSingleInstanceLock()) {
  console.log('[stellwerk] läuft schon mit diesen App-Daten:', profile.userData)
  app.exit(0)
  process.exit(0) // app.exit() kehrt zurück – der Rest der Datei darf den Stand nicht mehr anfassen
}
registerPluginScheme([PREVIEW_PRIVILEGES])
if (profile.syncFrom) {
  const ok = syncProfile(profile.syncFrom, profile.userData)
  console.log(
    ok ? '[stellwerk] Stand übernommen aus' : '[stellwerk] kein Stand zum Übernehmen in',
    profile.syncFrom,
  )
}
// Nur für Tests: verdeckte Fenster weiter zeichnen, sonst liefern Screenshots der Dev-Hooks alte Bilder.
if (process.env.STELLWERK_DEV_DIR) {
  app.commandLine.appendSwitch('disable-backgrounding-occluded-windows')
  app.commandLine.appendSwitch('disable-renderer-backgrounding')
}

let win: BrowserWindow | null = null
const store = new Store(join(profile.userData, STATE_NAME))

const send = (channel: string, ...args: unknown[]): void => {
  if (win && !win.isDestroyed()) win.webContents.send(channel, ...args)
}

const dictation = new Dictation(helperPath(app.isPackaged, app.getAppPath(), process.resourcesPath), (e) =>
  send(IPC.dictation, e),
)

// Letzte Ausgabe je Tab, damit der Renderer nach (Neu-)Laden den Bildschirm wiederherstellen kann.
const REPLAY_MAX = 256 * 1024
const replay = new Map<string, string>()

const notifier = new Notifier(
  () => win,
  (tabId) => {
    tabs.setActive(tabId)
    send(IPC.menu, { type: 'show-terminal', id: tabId } satisfies MenuCommand)
  },
)

/** Eingebauter Browser je Tab (⌘-Klick auf Links, angeheftete Links). */
const browsers = new BrowserViews(
  () => win,
  (s) => {
    send(IPC.browserState, s)
    // Angehefteter Link mit echtem Titel geladen → Titel am Tab nachziehen (vorher evtl. Anmeldeseite).
    const title = s.title.trim()
    if (!s.loading && title && !isLoginPage(s.url, title)) tabs.retitlePin(s.tabId, s.url, title)
  },
)

// ---------- Projekte auf anderen Rechnern (SSH, Container, WSL) ----------

const controlDir = sshControlDir()
const hosts = new HostManager({
  agentFile: join(__dirname, '../agent/agent.cjs'),
  controlDir,
  lang: () => language(),
  env: async () => withPath(await loginPath()),
  confirm: (o) => confirm(o),
  offerNode: (host) =>
    confirm(
      {
        message: t('app:hosts.offerNode', { host: hostLabel(host) }),
        detail: t('app:hosts.offerNodeDetail', { version: NODE_VERSION }),
        ok: t('app:hosts.offerNodeOk'),
      },
      'question',
    ),
  onEvent: (_host, e) => hostEvent(e),
  onState: (states) => {
    tabs.refresh()
    // Je Verbindung einmal: die Zustände kommen bei jeder Änderung irgendeines Hosts.
    for (const s of states) {
      const api = s.status === 'ready' ? hosts.ready(s.host) : null
      if (!api) {
        if (readyHosts.delete(s.key)) tabs.hostChanged(s.host, false)
      } else if (!readyHosts.has(s.key)) {
        readyHosts.add(s.key)
        hostReady(s.host, api)
        tabs.hostChanged(s.host, true)
      }
    }
  },
})

/** Dienste für Projekte auf diesem Rechner: derselbe Code, den der Agent auf einem Host ausführt. */
const localServices = createServices({
  dataDir: profile.userData,
  trash: (abs) => shell.trashItem(abs),
  emit: (e) => hostEvent(e),
  confirm: (o) => confirm(o),
  pluginServer: (key) => plugins?.service.languageServer(key) ?? null,
})
const local: Remote<HostApi> = remoteProxy<HostApi>(async (method, args) =>
  dispatch(localServices, method, args),
)

function hostEvent(e: HostEvent): void {
  if (e.type === 'open-terminal') return void tabs.create({ groupId: e.groupId, cwd: e.cwd })
  if (e.type === 'pty-data') return tabs.hostPtyData(e.id, e.data)
  if (e.type === 'pty-exit') return tabs.hostPtyExit(e.id)
  if (e.type === 'lsp-message') return send(IPC.lspMessage, e.groupId, e.lang, e.msg)
  if (e.type === 'lsp-status') return send(IPC.lspStatus, e.status)
  if (e.type === 'files') send(IPC.filesChanged, e.change)
}

/** Gruppen, deren Ordner gerade beobachtet wird (nach einem Neuverbinden erneut anmelden). */
const watched = new Set<string>()
const readyHosts = new Set<string>()

/** Verbindung zu einem Host steht (wieder): Beobachter und Gruppen-Hook dort einrichten. */
function hostReady(host: HostRef, api: Remote<HostApi>): void {
  hostContexts.delete(hostKey(host))
  for (const g of tabs.groupList())
    if (watched.has(g.id) && sameHost(g.host, host)) void api.files.watch(g.id, g.cwd).catch(() => {})
  if (store.data.groupSync) void api.claude.installHook().catch(() => {})
  updateGroupContext(tabs.state())
}

/** Zustand ohne Projekte auf anderen Rechnern: für alles, was nur mit lokalen Ordnern umgehen kann. */
function localState(s: AppState): AppState {
  const remoteIds = new Set(s.groups.filter((g) => g.host).map((g) => g.id))
  if (!remoteIds.size) return s
  return {
    ...s,
    groups: s.groups.filter((g) => !g.host),
    tabs: s.tabs.filter((x) => !x.groupId || !remoteIds.has(x.groupId)),
  }
}

const tabs = new TabManager(
  store,
  profile.userData,
  {
    onState: (s) => {
      const ids = new Set(s.tabs.map((t) => t.id))
      browsers.retain(ids)
      for (const id of replay.keys()) if (!ids.has(id) && !isRunId(id) && !isRemoteId(id)) replay.delete(id)
      // Nachfrage erledigt → blauen Toast wegnehmen; Dock-Badge = wartende Sessions
      let waiting = 0
      for (const t of s.tabs) {
        const asks = t.claude?.status === 'waiting' || t.claude?.status === 'blocked'
        if (asks) waiting += 1
        else notifier.clearTab(t.id, 'question')
      }
      app.setBadgeCount(waiting)
      send(IPC.appState, s)
      updateGroupContext(s)
      timeTracker.observe(s)
      void plugins?.service.groupsChanged(localState(s).groups)
      syncRuns()
      remote.tabsChanged(localState(s))
      dropUnusedHosts(s)
      sync.service.changed()
      if (s.tabs.length > store.data.stats.peakTabs)
        store.update((d) => {
          d.stats.peakTabs = s.tabs.length
        })
    },
    onClaudeEvent: (e) => {
      if (win?.isFocused() && tabs.activeTabId === e.tabId) return true
      if (store.data.notifications) {
        const detail =
          e.kind === 'done'
            ? t('app:notify.doneAfter', { duration: formatDuration(e.busyMs) })
            : e.waitingFor === 'permission prompt'
              ? t('app:notify.needsApproval')
              : e.waitingFor
                ? t('app:notify.waitingFor', { what: e.waitingFor })
                : t('app:notify.waitingAnswer')
        const where = [folderName(e.cwd, homedir()), e.branch && `⎇ ${e.branch}`].filter(Boolean).join('  ')
        const gid = tabs.tabSection(e.tabId)?.groupId
        const color = (gid && tabs.groupInfo(gid)?.group.color) || null
        notifier.show(e.kind, e.tabId, e.name, detail, where, color)
      }
      return false
    },
    onHistory: (h) => send(IPC.history, h),
    onPtyData: ptyData,
  },
  {
    ready: (host) => hosts.ready(host),
    connect: (host) => void hosts.ensure(host).catch(() => {}),
    states: () => hosts.states(),
    terminal: (host, tabId, cwd) => hostLaunch(host, terminalScript(tabId, cwd)),
    openPty: async (host, id, cwd, cols, rows) => {
      const api = hosts.api(host)
      return (await api.pty.available()) ? api.pty.open(id, cwd, cols, rows) : null
    },
    // Eingaben nur über die stehende Leitung: so bleibt ihre Reihenfolge, und ohne Leitung gehen sie nirgends hin.
    writePty: (host, id, data) =>
      void hosts
        .ready(host)
        ?.pty.write(id, data)
        .catch(() => {}),
    resizePty: (host, id, cols, rows) =>
      void hosts
        .ready(host)
        ?.pty.resize(id, cols, rows)
        .catch(() => {}),
    killPty: (host, id) =>
      void hosts
        .api(host)
        .pty.kill(id)
        .catch(() => {}),
    login: (host) => void loginHost(host),
  },
)

/** Host des Projekts, zu dem ein Startprofil gehört (`run:<gruppe>:<profil>`). */
function runHost(id: string): HostRef | null {
  return tabs.groupInfo(id.split(':')[1] ?? '')?.group.host ?? null
}

/** Programm für ein pty, das `script` mit Terminal auf dem Host ausführt. */
function hostLaunch(host: HostRef, script: string): PtyLaunch {
  const c = hostCommand(host, script, { tty: true, controlDir })
  // Über die Login-Shell: aus dem Finder gestartet liegt `docker` sonst nicht im PATH.
  return process.platform === 'win32'
    ? { ...c, file: findProgram(c.file) ?? c.file }
    : { file: userShell(), args: ['-l', '-c', `exec ${commandLine(c)}`], env: c.env }
}

/** Verbindungen zu Hosts beenden, auf denen kein Projekt mehr liegt. */
function dropUnusedHosts(s: AppState): void {
  const used = new Set(s.groups.flatMap((g) => (g.host ? [hostKey(g.host)] : [])))
  for (const st of hosts.states())
    if (!used.has(st.key) && !pendingHosts.has(st.key)) {
      readyHosts.delete(st.key)
      hosts.drop(st.key)
    }
}
/** Hosts, für die gerade ein Projekt angelegt wird (noch ohne Gruppe). */
const pendingHosts = new Set<string>()

function ptyData(id: string, data: string): void {
  const next = (replay.get(id) ?? '') + data
  replay.set(id, next.length > REPLAY_MAX ? next.slice(next.length - REPLAY_MAX) : next)
  send(IPC.ptyData, id, data)
  // Gekoppelte Geräte, die auf diesen Tab schauen (nur Tabs, keine Läufe).
  if (!isRunId(id) && !isRemoteId(id)) remote.output(id, data)
}

// ---------- Geräte im lokalen Netz ----------

const remote = setupRemote({
  settings: () => store.data.remote,
  save: (change) => store.update((d) => change(d.remote)),
  state: () => localState(tabs.state()),
  home: homedir(),
  dev: !app.isPackaged,
  replay: (id) => replay.get(id) ?? '',
  output: (id, data) => {
    // Ein neuer Stand vom Ursprungsgerät ersetzt, was hier gemerkt war.
    if (data.startsWith('\x1bc')) replay.delete(id)
    ptyData(id, data)
  },
  write: (tabId, data) => tabs.write(tabId, data),
  resize: (tabId, cols, rows) => tabs.resize(tabId, cols, rows),
  forget: (id) => void replay.delete(id),
  createTab: (groupId, sessionId) => tabs.create({ groupId, resumeSessionId: sessionId, forkSession: true }),
  send,
})

// ---------- Sync über den Briefkasten ----------

const sync = setupSync({
  settings: () => store.data.sync,
  save: (change) => store.update((d) => change(d.sync)),
  // Projekte auf anderen Rechnern bleiben Sache dieses Geräts.
  data: () => {
    const d = store.data
    const remoteIds = new Set(d.groups.filter((g) => g.host).map((g) => g.id))
    if (!remoteIds.size) return d
    return {
      ...d,
      groups: d.groups.filter((g) => !g.host),
      tabs: d.tabs.filter((x) => !x.groupId || !remoteIds.has(x.groupId)),
    }
  },
  home: homedir(),
  dir: profile.userData,
  dev: !app.isPackaged,
  applySettings: applySyncedSettings,
  syncGroup: (id, cwd, p) => tabs.syncGroup(id, cwd, p),
  dissolveGroup: (id) => tabs.dissolveGroup(id),
  orderGroups: (ids) => tabs.orderGroups(ids),
  takeTabs: (next, closed, activeId, idle) => tabs.takeTabs(next, closed, activeId, idle),
  idleTabs: () => tabs.idleTabs(),
  isBusy: (groupId, keep) =>
    (keep === null && unsavedIn(groupId) > 0) ||
    runs
      .states()
      .some(
        (r) =>
          r.groupId === groupId &&
          (r.status === 'running' || r.status === 'stopping') &&
          !keep?.includes(r.profileId),
      ),
  flushStore: () => store.flush(),
  timeOut: (box) => timeTracker.journal(box),
  timeIn: (box, device, name, parts) => timeTracker.applyRemote(box, device, name, parts),
  pickFolder: (title) => dialogs.folder({ title, ok: t('app:dialog.choose'), start: null }),
  send,
})

/** Einstellungen eines anderen Geräts übernehmen: geprüft wie beim Laden von der Platte, mit allen Folgen. */
function applySyncedSettings(values: Partial<Record<keyof SyncedSettings, unknown>>): void {
  const next = normalizeStore({ ...store.data, ...values })
  const before = { ...store.data }
  store.update((d) => {
    for (const k of Object.keys(values) as (keyof SyncedSettings)[]) Object.assign(d, { [k]: next[k] })
  })
  if ('liveLimits' in values && next.liveLimits !== before.liveLimits) void applyLiveLimits(next.liveLimits)
  if ('groupSync' in values && next.groupSync !== before.groupSync) void applyGroupSync(next.groupSync)
  if ('timeSummaries' in values) timeTracker.setSummaries(next.timeSummaries)
  if ('appearance' in values) setAppearance(next.appearance)
  // Der Wechsel lädt das Fenster neu: mit ungespeicherten Dateien gilt die Sprache erst ab dem nächsten Start.
  if ('language' in values && next.language !== before.language && unsavedIn(null) === 0)
    setLanguageChoice(next.language)
  else {
    buildMenu()
    broadcastLook()
  }
}

// ---------- Anonyme Nutzungsdaten ----------

/** Im Entwicklungsmodus nur an eine ausdrücklich genannte Adresse. */
const statsServer = (): string | null =>
  process.env.STELLWERK_STATS_URL || (app.isPackaged ? DEFAULT_SYNC_SERVER : null)

/** `/etc/os-release` nennt unter Linux die Distribution; einmal gelesen. */
let osReleaseText: string | undefined
function osRelease(): string {
  if (osReleaseText === undefined) {
    osReleaseText = ''
    if (process.platform === 'linux')
      try {
        osReleaseText = readFileSync('/etc/os-release', 'utf8')
      } catch {
        // ohne die Datei heißt das System „other“
      }
  }
  return osReleaseText
}

function currentStats(): StatsReport {
  const d = store.data
  return statsReport({
    version: app.getVersion(),
    arch: process.arch,
    system: {
      platform: process.platform,
      systemVersion: process.getSystemVersion(),
      osRelease: osRelease(),
      wayland: isWayland(),
      appImage: !!process.env.APPIMAGE,
    },
    lang: language(),
    projects: d.groups.length,
    peakTabs: d.stats.peakTabs,
    plugins: (plugins?.service.state().plugins ?? [])
      .filter((p) => p.state !== 'off' && p.state !== 'invalid')
      .map((p) => ({ id: p.id, builtin: p.source === 'builtin' })),
    switches: {
      notifications: d.notifications,
      liveLimits: d.liveLimits,
      groupSync: d.groupSync,
      timeSummaries: d.timeSummaries,
      devices: d.remote.enabled,
      sync: d.sync.secret !== null,
      runs: d.groups.some((g) => g.runs.length > 0),
    },
    appearance: d.appearance,
  })
}

async function sendStats(): Promise<void> {
  const url = statsServer()
  const { enabled, sentAt } = store.data.stats
  if (!url || !enabled || Date.now() - sentAt < STATS_EVERY_MS) return
  const post = (report: StatsReport): Promise<Response | null> =>
    net
      .fetch(`${url}/v1/stats`, {
        method: 'POST',
        body: JSON.stringify(report),
        credentials: 'omit',
        signal: AbortSignal.timeout(15_000),
      })
      .catch(() => null)
  const report = currentStats()
  let res = await post(report)
  // Ein älterer Dienst kennt die Angaben zum System nicht und weist dann alles ab: ohne sie noch einmal.
  if (res?.status === 400) res = await post(withoutSystem(report))
  // Nicht erreichbar: morgen wieder, ohne Meldung.
  if (res?.status === 204)
    store.update((d) => {
      d.stats.sentAt = Date.now()
      d.stats.peakTabs = tabs.state().tabs.length
    })
}

/** Zeigt genau das, was gesendet würde, und fragt. */
async function askStats(): Promise<void> {
  const on = store.data.stats.enabled
  const r = await dialogs.ask({
    kind: 'question',
    message: t(on ? 'app:stats.on' : 'app:stats.ask'),
    detail: `${t('app:stats.detail')}\n\n${JSON.stringify(currentStats(), null, 2)}`,
    buttons: [
      { id: 'cancel', label: t('app:dialog.cancel') },
      on
        ? { id: 'off', label: t('app:stats.turnOff') }
        : { id: 'on', label: t('app:stats.turnOn'), role: 'primary' },
    ],
    cancel: 'cancel',
  })
  if (r === 'cancel') return
  store.update((d) => {
    d.stats.enabled = r === 'on'
  })
  await sendStats()
}

// ---------- Startprofile und Vorschau ----------

const runs = new RunManager({
  pty: (events) => {
    const pty = new PtyManager(events, profile.userData)
    return {
      spawn: (id, cwd, run) => {
        const host = runHost(id)
        if (!host) return pty.spawn(id, cwd, undefined, run)
        // Auf einem Host: das pty ist ssh/docker/wsl, der Befehl läuft drüben.
        pty.spawn(
          id,
          homedir(),
          undefined,
          undefined,
          hostLaunch(host, runScript(id, cwd, run.command, run.env)),
        )
      },
      write: (id, data) => pty.write(id, data),
      resize: (id, cols, rows) => pty.resize(id, cols, rows),
      pid: (id) => pty.pid(id),
      killAll: () => pty.killAll(),
    }
  },
  group: (id) => tabs.groupInfo(id)?.group ?? null,
  folder: (root, dir) => {
    const abs = resolveInside(root, dir || '.')
    if (!existsSync(abs)) throw new Error(t('shell:run.noFolder', { dir }))
    return abs
  },
  procs: readProcTable,
  ports: listeningPorts,
  probe,
  branch: async (cwd) => (await readGit(cwd))?.branch ?? null,
  // Windows: samt Kindern (`taskkill /T`) – ein Dev-Server unter PowerShell oder cmd hielte sonst den Port.
  kill: (pid, signal) => killTree(pid, signal),
  remote: (groupId) => {
    const host = tabs.groupInfo(groupId)?.group.host
    if (!host) return null
    const api = hosts.api(host)
    return {
      folder: (root, dir) => api.run.folder(root, dir),
      shell: (id) => api.run.shell(id),
      procs: () => api.run.procs(),
      ports: (pids) => api.run.ports(pids),
      probe: (url) => api.run.probe(url),
      branch: (cwd) => api.run.branch(cwd),
      kill: (pid, signal) => api.run.kill(pid, signal),
      forward: (port) => hosts.forward(host, port),
    }
  },
  onData: ptyData,
  onReset: (id) => {
    replay.delete(id)
    // Terminal samt Verlauf leeren: es zeigt immer nur den aktuellen Lauf.
    ptyData(id, '\x1bc')
  },
  onState: (all) => send(IPC.runsChanged, all),
})

const updates = new UpdateService({
  driver: createDriver(),
  current: app.getVersion(),
  channel: updateChannel,
  automatic: () => store.data.autoUpdate,
  onState: (u) => send(IPC.updateChanged, u),
})

const previews = new Previews(
  () => (win && !win.isDestroyed() ? win : null),
  join(profile.userData, 'preview'),
  (s) => send(IPC.previewState, s),
)

let lastRuns = ''
/** Profil gelöscht, Gruppe weg oder Ordner gewechselt: Lauf und Vorschau beenden. */
function syncRuns(): void {
  const sig = JSON.stringify(tabs.groupList().map((g) => [g.id, g.cwd, g.runs.map((r) => r.id)]))
  if (sig === lastRuns) return
  lastRuns = sig
  runs.sync()
  previews.prune((g, p) => !!tabs.groupInfo(g)?.group.runs.some((r) => r.id === p))
}

function registerRunIpc(): void {
  ipcMain.handle(IPC.updateState, () => updates.get())
  ipcMain.on(IPC.installUpdate, () => void installUpdate())
  ipcMain.handle(IPC.runs, () => runs.states())
  ipcMain.on(IPC.runAction, (_e, g: string, p: string | null, action: RunAction) => {
    if (action !== 'start' && action !== 'stop' && action !== 'restart') return
    void runs.action(String(g), p === null ? null : String(p), action)
  })
  ipcMain.handle(IPC.runSuggestions, (_e, g: string, have: unknown) => {
    if (!tabs.groupInfo(g)) return []
    const { api, root } = svc(g)
    return api.project.suggestRuns(root, have)
  })
  ipcMain.handle(IPC.runReport, (_e, g: string, p: string, what: { problems: boolean; output: boolean }) => {
    const found = what?.problems ? previews.problems(g, p) : null
    return buildReport({
      name: tabs.groupInfo(g)?.group.runs.find((r) => r.id === p)?.name ?? '',
      url: found?.url ?? null,
      console: found?.console ?? [],
      network: found?.network ?? [],
      output: what?.output ? tailOf(runs.output(runId(g, p))) : null,
    })
  })
  const bounds = (b: ViewBounds | null): ViewBounds | null =>
    b && { x: Number(b.x), y: Number(b.y), width: Number(b.width), height: Number(b.height) }
  ipcMain.on(
    IPC.previewShow,
    (_e, g: string, p: string, url: string, b: ViewBounds | null, tools: ViewBounds | null) =>
      previews.show(String(g), String(p), String(url), bounds(b), bounds(tools)),
  )
  ipcMain.on(IPC.previewCloseTools, (_e, g: string, p: string) => previews.closeTools(String(g), String(p)))
  ipcMain.on(IPC.previewNavigate, (_e, g: string, p: string, what: string) =>
    previews.navigate(String(g), String(p), String(what)),
  )
  ipcMain.handle(IPC.previewScreenshot, (_e, g: string, p: string) =>
    previews.screenshot(String(g), String(p)),
  )
}

const account = new AccountWatcher((a) => send(IPC.account, a))

const timeTracker = new TimeTracker(
  store,
  join(profile.userData, TIME_DIR_NAME),
  () => tabs.groupList(),
  () => send(IPC.timeChanged),
  (groupId) => {
    const host = tabs.groupInfo(groupId)?.group.host
    if (!host) return null
    const api = hosts.api(host)
    return {
      activity: (sid) => api.time.activity(sid),
      commits: (cwd, from, to) => api.time.commits(cwd, from, to),
    }
  },
)

timeTracker.setShared({
  project: (groupId) => sync.service.projectOf(groupId),
  group: (project) => sync.service.groupOf(project),
})

/** Zeiten des gezeigten Zeitraums als Datei in einen gewählten Ordner; überschreibt nie. */
async function exportTimes(q: TimeExportQuery): Promise<string | null> {
  const format = q.format === 'json' ? 'json' : 'csv'
  const from = Number(q.from)
  const to = Number(q.to)
  if (!Number.isFinite(from) || !Number.isFinite(to) || to <= from) return null
  const groups = new Map(tabs.groupList().map((g) => [g.id, g.name]))
  const groupId = typeof q.groupId === 'string' && groups.has(q.groupId) ? q.groupId : undefined
  const skip = new Set(Array.isArray(q.skip) ? q.skip : [])
  const blocks = (await timeTracker.blocks({ from, to, groupId }, { quiet: true })).filter(
    (b) => !skip.has(b.groupId),
  )
  const rows = exportRows(blocks, (id) => groups.get(id) ?? '', from, to)
  const decimalComma = new Intl.NumberFormat(locale()).format(1.5).includes(',')
  const text = format === 'json' ? timeJson(rows, from, to, Date.now()) : timeCsv(rows, decimalComma)
  const name = exportName(groupId ? (groups.get(groupId) ?? null) : null, from, to, format)
  const dir = await dialogs.folder({
    title: t('plugins:dialog.saveIn', { name }),
    ok: t('plugins:dialog.saveHere'),
    start: app.getPath('downloads'),
  })
  if (!dir) return null
  const path = await writeNew(dir, name, Buffer.from(text, 'utf8'))
  shell.showItemInFolder(path)
  return path
}

// ---------- Editor-Sicht: Dateizugriff nur innerhalb des Projektordners einer Gruppe ----------

/** Weitergeleitete Ports laufender Debug-Sitzungen auf einem Host. */
const debugForwards = new Map<string, Forward>()
const debug = new DebugManager({
  message: (id, msg) => send(IPC.debugMessage, id, msg),
  closed: (id) => send(IPC.debugClosed, id),
})
/** Ungespeicherte Dateien im Editor je Gruppe (meldet der Renderer) – fürs Nachfragen beim Schließen. */
let unsavedCounts: Record<string, number> = {}
let closeConfirmed = false

function unsavedIn(groupId: string | null): number {
  if (groupId) return unsavedCounts[groupId] ?? 0
  return Object.values(unsavedCounts).reduce((a, b) => a + b, 0)
}

/** Rückfragen und Ordnerauswahl im Fenster der App (Systemdialoge nur als Rückfall). */
const dialogs = new Dialogs({
  open: (r) => {
    if (!win || win.isDestroyed() || win.webContents.isLoadingMainFrame()) return false
    showMainWindow()
    send(IPC.dialogOpen, r)
    return true
  },
  close: (id) => send(IPC.dialogClose, id),
  nativeAsk: async (o) => {
    const opts: Electron.MessageBoxOptions = {
      type: o.kind,
      message: o.message,
      detail: o.detail,
      buttons: o.buttons.map((b) => b.label),
      defaultId: Math.max(
        0,
        o.buttons.findIndex((b) => b.id === (o.focus ?? o.buttons.find((x) => x.role === 'primary')?.id)),
      ),
      cancelId: o.buttons.findIndex((b) => b.id === o.cancel),
    }
    const r = win ? await dialog.showMessageBox(win, opts) : await dialog.showMessageBox(opts)
    return o.buttons[r.response]?.id ?? o.cancel
  },
  // Ordner eines Hosts kennt der Systemdialog nicht.
  nativeFolder: (o) => (o.host ? Promise.resolve(null) : nativeFolder(o.title, o.start ?? undefined)),
  nativeMenu,
})

/** Rückfrage mit „Abbrechen“ und einem Knopf; true = bestätigt. Fokus auf „Abbrechen“, außer die Aktion ist harmlos. */
async function confirm(
  o: { message: string; detail?: string; ok: string },
  kind: 'warning' | 'question' = 'warning',
): Promise<boolean> {
  const r = await dialogs.ask({
    kind,
    message: o.message,
    detail: o.detail,
    buttons: [
      { id: 'cancel', label: t('app:dialog.cancel') },
      { id: 'ok', label: o.ok, role: kind === 'warning' ? 'danger' : 'primary' },
    ],
    cancel: 'cancel',
  })
  return r === 'ok'
}

/** Wobei nach ungespeicherten Dateien gefragt wird (Schlüssel unter `app:dialog.unsavedBefore`). */
type UnsavedAction = 'deleteGroup' | 'changeFolder' | 'dissolveGroup' | 'close' | 'quit'

/** Offene Anfragen „alles speichern“ an den Renderer. */
const saveAllWaiting = new Map<number, (ok: boolean) => void>()
let saveAllSeq = 0

function requestSaveAll(groupId: string | null): Promise<boolean> {
  if (!win || win.isDestroyed()) return Promise.resolve(false)
  const id = ++saveAllSeq
  return new Promise((resolve) => {
    saveAllWaiting.set(id, resolve)
    send(IPC.saveAll, { id, groupId })
    // Antwortet der Renderer nicht (hängt), lieber nichts verlieren: als fehlgeschlagen werten.
    setTimeout(() => {
      if (saveAllWaiting.delete(id)) resolve(false)
    }, 30_000)
  })
}

/**
 * Ungespeicherte Editor-Dateien (einer Gruppe oder aller): nachfragen – speichern, verwerfen oder abbrechen.
 * true = weitermachen.
 */
async function confirmUnsaved(groupId: string | null, what: UnsavedAction): Promise<boolean> {
  const n = unsavedIn(groupId)
  if (n === 0 || !win || win.isDestroyed()) return true
  // Das Fenster bleibt bedienbar: ein zweites ⌘Q während der Frage stellt sie nicht noch einmal.
  if (askingUnsaved) return false
  askingUnsaved = true
  try {
    const r = await dialogs.ask({
      kind: 'warning',
      message: t('app:dialog.unsaved', { count: n }),
      detail: t(`app:dialog.unsavedBefore.${what}`),
      buttons: [
        { id: 'discard', label: t('app:dialog.discard'), role: 'danger' },
        { id: 'cancel', label: t('app:dialog.cancel') },
        { id: 'save', label: t('app:dialog.saveAll'), role: 'primary' },
      ],
      cancel: 'cancel',
    })
    if (r === 'discard') return true
    if (r !== 'save') return false
    if (await requestSaveAll(groupId)) return true
    await dialogs.ask({
      kind: 'error',
      message: t('app:dialog.saveFailed'),
      detail: t('app:dialog.saveFailedDetail'),
      buttons: [{ id: 'ok', label: t('app:dialog.ok'), role: 'primary' }],
      cancel: 'ok',
    })
    return false
  } finally {
    askingUnsaved = false
  }
}
let askingUnsaved = false

/** Dienste und Ordner eines Projekts: die lokalen oder die des Hosts, auf dem es liegt. */
function svc(groupId: string): { api: Remote<HostApi>; root: string; host: HostRef | null } {
  const info = tabs.groupInfo(groupId)
  if (!info) throw new Error(t('app:errors.groupGone'))
  const host = info.group.host ?? null
  return { api: host ? hosts.api(host) : local, root: info.group.cwd, host }
}

/** Aufruf der Git-Sicht mit dem Stand der Gruppe (Ordner der Tabs, wo Claude gerade arbeitet). */
function gitView<M extends GitViewMethod>(g: string, method: M, ...args: GitViewArgs[M]): Promise<never> {
  const { api, root, host } = svc(g)
  const all = tabs.state().tabs
  const snapshot: GitSnapshot = {
    groupId: g,
    root,
    tabDirs: all.filter((x) => x.groupId === g).map((x) => x.cwd),
    busy: all
      .filter((x) => x.claude?.status === 'busy' && sameHost(tabs.tabHost(x.id), host))
      .map((x) => ({ cwd: x.cwd, name: x.customName ?? x.claude?.name ?? folderName(x.cwd, homedir()) })),
  }
  return api.git.view(snapshot, method, args) as Promise<never>
}

/** Nur Tabs in Projekten: ein Abruf führt aus, was in der Konfiguration des Repos steht (z. B. `core.sshCommand`). */
const autoFetch = new AutoFetch({
  enabled: () => store.data.autoFetch && net.isOnline(),
  dirs: () => {
    const { tabs: all, activeTabId } = tabs.state()
    // Abgerufen wird nur hier: Repos auf einem Host holt dessen git.
    const inProject = all.filter((x) => x.groupId && !tabs.tabHost(x.id))
    const active = win?.isFocused() ? inProject.find((x) => x.id === activeTabId) : undefined
    return { active: active?.cwd ?? null, all: inProject.map((x) => x.cwd) }
  },
  onFetched: () => tabs.refreshGit(),
})

// ---------- Plugins ----------

/** Entsteht in `whenReady` (braucht das Protokoll und die Sprache). */
let plugins: Plugins | null = null

async function pluginProject(groupId: string): Promise<ProjectInfo | null> {
  const group = tabs.groupInfo(groupId)?.group
  // Plugins arbeiten mit Ordnern dieses Rechners.
  if (!group || group.host) return null
  const { branch, remotes } = await readRemotes(group.cwd)
  return { id: group.id, name: group.name, folder: group.cwd, branch, remotes }
}

/** Tabs für Plugins: bewusst ohne Nachrichten, geänderte Dateien und Session-IDs. */
const pluginTabs = (): TabInfo[] =>
  tabs.state().tabs.map((x) => ({
    id: x.id,
    name: x.customName ?? x.claude?.name ?? x.claude?.title ?? folderName(x.cwd, homedir()),
    folder: x.cwd,
    projectId: x.groupId,
    branch: x.git?.branch ?? null,
    tool: x.tool,
    claudeStatus: x.claude?.status ?? null,
    pid: tabs.shellPid(x.id),
  }))

/** Gruppe des aktiven Tabs. */
const activeGroupId = (): string | null =>
  tabs.activeTabId ? (tabs.tabGroupId(tabs.activeTabId) ?? null) : null

let lastPluginMenu = ''
function initPlugins(): Plugins {
  const p = setupPlugins({
    store,
    userData: profile.userData,
    lang: uiLang,
    getWin: () => (win && !win.isDestroyed() ? win : null),
    send,
    ask: (o) => dialogs.ask(o),
    pickFolder: (title) => dialogs.folder({ title, ok: t('app:dialog.choose'), start: null }),
    api: {
      project: pluginProject,
      projects: async () =>
        (await Promise.all(tabs.groupList().map((g) => pluginProject(g.id)))).filter((x) => x !== null),
      folder: (g) => {
        const group = tabs.groupInfo(g)?.group
        return group && !group.host ? group.cwd : null
      },
      tabs: pluginTabs,
      openTerminal: ({ groupId, command, name }) => {
        tabs.create({ groupId, command, name: name || undefined })
      },
      openExternal: (url) => void shell.openExternal(url),
      saveFile: async ({ name, data, start }) => {
        const dir = await dialogs.folder({
          title: t('plugins:dialog.saveIn', { name }),
          ok: t('plugins:dialog.saveHere'),
          start: start ?? app.getPath('downloads'),
        })
        if (!dir) return null
        const path = await writeNew(dir, name, data)
        shell.showItemInFolder(path)
        return path
      },
    },
    onChange: () => {
      // Menü und Theme nur anfassen, wenn sich dort etwas geändert hat – Statusanzeigen wechseln oft.
      const sig = JSON.stringify([p.service.state().commands, p.service.themes()])
      if (sig !== lastPluginMenu) {
        lastPluginMenu = sig
        buildMenu()
        if (store.data.theme) broadcastLook()
      }
      void p.service.groupsChanged(localState(tabs.state()).groups)
    },
  })
  return p
}

function registerGitIpc(): void {
  ipcMain.handle(IPC.gitOverview, (_e, g: string, wd?: string | null) => gitView(g, 'overview', wd))
  ipcMain.handle(IPC.gitChanges, (_e, g: string, wd: string) => gitView(g, 'changes', wd))
  ipcMain.handle(
    IPC.gitListExtras,
    (_e, g: string, wd: string, want: { modules?: unknown; ignored?: unknown }) =>
      gitView(g, 'listExtras', wd, { modules: want?.modules === true, ignored: want?.ignored === true }),
  )
  ipcMain.handle(IPC.gitLog, (_e, g: string, wd: string, opts: GitLogOptions) => gitView(g, 'log', wd, opts))
  ipcMain.handle(IPC.gitCommitDetail, (_e, g: string, wd: string, hash: string) =>
    gitView(g, 'commitDetail', wd, hash),
  )
  ipcMain.handle(IPC.gitHunks, (_e, g: string, wd: string, path: string, staged: boolean) =>
    gitView(g, 'hunks', wd, path, staged),
  )
  ipcMain.handle(IPC.gitDiff, (_e, g: string, spec: GitDiffSpec) => gitView(g, 'diff', spec))
  ipcMain.handle(IPC.gitMergePreview, (_e, g: string, wd: string, source: string) =>
    gitView(g, 'mergePreview', wd, source),
  )
  ipcMain.handle(IPC.gitAction, (_e, g: string, a: GitAction) => gitView(g, 'action', a))
}

function registerFileIpc(): void {
  ipcMain.handle(IPC.filesList, (_e, g: string) => {
    const { api, root } = svc(g)
    return api.files.list(root)
  })
  ipcMain.handle(IPC.filesRead, (_e, g: string, rel: string) => {
    const { api, root } = svc(g)
    return api.files.read(root, rel)
  })
  ipcMain.handle(IPC.filesImage, (_e, g: string, rel: string, head?: boolean) => {
    const { api, root } = svc(g)
    return api.files.image(root, rel, head === true)
  })
  ipcMain.handle(IPC.filesPdf, (_e, g: string, rel: string, head?: boolean) => {
    const { api, root } = svc(g)
    return api.files.pdf(root, rel, head === true)
  })
  ipcMain.handle(IPC.projectCheck, (_e, g: string) => {
    const { api, root } = svc(g)
    return api.files.check(root)
  })
  ipcMain.handle(IPC.filesWrite, (_e, g: string, rel: string, content: string, o: FileWriteOptions) => {
    const { api, root } = svc(g)
    return api.files.write(root, rel, String(content), o)
  })
  ipcMain.handle(IPC.historyList, (_e, g: string, rel: string) => {
    const { api, root } = svc(g)
    return api.files.historyList(root, rel)
  })
  ipcMain.handle(IPC.historyRead, (_e, g: string, rel: string, id: string) => {
    const { api, root } = svc(g)
    return api.files.historyRead(root, rel, String(id))
  })
  ipcMain.handle(IPC.historyRecord, (_e, g: string, rel: string, content: string, reason: string) => {
    const { api, root } = svc(g)
    const r = reason === 'external' || reason === 'revert' ? reason : 'save'
    return api.files.historyRecord(root, rel, String(content), r)
  })
  ipcMain.handle(IPC.gitBlame, (_e, g: string, rel: string) => {
    const { api, root } = svc(g)
    return api.git.blame(root, rel)
  })
  ipcMain.handle(IPC.gitFileLog, (_e, g: string, rel: string) => {
    const { api, root } = svc(g)
    return api.git.fileLog(root, rel)
  })
  ipcMain.handle(IPC.gitFileAt, (_e, g: string, rel: string, rev: string, repoPath?: string | null) => {
    const { api, root } = svc(g)
    return api.git.fileAt(root, rel, String(rev), typeof repoPath === 'string' && repoPath ? repoPath : null)
  })
  ipcMain.handle(IPC.gitBranches, (_e, g: string) => {
    const { api, root } = svc(g)
    return api.git.branches(root)
  })
  ipcMain.handle(IPC.filesCreate, (_e, g: string, rel: string, kind: 'file' | 'dir') => {
    const { api, root } = svc(g)
    return api.files.create(root, rel, kind === 'dir' ? 'dir' : 'file')
  })
  /** Dateien von diesem Rechner ins Projekt: lokal als Kopie, auf einen Host über die Leitung des Agents. */
  const importInto = (g: string, dir: string, paths: string[], mode: unknown): Promise<FileImportResult> => {
    const { api, root, host } = svc(g)
    const how = mode === 'both' || mode === 'replace' ? mode : null
    if (host) return uploadEntries(api, root, String(dir), paths, how)
    return importEntries(resolveInside(root, dir), paths, how, (abs) => shell.trashItem(abs))
  }
  ipcMain.handle(IPC.filesImport, (_e, g: string, dir: string, sources: unknown, mode: unknown) => {
    const paths = Array.isArray(sources) ? sources.filter((s): s is string => typeof s === 'string') : []
    return importInto(g, dir, paths, mode)
  })
  ipcMain.handle(IPC.filesImportCopied, async (_e, g: string, dir: string, mode: unknown) => {
    const items = await clipboard.read().catch(() => [])
    return importInto(g, dir, await copiedFiles((format) => clipboardText(items, format)), mode)
  })
  ipcMain.handle(IPC.filesRename, (_e, g: string, from: string, to: string) => {
    const { api, root } = svc(g)
    return api.files.rename(root, from, to)
  })
  ipcMain.handle(IPC.filesTrash, (_e, g: string, rel: string) => {
    const { api, root } = svc(g)
    return api.files.trash(root, rel)
  })
  ipcMain.handle(IPC.filesFormat, (_e, g: string, rel: string, content: string) => {
    const { api, root } = svc(g)
    return api.files.format(root, rel, String(content))
  })
  ipcMain.handle(IPC.filesEditorConfig, (_e, g: string, rel: string) => {
    const { api, root } = svc(g)
    return api.files.editorConfig(root, rel)
  })
  ipcMain.on(IPC.dictationStart, (_e, tab: string, locale: string) =>
    dictation.start(String(tab), /^[A-Za-z]{2,3}([-_][A-Za-z0-9]{2,8})*$/.test(locale) ? locale : 'en-US'),
  )
  ipcMain.on(IPC.dictationStop, () => dictation.stop())
  ipcMain.on(IPC.dictationCancel, () => dictation.cancel())
  ipcMain.on(IPC.saveAllDone, (_e, id: number, ok: boolean) => {
    saveAllWaiting.get(id)?.(ok === true)
    saveAllWaiting.delete(id)
  })
  ipcMain.on(IPC.filesWatch, (_e, g: string) => {
    const info = tabs.groupInfo(g)
    if (!info) return
    watched.add(g)
    const { api, root } = svc(g)
    void api.files.watch(g, root).catch(() => {})
  })
  ipcMain.on(IPC.filesUnwatch, (_e, g: string) => {
    watched.delete(g)
    const info = tabs.groupInfo(g)
    if (!info) {
      void local.lsp.stop(g)
      return void local.files.unwatch(g)
    }
    const { api, root, host } = svc(g)
    // Ohne Verbindung gibt es dort auch keinen Beobachter mehr.
    const target = host ? hosts.ready(host) : api
    void target?.files.unwatch(g).catch(() => {})
    void target?.lsp.stop(g).catch(() => {})
    void target?.files.stopCheck(root).catch(() => {})
  })
  ipcMain.handle(IPC.lspStart, (_e, g: string, lang: LspLang, client: string) => {
    if (!(LSP_SERVERS as readonly string[]).includes(lang) && !isPluginLspKey(lang))
      return { ok: false, code: 'crash', message: `unknown language ${lang}` }
    const { api, root } = svc(g)
    return api.lsp.start(g, root, lang, String(client))
  })
  ipcMain.on(IPC.lspSend, (_e, g: string, lang: LspLang, msg: unknown) => {
    if (tabs.groupInfo(g))
      void svc(g)
        .api.lsp.send(g, lang, msg)
        .catch(() => {})
  })
  ipcMain.on(IPC.lspStop, (_e, g: string, lang?: LspLang) => {
    // Die Gruppe kann schon weg sein: dann gab es den Server nur hier.
    const api = tabs.groupInfo(g) ? svc(g).api : local
    void api.lsp.stop(g, lang).catch(() => {})
  })
  ipcMain.handle(IPC.lspInstalled, (_e, lang: LspLang, g?: string) =>
    (typeof g === 'string' && tabs.groupInfo(g) ? svc(g).api : local).lsp.installed(lang),
  )
  ipcMain.handle(IPC.debugConnect, async (_e, id: string, port: number, g?: string) => {
    const host = typeof g === 'string' ? (tabs.groupInfo(g)?.group.host ?? null) : null
    if (!host) return debug.connect(String(id), Number(port))
    // Der Debug-Server lauscht auf dem Host: sein Port kommt über die Leitung des Agents hierher.
    const forward = await hosts.forward(host, Number(port))
    const ok = await debug.connect(String(id), forward.port)
    if (ok) debugForwards.set(String(id), forward)
    else forward.close()
    return ok
  })
  ipcMain.on(IPC.debugSend, (_e, id: string, msg: unknown) => debug.send(String(id), msg))
  ipcMain.on(IPC.debugClose, (_e, id: string) => {
    debug.close(String(id))
    debugForwards.get(String(id))?.close()
    debugForwards.delete(String(id))
  })
  ipcMain.handle(IPC.filesSearch, (_e, g: string, o: SearchOptions) => {
    const { api, root } = svc(g)
    return api.files.search(root, o)
  })
  ipcMain.handle(IPC.gitStatus, (_e, g: string) => {
    const { api, root } = svc(g)
    return api.git.status(root)
  })
  ipcMain.handle(IPC.gitHead, (_e, g: string, rel: string) => {
    const { api, root } = svc(g)
    return api.git.head(root, rel)
  })
  ipcMain.handle(IPC.projectBuilders, (_e, g: string) => {
    const { api, root } = svc(g)
    return api.project.builders(root)
  })
  ipcMain.handle(IPC.runTask, async (_e, g: string, toolId: string, task: string) => {
    const { api, root } = svc(g)
    const cmd = await api.project.task(root, String(toolId), String(task))
    if (!cmd) return null
    return tabs.create({ groupId: g, cwd: cmd.cwd, command: cmd.command, name: cmd.name, activate: false })
  })
  ipcMain.handle(IPC.runTest, async (_e, g: string, rel: string, run: TestRun) => {
    const { api, root } = svc(g)
    const cmd = await api.project.test(root, rel, run ?? {})
    if (!cmd) return null
    return tabs.create({ groupId: g, cwd: cmd.cwd, command: cmd.command, name: cmd.name, activate: false })
  })
  ipcMain.on(IPC.revealFile, (_e, g: string, rel: string) => {
    const { root, host } = svc(g)
    // Den Finder gibt es nur für Dateien dieses Rechners.
    if (!host) shell.showItemInFolder(resolveInside(root, rel))
  })
  ipcMain.on(IPC.setUnsaved, (_e, counts: Record<string, number>) => {
    const next: Record<string, number> = {}
    if (counts && typeof counts === 'object')
      for (const [g, n] of Object.entries(counts)) {
        const v = Math.max(0, Math.floor(Number(n) || 0))
        if (v) next[g] = v
      }
    unsavedCounts = next
  })
}

/** Eigene Statusline in Claudes Einstellungen ein- oder austragen (liefert Limits nach jeder Antwort). */
const groupContext = new GroupContextWriter(join(profile.userData, CONTEXT_DIR_NAME))
let groupContextChain = Promise.resolve()
/** Kontextdateien für den Gruppen-Hook nacheinander schreiben (nie zwei Läufe gleichzeitig). */
function updateGroupContext(s: AppState | null): void {
  const state = store.data.groupSync ? s : null
  groupContextChain = groupContextChain
    .then(() => groupContext.update(state))
    .then(() => updateHostContexts(state))
    .catch((e) => console.error('[stellwerk] Gruppen-Kontext', e))
}

/** Kontext der Tabs auf einem Host: dort liest ihn der Hook, also schreibt ihn der Agent. */
async function updateHostContexts(state: AppState | null): Promise<void> {
  const byHost = new Map<string, { host: HostRef; entries: Record<string, string> }>()
  for (const g of tabs.groupList())
    if (g.host && !byHost.has(hostKey(g.host))) byHost.set(hostKey(g.host), { host: g.host, entries: {} })
  for (const x of state?.tabs ?? []) {
    const host = tabs.tabHost(x.id)
    const ctx = host && state ? buildGroupContext(state, x.id) : null
    if (host && ctx) byHost.get(hostKey(host))!.entries[x.id] = ctx
  }
  for (const { host, entries } of byHost.values()) {
    const sig = JSON.stringify(entries)
    const api = hosts.ready(host)
    if (!api || hostContexts.get(hostKey(host)) === sig) continue
    await api.claude.context(entries).then(
      () => hostContexts.set(hostKey(host), sig),
      () => {},
    )
  }
}
/** Zuletzt an einen Host geschriebener Kontext; nach einem Neuverbinden gilt er nicht mehr. */
const hostContexts = new Map<string, string>()

/** Gruppen-Hook in Claudes Einstellungen ein- oder austragen. */
async function applyGroupSync(on: boolean): Promise<void> {
  try {
    if (profile.ownsClaudeSettings) {
      if (on) await installGroupHook(profile.userData)
      else await uninstallGroupHook()
    }
  } catch (e) {
    console.error('[stellwerk] Gruppen-Hook einrichten fehlgeschlagen', e)
  }
  updateGroupContext(tabs.state())
}

/** Tage, die Claude seine Transcripts behält; gelesen aus Claudes Einstellungen, für das Menü. */
let transcriptDays = CLAUDE_KEEP_DAYS

async function readTranscriptDays(): Promise<void> {
  const days = keepDays(await loadSettings())
  if (days === transcriptDays) return
  transcriptDays = days
  buildMenu()
}

async function setTranscriptDays(days: number): Promise<void> {
  try {
    if (profile.ownsClaudeSettings) await changeSettings((data) => setKeepDays(data, days))
  } catch (e) {
    console.error('[stellwerk] Aufbewahrung der Transcripts einstellen fehlgeschlagen', e)
  }
  transcriptDays = keepDays(await loadSettings())
  buildMenu()
}

function keepLabel(days: number): string {
  if (days === CLAUDE_KEEP_DAYS) return t('app:menu.keepDefault', { days })
  if (days === 365) return t('app:menu.keepYear')
  if (days === 1825) return t('app:menu.keepYears', { years: 5 })
  return t('app:menu.keepDays', { days })
}

/** Stufen der Aufbewahrung; ein von Hand gesetzter Wert steht als eigene Zeile dabei. */
function keepMenu(): MenuItemConstructorOptions[] {
  const choices: number[] = [...KEEP_CHOICES]
  const custom = !choices.includes(transcriptDays)
  const items: MenuItemConstructorOptions[] = choices.map((days) => ({
    label: keepLabel(days),
    type: 'radio',
    checked: days === transcriptDays,
    enabled: profile.ownsClaudeSettings,
    click: () => void setTranscriptDays(days),
  }))
  if (custom)
    items.push({
      label: t('app:menu.keepCustom', { days: transcriptDays }),
      type: 'radio',
      checked: true,
    })
  return items
}

async function applyLiveLimits(on: boolean): Promise<void> {
  const dir = profile.claudeData
  try {
    if (profile.ownsClaudeSettings) {
      if (on) await installStatusLine(dir)
      else await uninstallStatusLine(dir)
    }
    account.liveFile = on ? liveLimitsFile(dir) : null
  } catch (e) {
    console.error('[stellwerk] Statusline einrichten fehlgeschlagen', e)
  }
  await account.check()
}

const isMac = process.platform === 'darwin'
/** Kürzel: macOS `Cmd+X`, Windows/Linux `Ctrl+Shift+X` – Ctrl+C/Ctrl+W gehören dort der Shell. */
const key = (k: string): string => (isMac ? `Cmd+${k}` : `Ctrl+Shift+${k}`)
/**
 * Kürzel nur anzeigen, nicht anmelden (wirkt nur unter Windows und Linux): für Tasten ohne Umschalttaste, die im
 * Terminal Steuerzeichen der Shell sind. Das Menü darf sie dem Terminal nicht wegnehmen.
 */
const shownOnly = isMac ? {} : { registerAccelerator: false }

const PAGE_EDITS = {
  undo: 'undo',
  redo: 'redo',
  cut: 'cut',
  copy: 'copy',
  'select-all': 'selectAll',
} as const

function menuCmd(cmd: MenuCommand): () => void {
  return () => {
    // Hat die Oberfläche eines Plugins den Fokus, gelten Kopieren, Rückgängig usw. dort.
    if (cmd.type in PAGE_EDITS) {
      const inFrame = win?.webContents.focusedFrame?.url.startsWith(`${PLUGIN_SCHEME}:`)
      const page =
        browsers.focused() ??
        plugins?.urls.focused() ??
        previews.focused() ??
        (inFrame ? win!.webContents : null)
      if (page) return page[PAGE_EDITS[cmd.type as keyof typeof PAGE_EDITS]]()
    }
    send(IPC.menu, cmd)
  }
}

function showTestNotifications(): void {
  const id = tabs.activeTabId
  if (!id) return
  notifier.show(
    'done',
    id,
    t('app:notify.sampleSession'),
    t('app:notify.doneAfter', { duration: '2 min 14 s' }),
    '~  ⎇ main',
    tabs.groupInfo(tabs.tabSection(id)?.groupId ?? '')?.group.color ?? null,
  )
  setTimeout(
    () =>
      notifier.show(
        'question',
        `${id}-test`,
        t('app:notify.otherSession'),
        t('app:notify.needsApproval'),
        `${t('app:notify.sampleProject')}  ⎇ feature`,
        'magenta',
      ),
    400,
  )
}

/** Ordnerauswahl des Systems. */
async function nativeFolder(title: string, defaultPath: string | undefined): Promise<string | null> {
  const opts: Electron.OpenDialogOptions = {
    title,
    defaultPath,
    buttonLabel: t('app:dialog.choose'),
    properties: ['openDirectory', 'createDirectory'],
  }
  const r = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts)
  return r.canceled ? null : (r.filePaths[0] ?? null)
}

/** Bilddatei wählen: Pfad relativ zu `root`, absolut falls sie nicht darin liegt. */
async function pickImage(title: string, root: string): Promise<string | null> {
  const opts: Electron.OpenDialogOptions = {
    title,
    defaultPath: root,
    buttonLabel: t('app:dialog.choose'),
    filters: [{ name: t('app:dialog.images'), extensions: Object.keys(IMAGE_MIME).map((e) => e.slice(1)) }],
    properties: ['openFile'],
  }
  const r = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts)
  const file = r.canceled ? undefined : r.filePaths[0]
  if (!file) return null
  // Im Projekt immer mit `/`: der Pfad steht in der Gruppe und geht beim Sync an andere Geräte.
  if (!isInside(root, file)) return file
  const rel = relative(root, file)
  return process.platform === 'win32' ? toPosix(rel) : rel
}

async function createGroupInteractive(): Promise<void> {
  const cwd = await dialogs.folder({
    title: t('app:dialog.newGroupFolder'),
    ok: t('app:dialog.openProject'),
    start: null,
  })
  if (cwd) tabs.createGroup(cwd)
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

/** Projekt auf einem anderen Rechner: Host wählen, verbinden, dort den Ordner wählen. */
async function createRemoteGroupInteractive(): Promise<void> {
  const env = withPath(await loginPath())
  const host = await dialogs.host({ title: t('app:hosts.pickTitle'), choices: await hostChoices(env) })
  if (!host) return
  const key = hostKey(host)
  pendingHosts.add(key)
  try {
    if (!(await connectHost(host))) return
    const cwd = await dialogs.folder({
      title: t('app:hosts.folderTitle', { host: hostLabel(host) }),
      ok: t('app:dialog.openProject'),
      start: null,
      host,
    })
    if (cwd) tabs.createGroup(cwd, undefined, host)
  } finally {
    pendingHosts.delete(key)
    dropUnusedHosts(tabs.state())
  }
}

/** `devcontainer.json` eines Ordners, wie die Spezifikation sie sucht. */
const hasDevContainer = (dir: string): boolean =>
  existsSync(join(dir, '.devcontainer', 'devcontainer.json')) || existsSync(join(dir, '.devcontainer.json'))

/**
 * Baut und startet den Dev Container eines Ordners mit der offiziellen `devcontainer`-CLI in einem Terminal, damit
 * man dem Bau zusehen kann. Liefert Container und Ordner darin, oder null (abgebrochen, gescheitert – dann steht der
 * Grund im Terminal bzw. in der Meldung).
 */
async function devContainerUp(dir: string): Promise<{ host: HostRef; folder: string } | null> {
  const fail = async (message: string, detail: string): Promise<null> => {
    await dialogs.ask({
      kind: 'error',
      message,
      detail,
      buttons: [{ id: 'ok', label: t('app:dialog.ok'), role: 'primary' }],
      cancel: 'ok',
    })
    return null
  }
  if (!hasDevContainer(dir))
    return fail(t('app:hosts.devNoConfig'), t('app:hosts.devNoConfigDetail', { dir }))
  const cli = findProgram('devcontainer', { path: await loginPath() })
  if (!cli) return fail(t('app:hosts.devNoCli'), t('app:hosts.devNoCliDetail'))
  const result = join(profile.userData, `devcontainer-${randomUUID()}.json`)
  // Meldungen des Baus gehen nach stderr und damit ins Terminal, das Ergebnis (eine JSON-Zeile) in die Datei.
  const command = `${shellLine(cli, ['up', '--workspace-folder', dir])} > ${quote(result)}; exit`
  const tabId = tabs.create({ groupId: null, cwd: dir, command, name: t('app:hosts.devTab') })
  for (let i = 0; i < 3600 && tabs.state().tabs.some((x) => x.id === tabId); i++) await sleep(500)
  const out = await readFile(result, 'utf8').catch(() => '')
  await rm(result, { force: true }).catch(() => {})
  const up = parseDevContainerUp(out)
  if ('error' in up) return fail(t('app:hosts.devFailed'), up.error || t('app:hosts.devFailedDetail'))
  return up
}

/** Projekt in einem Dev Container: Ordner mit `devcontainer.json` wählen, Container bauen, darin öffnen. */
async function createDevContainerGroupInteractive(): Promise<void> {
  const dir = await dialogs.folder({
    title: t('app:hosts.devFolderTitle'),
    ok: t('app:dialog.openProject'),
    start: null,
  })
  if (!dir) return
  const up = await devContainerUp(dir)
  if (!up) return
  const key = hostKey(up.host)
  pendingHosts.add(key)
  try {
    if (await connectHost(up.host)) tabs.createGroup(up.folder, folderName(dir, homedir()), up.host, dir)
  } finally {
    pendingHosts.delete(key)
    dropUnusedHosts(tabs.state())
  }
}

/** Dev Container eines Projekts wieder hochfahren (gestoppt oder neu gebaut: dann hat er eine neue Kennung). */
async function reopenDevContainer(groupId: string): Promise<void> {
  const g = tabs.groupInfo(groupId)?.group
  if (!g?.host || !g.devcontainer || reopening.has(groupId)) return
  reopening.add(groupId)
  try {
    const up = await devContainerUp(g.devcontainer)
    if (!up) return
    if (sameHost(up.host, g.host)) hosts.retry(up.host)
    else tabs.rehost(groupId, up.host, up.folder)
  } finally {
    reopening.delete(groupId)
  }
}
const reopening = new Set<string>()

/** Hosts, für die gerade eine Anmeldung läuft (↩ in mehreren Tabs soll nur einmal fragen). */
const loggingIn = new Set<string>()

/** Der Nutzer will die Verbindung zu einem Host zurück: verbinden und, wenn nötig, zur Anmeldung führen. */
async function loginHost(host: HostRef): Promise<void> {
  const key = hostKey(host)
  if (loggingIn.has(key) || hosts.ready(host)) return
  loggingIn.add(key)
  try {
    // Ein Dev Container, der nicht läuft, kommt nur über seine Beschreibung zurück.
    const dev = tabs.groupList().find((g) => g.devcontainer && sameHost(g.host, host))
    if (dev) return await reopenDevContainer(dev.id)
    hosts.retry(host)
    await connectHost(host)
  } finally {
    loggingIn.delete(key)
  }
}

/** Verbindet mit dem Host; braucht er eine Anmeldung, geschieht sie in einem Terminal. false = aufgegeben. */
async function connectHost(host: HostRef): Promise<boolean> {
  const state = (): string => hosts.states().find((s) => s.key === hostKey(host))?.status ?? 'error'
  const message = (): string => hosts.states().find((s) => s.key === hostKey(host))?.message ?? ''
  if (
    await hosts.ensure(host).then(
      () => true,
      () => false,
    )
  )
    return true
  if (state() === 'auth' && (host.kind === 'ssh' || (host.kind === 'container' && host.via))) {
    const target = host.kind === 'ssh' ? host : ({ kind: 'ssh', host: host.via! } as const)
    const go = await confirm(
      {
        message: t('app:hosts.loginNeeded', { host: hostLabel(target) }),
        detail: [message(), t('app:hosts.loginDetail')].filter(Boolean).join('\n\n'),
        ok: t('app:hosts.loginOk'),
      },
      'question',
    )
    if (!go) return false
    // Die Anmeldung im Terminal öffnet die geteilte Verbindung; der Agent benutzt sie danach mit.
    const login = hostCommand(target, 'echo; echo stellwerk: ok; exec "${SHELL:-sh}" -l', {
      tty: true,
      controlDir,
    })
    const tabId = tabs.create({ groupId: null, command: commandLine(login), name: hostLabel(target) })
    for (let i = 0; i < 90 && tabs.state().tabs.some((x) => x.id === tabId); i++) {
      await sleep(2000)
      hosts.retry(host)
      if (
        await hosts.ensure(host).then(
          () => true,
          () => false,
        )
      ) {
        tabs.close(tabId)
        return true
      }
      if (state() !== 'auth') break
    }
  }
  if (state() === 'no-node' || state() === 'ready') {
    if (state() === 'ready') return true
    await dialogs.ask({
      kind: 'error',
      message: t('app:hosts.noNode', { host: hostLabel(host) }),
      detail: t('app:hosts.noNodeDetail', { detail: message() }),
      buttons: [{ id: 'ok', label: t('app:dialog.ok'), role: 'primary' }],
      cancel: 'ok',
    })
    return false
  }
  await dialogs.ask({
    kind: 'error',
    message: t('app:hosts.failed', { host: hostLabel(host) }),
    detail: message(),
    buttons: [{ id: 'ok', label: t('app:dialog.ok'), role: 'primary' }],
    cancel: 'ok',
  })
  return false
}

/** Systemmenü als Rückfall, wenn der Renderer nicht antwortet. */
function nativeMenu(items: MenuItem[]): Promise<string | null> {
  return new Promise((resolve) => {
    let chosen: string | null = null
    const build = (list: MenuItem[]): MenuItemConstructorOptions[] =>
      list.map((it) =>
        'separator' in it
          ? { type: 'separator' }
          : {
              label: it.label,
              accelerator: it.accelerator,
              registerAccelerator: false,
              enabled: it.enabled !== false,
              ...(it.submenu ? { submenu: build(it.submenu) } : {}),
              ...(it.checked === undefined ? {} : { type: 'checkbox' as const, checked: it.checked }),
              click: () => {
                chosen = it.id
              },
            },
      )
    // `callback` kommt nach dem Klick-Handler (macOS) – dann steht die Wahl fest.
    Menu.buildFromTemplate(build(tidyMenu(items))).popup({
      window: win ?? undefined,
      callback: () => setTimeout(() => resolve(chosen), 0),
    })
  })
}

/** Eintrag eines Menüs aus Main: mit Handler statt id. */
type ClickItem =
  (Omit<MenuAction, 'id' | 'submenu'> & { click?(): unknown; submenu?: ClickItem[] }) | { separator: true }

/** Kontextmenü zeigen und den Handler des gewählten Eintrags ausführen. */
async function openMenu(items: ClickItem[]): Promise<void> {
  const handlers = new Map<string, () => unknown>()
  const plain = (list: ClickItem[], prefix: string): MenuItem[] =>
    list.map((it, i): MenuItem => {
      if ('separator' in it) return it
      const { click, submenu, ...rest } = it
      const id = `${prefix}${i}`
      if (click) handlers.set(id, click)
      return { ...rest, id, ...(submenu ? { submenu: plain(submenu, `${id}.`) } : {}) }
    })
  const id = await dialogs.menu(plain(items, ''))
  if (id) await handlers.get(id)?.()
}

async function closeGroupInteractive(id: string): Promise<void> {
  const info = tabs.groupInfo(id)
  if (!info) return
  if (!(await confirmUnsaved(id, 'deleteGroup'))) return
  if (info.tabCount > 0) {
    const sure = await confirm({
      message: t('app:dialog.deleteGroup', { name: info.group.name }),
      detail: t('app:dialog.deleteGroupDetail', { count: info.tabCount }),
      ok: t('app:dialog.delete'),
    })
    if (!sure) return
  }
  tabs.closeGroup(id)
}

function showGroupMenu(id: string): void {
  const info = tabs.groupInfo(id)
  if (!info) return
  const groups = tabs.groupList()
  const idx = groups.findIndex((g) => g.id === id)
  // Noch kein Startprofil: den Start aus dem Projektordner (`pnpm run dev`) gleich anbieten.
  const { cwd } = info.group
  const start =
    // Auf einem Host kennt nur dessen Seite das Projekt: dort kommen die Vorschläge über die Einstellungen.
    info.group.runs.length || info.group.host || isBroadRoot(cwd)
      ? null
      : (suggestRuns(cwd, readBuilders(cwd, process.platform, 0), []).find((r) => r.main) ?? null)
  const running = runs.states().some((r) => r.groupId === id && r.status === 'running')
  const changeFolder = async (): Promise<void> => {
    const next = await dialogs.folder({
      title: t('app:dialog.groupFolder'),
      ok: t('app:dialog.choose'),
      start: cwd,
      ...(info.group.host ? { host: info.group.host } : {}),
    })
    if (next && next !== cwd && (await confirmUnsaved(id, 'changeFolder'))) tabs.setGroupCwd(id, next)
  }
  const startWith = (): void => {
    const profile = { ...start!, id: randomUUID().slice(0, 8) }
    tabs.updateGroup(id, { runs: [profile] })
    void runs.action(id, profile.id, 'start')
  }
  void openMenu([
    { label: t('app:groupMenu.newTerminal'), icon: 'terminal', click: () => tabs.create({ groupId: id }) },
    {
      label: t('app:groupMenu.addSubgroup'),
      click: () => {
        const sec = tabs.createSection(id)
        if (sec) send(IPC.menu, { type: 'rename-section', id: sec } satisfies MenuCommand)
      },
    },
    { separator: true },
    ...(info.group.runs.length
      ? ([
          { label: t('app:groupMenu.startAll'), icon: 'play', click: () => runs.action(id, null, 'start') },
          { label: t('app:groupMenu.stopAll'), enabled: running, click: () => runs.action(id, null, 'stop') },
        ] satisfies ClickItem[])
      : start
        ? ([
            {
              label: t('app:groupMenu.startWith', { command: start.command }),
              icon: 'play',
              click: startWith,
            },
          ] satisfies ClickItem[])
        : []),
    {
      label: t('app:groupMenu.runProfiles'),
      click: menuCmd({ type: 'open-project', id, tab: 'settings' }),
    },
    { separator: true },
    {
      label: t('app:groupMenu.times'),
      icon: 'clock',
      click: menuCmd({ type: 'open-project', id, tab: 'calendar' }),
    },
    {
      label: t('app:groupMenu.report'),
      icon: 'chart',
      click: menuCmd({ type: 'open-project', id, tab: 'report' }),
    },
    { separator: true },
    {
      label: t('app:groupMenu.projectSettings'),
      icon: 'sliders',
      click: menuCmd({ type: 'open-project', id, tab: 'settings' }),
    },
    { label: t('shell:tabList.bar.customize'), click: menuCmd({ type: 'customize-bar' }) },
    { label: t('app:groupMenu.rename'), click: menuCmd({ type: 'rename-group', id }) },
    { label: t('app:groupMenu.changeFolder'), click: changeFolder },
    {
      label: t('app:groupMenu.move'),
      submenu: [
        { label: t('app:groupMenu.moveUp'), enabled: idx > 0, click: () => tabs.moveGroup(id, -1) },
        {
          label: t('app:groupMenu.moveDown'),
          enabled: idx < groups.length - 1,
          click: () => tabs.moveGroup(id, 1),
        },
      ],
    },
    { separator: true },
    {
      label: t('app:groupMenu.remove'),
      icon: 'trash',
      submenu: [
        {
          label: t('app:groupMenu.dissolve'),
          enabled: info.tabCount > 0,
          click: async () => {
            if (await confirmUnsaved(id, 'dissolveGroup')) tabs.dissolveGroup(id)
          },
        },
        {
          label: info.tabCount > 0 ? t('app:groupMenu.deleteWithTabs') : t('app:groupMenu.delete'),
          danger: true,
          click: () => closeGroupInteractive(id),
        },
      ],
    },
  ])
}

function showSectionMenu(groupId: string, sectionId: string): void {
  const info = tabs.sectionInfo(groupId, sectionId)
  if (!info) return
  const count = info.group.sections.length
  void openMenu([
    {
      label: t('app:sectionMenu.newTerminal'),
      icon: 'terminal',
      click: () => tabs.create({ groupId, sectionId }),
    },
    { separator: true },
    {
      label: t('app:groupMenu.rename'),
      icon: 'pencil',
      click: menuCmd({ type: 'rename-section', id: sectionId }),
    },
    {
      label: t('app:groupMenu.moveUp'),
      enabled: info.index > 0,
      click: () => tabs.moveSection(groupId, sectionId, -1),
    },
    {
      label: t('app:groupMenu.moveDown'),
      enabled: info.index < count - 1,
      click: () => tabs.moveSection(groupId, sectionId, 1),
    },
    { separator: true },
    { label: t('app:sectionMenu.dissolve'), click: () => tabs.dissolveSection(groupId, sectionId) },
  ])
}

function showTabMenu(id: string): void {
  const current = tabs.tabGroupId(id)
  if (current === undefined) return
  const groups = tabs.groupList()
  const sections = current ? (groups.find((g) => g.id === current)?.sections ?? []) : []
  const currentSection = tabs.tabSection(id)?.sectionId ?? null
  void openMenu([
    { label: t('app:groupMenu.rename'), icon: 'pencil', click: menuCmd({ type: 'rename-tab', id }) },
    { separator: true },
    {
      label: t('app:tabMenu.moveToGroup'),
      icon: 'folder',
      submenu: [
        ...groups.map((g) => ({
          label: g.name,
          checked: g.id === current,
          click: () => tabs.setTabGroup(id, g.id),
        })),
        { separator: true },
        {
          label: t('app:tabMenu.noGroup'),
          checked: current === null,
          click: () => tabs.setTabGroup(id, null),
        },
        { separator: true },
        { label: t('app:tabMenu.newGroupFromTab'), icon: 'plus', click: () => tabs.groupFromTab(id) },
      ],
    },
    {
      label: t('app:tabMenu.moveToSubgroup'),
      submenu: sections.length
        ? [
            ...sections.map((sec) => ({
              label: sec.name,
              checked: sec.id === currentSection,
              click: () => tabs.setTabSection(id, sec.id),
            })),
            { separator: true },
            {
              label: t('app:tabMenu.noSubgroup'),
              checked: currentSection === null,
              click: () => tabs.setTabSection(id, null),
            },
          ]
        : [],
    },
    { separator: true },
    {
      label: t('app:menu.closeTab'),
      icon: 'close',
      // Wie im Menü: außerhalb von macOS gehört Ctrl+W der Shell.
      accelerator: isMac ? 'CmdOrCtrl+W' : 'Ctrl+Shift+W',
      click: () => tabs.close(id),
    },
  ])
}

/** Lizenztexte der enthaltenen Pakete (`scripts/licenses.mjs`); im Dev-Modus der Stand des letzten Builds. */
function openLicenses(): void {
  const file = app.isPackaged
    ? join(process.resourcesPath, 'LICENSES.txt')
    : join(app.getAppPath(), 'out/licenses/LICENSES.txt')
  void shell.openPath(file).then((error) => {
    if (error) console.error('[stellwerk] Lizenzen', error)
  })
}

/** Über stellwerk, Lizenzen und Updates: im App-Menü von macOS, sonst im Menü „Hilfe“. */
function aboutItems(): MenuItemConstructorOptions[] {
  const channel = updateChannel()
  const setUpdates = (patch: { updateChannel?: UpdateChannel; autoUpdate?: boolean }): void => {
    store.update((d) => Object.assign(d, patch))
    updates.changed()
    buildMenu()
  }
  return [
    { label: t('app:menu.about'), click: menuCmd({ type: 'open-about', version: app.getVersion() }) },
    { label: t('app:menu.licenses'), click: openLicenses },
    { label: t('app:update.check'), click: () => void checkForUpdates() },
    {
      label: t('app:update.menu'),
      submenu: [
        {
          label: t('app:update.stable'),
          type: 'radio',
          checked: channel === 'stable',
          click: () => setUpdates({ updateChannel: 'stable' }),
        },
        {
          label: t('app:update.preview'),
          type: 'radio',
          checked: channel === 'preview',
          click: () => setUpdates({ updateChannel: 'preview' }),
        },
        { type: 'separator' },
        {
          label: t('app:update.automatic'),
          type: 'checkbox',
          checked: store.data.autoUpdate,
          click: (item) => setUpdates({ autoUpdate: item.checked }),
        },
      ],
    },
  ]
}

/** Das App-Menü von macOS, ergänzt um Lizenzen und Updates. */
function appMenu(): MenuItemConstructorOptions {
  return {
    label: app.name,
    submenu: [
      ...aboutItems(),
      { type: 'separator' },
      { role: 'services' },
      { type: 'separator' },
      { role: 'hide' },
      { role: 'hideOthers' },
      { role: 'unhide' },
      { type: 'separator' },
      { role: 'quit' },
    ],
  }
}

function buildMenu(): void {
  const isDev = !app.isPackaged
  const template: MenuItemConstructorOptions[] = [
    ...(isMac ? [appMenu()] : []),
    {
      label: t('app:menu.shell'),
      submenu: [
        { label: t('app:menu.newTab'), accelerator: key('T'), click: () => tabs.create() },
        {
          label: t('app:menu.newGroup'),
          accelerator: isMac ? 'Cmd+Shift+T' : 'Ctrl+Shift+G',
          click: () => void createGroupInteractive(),
        },
        { label: t('app:menu.newRemoteGroup'), click: () => void createRemoteGroupInteractive() },
        { label: t('app:menu.newDevContainer'), click: () => void createDevContainerGroupInteractive() },
        {
          label: t('app:menu.closeTab'),
          accelerator: key('W'),
          // Der Renderer entscheidet: in der Editor-Sicht schließt das die Datei, sonst das Terminal.
          click: menuCmd({ type: 'close' }),
        },
        {
          label: t('app:menu.renameTab'),
          accelerator: isMac ? 'Cmd+Shift+R' : 'F2',
          click: menuCmd({ type: 'rename-active' }),
        },
        { type: 'separator' },
        {
          label: t('app:menu.notifications'),
          type: 'checkbox',
          checked: store.data.notifications,
          click: (item) =>
            store.update((d) => {
              d.notifications = item.checked
            }),
        },
        {
          label: t('app:menu.liveLimits'),
          type: 'checkbox',
          checked: store.data.liveLimits,
          click: (item) => {
            store.update((d) => {
              d.liveLimits = item.checked
            })
            void applyLiveLimits(item.checked)
          },
        },
        {
          label: t('app:menu.autoFetch'),
          type: 'checkbox',
          checked: store.data.autoFetch,
          click: (item) => {
            store.update((d) => {
              d.autoFetch = item.checked
            })
            void autoFetch.check()
          },
        },
        {
          label: t('app:menu.groupSync'),
          type: 'checkbox',
          checked: store.data.groupSync,
          click: (item) => {
            store.update((d) => {
              d.groupSync = item.checked
            })
            void applyGroupSync(item.checked)
          },
        },
        {
          label: t('app:menu.timeSummaries'),
          type: 'checkbox',
          checked: store.data.timeSummaries,
          click: (item) => {
            store.update((d) => {
              d.timeSummaries = item.checked
            })
            timeTracker.setSummaries(item.checked)
          },
        },
        { label: t('app:menu.keepTranscripts'), submenu: keepMenu() },
        { type: 'separator' },
        { label: t('app:stats.menu'), click: () => void askStats() },
        { label: t('sync:menu'), click: menuCmd({ type: 'open-sync' }) },
        { label: t('remote:menu.devices'), click: menuCmd({ type: 'open-devices' }) },
        {
          label: t('app:menu.testNotification'),
          click: showTestNotifications,
        },
      ],
    },
    {
      label: t('app:menu.edit'),
      submenu: [
        // Ohne diese Einträge wirken ⌘Z/⌘X unter macOS in Eingabefeldern nicht; der Renderer leitet weiter.
        // Sonst nur angezeigt (`shownOnly`): Ctrl+Z, Ctrl+Y und Ctrl+X gehören im Terminal der Shell, Eingabefelder
        // und Monaco kennen sie von selbst.
        {
          label: t('app:menu.undo'),
          accelerator: 'CmdOrCtrl+Z',
          ...shownOnly,
          click: menuCmd({ type: 'undo' }),
        },
        {
          label: t('app:menu.redo'),
          accelerator: isMac ? 'Cmd+Shift+Z' : 'Ctrl+Y',
          ...shownOnly,
          click: menuCmd({ type: 'redo' }),
        },
        { type: 'separator' },
        {
          label: t('app:menu.cut'),
          accelerator: 'CmdOrCtrl+X',
          ...shownOnly,
          click: menuCmd({ type: 'cut' }),
        },
        { label: t('app:menu.copy'), accelerator: key('C'), click: menuCmd({ type: 'copy' }) },
        { label: t('app:menu.paste'), role: 'paste', accelerator: key('V') },
        { label: t('app:menu.selectAll'), accelerator: key('A'), click: menuCmd({ type: 'select-all' }) },
        { type: 'separator' },
        // Nur angezeigt: ⌘K gehört im Editor Monaco (⌘K ⌘C …), das Terminal fängt es selbst ab.
        {
          label: t('app:menu.clearTerminal'),
          accelerator: key('K'),
          registerAccelerator: false,
          click: menuCmd({ type: 'clear' }),
        },
        // Nur angezeigt: ⌘F gehört im Editor Monaco und der PDF-Ansicht, das Terminal fängt es selbst ab.
        {
          label: t('app:menu.findInTerminal'),
          ...(isMac ? { accelerator: 'Cmd+F', registerAccelerator: false } : {}),
          click: menuCmd({ type: 'find' }),
        },
        // Diktat nur auf macOS (Apples Spracherkennung).
        ...(isMac
          ? [
              {
                label: t('app:menu.dictate'),
                accelerator: 'Cmd+Shift+D',
                click: menuCmd({ type: 'dictate' }),
              },
            ]
          : []),
      ],
    },
    {
      label: t('app:menu.editor'),
      submenu: [
        {
          label: t('app:menu.toggleEditor'),
          accelerator: key('E'),
          click: menuCmd({ type: 'toggle-view' }),
        },
        { type: 'separator' },
        {
          label: t('app:menu.openFile'),
          accelerator: isMac ? 'Cmd+P' : OTHER_KEYS.quickOpen,
          click: menuCmd({ type: 'quick-open' }),
        },
        {
          label: t('app:menu.commandPalette'),
          accelerator: isMac ? 'Cmd+Shift+P' : 'Ctrl+Shift+P',
          click: menuCmd({ type: 'command-palette' }),
        },
        {
          label: t('app:menu.gotoSymbol'),
          accelerator: isMac ? 'Cmd+Shift+O' : 'Ctrl+Shift+O',
          click: menuCmd({ type: 'goto-symbol' }),
        },
        {
          label: t('app:menu.workspaceSymbol'),
          accelerator: isMac ? 'Cmd+O' : 'Ctrl+Alt+Shift+N',
          click: menuCmd({ type: 'workspace-symbol' }),
        },
        // Außerhalb von macOS nur angezeigt: Ctrl+G gehört im Terminal der Shell, Monaco kennt es selbst.
        {
          label: t('app:menu.gotoLine'),
          accelerator: 'Ctrl+G',
          ...shownOnly,
          click: menuCmd({ type: 'goto-line' }),
        },
        {
          label: t('app:menu.goBack'),
          accelerator: isMac ? 'Ctrl+-' : 'Alt+Left',
          click: menuCmd({ type: 'go-back' }),
        },
        {
          label: t('app:menu.goForward'),
          accelerator: isMac ? 'Ctrl+Shift+-' : 'Alt+Right',
          click: menuCmd({ type: 'go-forward' }),
        },
        { type: 'separator' },
        {
          label: t('app:menu.searchProject'),
          accelerator: isMac ? 'Cmd+Shift+F' : 'Ctrl+Shift+F',
          click: menuCmd({ type: 'search' }),
        },
        { label: t('app:menu.save'), accelerator: key('S'), click: menuCmd({ type: 'save' }) },
        {
          label: t('app:menu.saveAll'),
          accelerator: isMac ? 'Cmd+Alt+S' : OTHER_KEYS.saveAll,
          click: menuCmd({ type: 'save-all' }),
        },
        {
          label: t('app:menu.formatDocument'),
          accelerator: 'Shift+Alt+F',
          click: menuCmd({ type: 'format' }),
        },
        {
          label: t('app:menu.sendToClaude'),
          accelerator: isMac ? 'Cmd+Alt+K' : OTHER_KEYS.sendToClaude,
          click: menuCmd({ type: 'send-to-claude' }),
        },
        { type: 'separator' },
        {
          label: t('app:menu.editorSettings'),
          accelerator: 'CmdOrCtrl+,',
          click: menuCmd({ type: 'editor-settings' }),
        },
        {
          label: t('app:menu.projectSettings'),
          click: menuCmd({ type: 'open-project', id: null, tab: 'settings' }),
        },
        { type: 'separator' },
        {
          label: t('app:menu.splitEditor'),
          accelerator: isMac ? 'Cmd+Ctrl+Right' : 'Ctrl+Alt+Right',
          click: menuCmd({ type: 'split-editor' }),
        },
        { label: t('app:menu.togglePanel'), accelerator: key('J'), click: menuCmd({ type: 'toggle-panel' }) },
        { type: 'separator' },
        {
          label: t('app:menu.gitView'),
          accelerator: isMac ? 'Cmd+Shift+G' : OTHER_KEYS.gitView,
          click: menuCmd({ type: 'toggle-git' }),
        },
      ],
    },
    {
      label: t('app:menu.times'),
      submenu: [
        {
          label: t('app:menu.projectTimes'),
          accelerator: isMac ? 'Cmd+Shift+E' : OTHER_KEYS.projectTimes,
          click: menuCmd({ type: 'open-project', id: null }),
        },
        {
          label: t('app:menu.timeTracking'),
          accelerator: isMac ? 'Cmd+Shift+U' : OTHER_KEYS.timeTracking,
          click: menuCmd({ type: 'open-times' }),
        },
      ],
    },
    {
      label: t('plugins:menu.plugins'),
      submenu: [
        ...(plugins?.service.state().commands ?? []).map((c) => ({
          label: `${c.pluginName}: ${c.title}`,
          click: () => void plugins?.runCommand(c.pluginId, c.id, activeGroupId()),
        })),
        ...(plugins?.service.state().commands.length ? [{ type: 'separator' as const }] : []),
        { label: t('plugins:menu.manage'), click: menuCmd({ type: 'open-plugins' }) },
        { label: t('plugins:menu.loadFolder'), click: () => void plugins?.addFolder() },
      ],
    },
    {
      label: t('app:menu.view'),
      submenu: [
        {
          label: t('app:menu.appearance'),
          submenu: (
            [
              ['system', t('app:menu.appearanceSystem')],
              ['light', t('app:menu.appearanceLight')],
              ['dark', t('app:menu.appearanceDark')],
            ] as const
          ).map(([value, label]) => ({
            label,
            type: 'radio' as const,
            checked: store.data.appearance === value,
            click: () => setAppearance(value),
          })),
        },
        {
          label: t('app:menu.language'),
          submenu: [
            {
              label: t('app:menu.languageSystem'),
              type: 'radio' as const,
              checked: store.data.language === 'system',
              click: () => void chooseLanguage('system'),
            },
            { type: 'separator' as const },
            ...availableLanguages().map((l) => ({
              label: languageName(l),
              type: 'radio' as const,
              checked: store.data.language === l,
              click: () => void chooseLanguage(l),
            })),
          ],
        },
        {
          label: t('app:menu.projectBar'),
          submenu: [
            { label: t('shell:tabList.bar.customize'), click: menuCmd({ type: 'customize-bar' }) },
            { type: 'separator' as const },
            ...PROJECT_BAR_LAYOUTS.map((layout) => ({
              label: t(`shell:tabList.bar.${layout}`),
              type: 'radio' as const,
              checked: store.data.projectBar.layout === layout,
              click: () => setProjectBar({ layout }),
            })),
            { type: 'separator' as const },
            {
              label: t('shell:tabList.bar.count'),
              type: 'checkbox' as const,
              checked: store.data.projectBar.count,
              click: () => setProjectBar({ count: !store.data.projectBar.count }),
            },
          ],
        },
        { type: 'separator' },
        {
          label: t('app:menu.fontBigger'),
          accelerator: 'CmdOrCtrl+Plus',
          click: menuCmd({ type: 'font-size', delta: 1 }),
        },
        {
          label: t('app:menu.fontBigger'),
          accelerator: 'CmdOrCtrl+=',
          visible: false,
          click: menuCmd({ type: 'font-size', delta: 1 }),
        },
        {
          label: t('app:menu.fontSmaller'),
          accelerator: 'CmdOrCtrl+-',
          click: menuCmd({ type: 'font-size', delta: -1 }),
        },
        {
          label: t('app:menu.fontReset'),
          accelerator: 'CmdOrCtrl+0',
          click: menuCmd({ type: 'font-size', delta: 0 }),
        },
        { type: 'separator' },
        { role: 'togglefullscreen', label: t('app:menu.fullscreen') },
        ...(isDev ? ([{ role: 'reload' }, { role: 'toggleDevTools' }] as MenuItemConstructorOptions[]) : []),
      ],
    },
    {
      label: t('app:menu.window'),
      submenu: [
        {
          label: t('app:menu.nextTab'),
          accelerator: isMac ? 'Cmd+Shift+]' : 'Ctrl+PageDown',
          click: menuCmd({ type: 'select-next' }),
        },
        {
          label: t('app:menu.prevTab'),
          accelerator: isMac ? 'Cmd+Shift+[' : 'Ctrl+PageUp',
          click: menuCmd({ type: 'select-prev' }),
        },
        {
          label: t('app:menu.nextTab'),
          accelerator: 'Ctrl+Tab',
          visible: false,
          click: menuCmd({ type: 'select-next' }),
        },
        {
          label: t('app:menu.prevTab'),
          accelerator: 'Ctrl+Shift+Tab',
          visible: false,
          click: menuCmd({ type: 'select-prev' }),
        },
        // Nur die Kürzel: welcher Tab welche Nummer hat, zeigt die Seitenleiste.
        ...Array.from({ length: 9 }, (_, i) => ({
          label: t('app:menu.tabN', { n: i + 1 }),
          visible: false,
          accelerator: isMac ? `Cmd+${i + 1}` : `Alt+${i + 1}`,
          click: menuCmd({ type: 'select-index', index: i === 8 ? -1 : i }),
        })),
        { type: 'separator' },
        { role: 'minimize', label: isMac ? t('app:menu.minimizeDock') : t('app:menu.minimize') },
        ...(isMac ? ([{ role: 'zoom', label: t('app:menu.zoom') }] as MenuItemConstructorOptions[]) : []),
        ...(isMac
          ? []
          : ([
              { type: 'separator' },
              { role: 'quit', label: t('app:menu.quit') },
            ] as MenuItemConstructorOptions[])),
      ],
    },
    // Windows und Linux haben kein App-Menü: was dort steht, liegt unter „Hilfe“.
    ...(isMac ? [] : [{ label: t('app:menu.help'), submenu: aboutItems() }]),
  ]
  Menu.setApplicationMenu(Menu.buildFromTemplate(template))
}

function registerIpc(): void {
  registerFileIpc()
  registerGitIpc()
  registerRunIpc()
  ipcMain.handle(IPC.getInitialState, (): InitialState => ({
    app: tabs.state(),
    account: account.account,
    history: tabs.history(),
    look: lookSettings(),
    lookChosen: store.data.lookChosen,
    sidebarWidth: store.data.sidebarWidth,
    home: homedir(),
    notifications: store.data.notifications,
    replay: Object.fromEntries(replay),
  }))
  ipcMain.on(IPC.ptyWrite, (_e, id: string, data: string) => {
    if (typeof id !== 'string' || typeof data !== 'string') return
    if (isRemoteId(id)) remote.service.write(id, data)
    else (isRunId(id) ? runs : tabs).write(id, data)
  })
  ipcMain.on(IPC.ptyResize, (_e, id: string, cols: number, rows: number) => {
    if (typeof id !== 'string') return
    if (isRemoteId(id)) remote.service.resize(id, cols, rows)
    else if (isRunId(id)) runs.resize(id, cols, rows)
    // Eigene Tabs: gilt nicht, solange ein anderes Gerät steuert.
    else remote.localResize(id, cols, rows)
  })
  remote.registerIpc()
  sync.registerIpc()
  // Geschlossener entfernter Tab: gemerkte Ausgabe verwerfen.
  ipcMain.on(
    IPC.remoteClose,
    (_e, id: unknown) => void (typeof id === 'string' && isRemoteId(id) && replay.delete(id)),
  )
  ipcMain.handle(IPC.createTab, (_e, opts?: CreateTabOptions) => tabs.create(opts ?? {}))
  ipcMain.on(IPC.closeTab, (_e, id: string) => tabs.close(id))
  ipcMain.on(IPC.renameTab, (_e, id: string, name: string | null) => tabs.rename(id, name))
  ipcMain.on(IPC.pinLink, (_e, id: unknown, url: unknown, title: unknown) => {
    if (typeof id !== 'string' || typeof url !== 'string' || !isWebUrl(url)) return
    tabs.pin(id, url, typeof title === 'string' && title.trim() ? title.trim() : url)
  })
  ipcMain.on(IPC.unpinLink, (_e, id: unknown, url: unknown) => {
    if (typeof id === 'string' && typeof url === 'string') tabs.unpin(id, url)
  })
  ipcMain.on(IPC.browserOpen, (_e, id: unknown, url: unknown) => {
    if (typeof id === 'string' && typeof url === 'string') browsers.open(id, url)
  })
  ipcMain.on(IPC.browserShow, (_e, id: unknown, b: unknown) => {
    if (typeof id !== 'string') return
    const ok =
      typeof b === 'object' &&
      b !== null &&
      ['x', 'y', 'width', 'height'].every((k) => Number.isFinite((b as Record<string, unknown>)[k]))
    browsers.show(id, ok ? (b as { x: number; y: number; width: number; height: number }) : null)
  })
  ipcMain.on(IPC.browserNavigate, (_e, id: unknown, what: unknown) => {
    if (
      typeof id === 'string' &&
      (what === 'back' || what === 'forward' || what === 'reload' || what === 'external')
    )
      browsers.navigate(id, what)
  })
  ipcMain.on(IPC.setActiveTab, (_e, id: string) => {
    tabs.setActive(id)
    notifier.clearTab(id)
  })
  ipcMain.on(IPC.toastClick, (_e, id: string) => notifier.click(id))
  ipcMain.on(IPC.toastDismiss, (_e, id: string) => notifier.remove(id))
  ipcMain.on(IPC.toastReady, () => notifier.markReady())
  ipcMain.handle(IPC.getLook, () => lookSettings())
  ipcMain.on(IPC.chooseLook, (_e, a: unknown, done: unknown) => {
    if (a !== 'light' && a !== 'dark') return
    setAppearance(a)
    buildMenu()
    if (done === true)
      store.update((d) => {
        d.lookChosen = true
      })
  })
  ipcMain.on(IPC.setProjectBar, (_e, patch: unknown) => {
    if (typeof patch === 'object' && patch !== null) setProjectBar(patch)
  })
  ipcMain.on(IPC.moveTab, (_e, id: string, to: number, groupId: string | null, sectionId: string | null) =>
    tabs.move(id, to, groupId, sectionId),
  )
  ipcMain.on(IPC.toggleSection, (_e, g: string, sec: string) => tabs.toggleSection(g, sec))
  ipcMain.on(IPC.renameSection, (_e, g: string, sec: string, name: string) =>
    tabs.renameSection(g, sec, name),
  )
  ipcMain.on(IPC.sectionMenu, (_e, g: string, sec: string) => showSectionMenu(g, sec))
  ipcMain.on(IPC.dialogShown, (_e, id: number) => dialogs.shown(Number(id)))
  ipcMain.on(IPC.dialogDone, (_e, id: number, value: unknown) => dialogs.done(Number(id), value))
  const picking = (id: unknown): void => {
    if (!dialogs.isPicking(Number(id))) throw new Error('no folder selection')
  }
  /** Ordner listet die Seite, deren Ordner gewählt wird. */
  const browser = (id: unknown): { api: Remote<HostApi>; host: HostRef | null } => {
    picking(id)
    const host = dialogs.pickingHost(Number(id))
    return { api: host ? hosts.api(host) : local, host }
  }
  ipcMain.handle(IPC.browseStart, (_e, id: number) => {
    const { api, host } = browser(id)
    const on = (h: HostRef | null | undefined): boolean => sameHost(h, host)
    const recent = tabs
      .history()
      .filter((h) => on(h.host))
      .map((h) => h.cwd)
    return api.browse.start(
      tabs
        .groupList()
        .filter((g) => on(g.host))
        .map((g) => g.cwd),
      [
        ...tabs
          .state()
          .tabs.filter((x) => on(tabs.tabHost(x.id)))
          .map((x) => x.cwd),
        ...recent,
      ],
    )
  })
  ipcMain.handle(IPC.browseDir, (_e, id: number, path: string, hidden: boolean) =>
    browser(id).api.browse.dir(String(path), hidden === true),
  )
  ipcMain.handle(IPC.browseCreate, (_e, id: number, parent: string, name: string) =>
    browser(id).api.browse.create(String(parent), String(name)),
  )
  ipcMain.handle(IPC.browseNative, (_e, id: number, start: string | null) => {
    if (browser(id).host) return null
    return nativeFolder(t('app:dialog.newGroupFolder'), typeof start === 'string' ? start : undefined)
  })
  ipcMain.on(IPC.createRemoteGroup, () => void createRemoteGroupInteractive())
  ipcMain.on(IPC.createDevContainerGroup, () => void createDevContainerGroupInteractive())
  ipcMain.handle(IPC.hostContainers, async (_e, id: number, target: unknown) => {
    if (!dialogs.isPickingHost(Number(id)) || !isSshTarget(target)) return null
    // Ohne Anmeldung im Terminal: braucht der Server ein Passwort, zuerst ein Projekt direkt auf ihm öffnen.
    const r = await hosts.exec({ kind: 'ssh', host: target }, "docker ps --format '{{.Names}}\t{{.Image}}'", {
      timeoutMs: 15_000,
    })
    return r.code === 0 ? parseContainers(r.stdout) : null
  })
  ipcMain.on(IPC.hostRetry, (_e, raw: unknown) => {
    const host = normalizeHost(raw)
    // Nur Hosts, auf denen schon ein Projekt liegt: der Renderer stößt keine neuen Verbindungen an.
    const groups = host ? tabs.groupList().filter((g) => sameHost(g.host, host)) : []
    if (!host || !groups.length) return
    // Ein Dev Container, der nicht läuft, lässt sich nur über seine Beschreibung wieder hochfahren.
    const dev = groups.find((g) => g.devcontainer)
    if (dev) void reopenDevContainer(dev.id)
    else hosts.retry(host)
  })
  ipcMain.on(IPC.createGroup, () => void createGroupInteractive())
  ipcMain.on(IPC.renameGroup, (_e, id: string, name: string) => tabs.renameGroup(id, name))
  ipcMain.on(IPC.updateGroup, (_e, id: string, patch: GroupPatch) => tabs.updateGroup(id, patch))
  ipcMain.handle(IPC.projectLogo, (_e, groupId: string, path: unknown, fresh?: boolean) => {
    // Auch bei abgeschaltetem Logo: die Einstellungen zeigen, was gefunden würde.
    const g = tabs.groupInfo(groupId)?.group
    if (!g) return null
    const { api, root } = svc(groupId)
    return api.project.logo(root, cleanLogoPath(path), fresh === true)
  })
  ipcMain.handle(IPC.pickProjectLogo, async (_e, groupId: string) => {
    const g = tabs.groupInfo(groupId)?.group
    return g && !g.host ? pickImage(t('app:dialog.projectLogo'), g.cwd) : null
  })
  ipcMain.on(IPC.toggleGroup, (_e, id: string) => tabs.toggleGroup(id))
  ipcMain.on(IPC.moveGroup, (_e, id: string, to: number) => tabs.moveGroupTo(id, to))
  ipcMain.handle(IPC.timeBlocks, (_e, q: TimeQuery) => timeTracker.blocks(q))
  ipcMain.handle(IPC.timeEdit, (_e, id: string, edit: TimeBlockEdit) => timeTracker.edit(id, edit))
  ipcMain.handle(IPC.timeAddManual, (_e, entry: ManualEntryInput) => timeTracker.addManual(entry))
  ipcMain.handle(IPC.timeRemoveManual, (_e, id: string) => timeTracker.removeManual(id))
  ipcMain.handle(IPC.timeExport, (_e, q: TimeExportQuery) => exportTimes(q))
  ipcMain.on(IPC.tabMenu, (_e, id: string) => showTabMenu(id))
  ipcMain.on(IPC.groupMenu, (_e, id: string) => showGroupMenu(id))
  ipcMain.on(IPC.removeHistory, (_e, sid: string) => tabs.removeHistory(sid))
  ipcMain.on(IPC.setSidebarWidth, (_e, w: number) =>
    store.update((d) => {
      d.sidebarWidth = Math.round(Math.min(520, Math.max(180, w)))
    }),
  )
  ipcMain.on(IPC.openExternal, (_e, url: string) => {
    if (/^https?:\/\//.test(url)) void shell.openExternal(url)
  })
}

/** Gespeicherte Fensterposition nur übernehmen, wenn sie auf einem Bildschirm liegt. */
function initialBounds(): Electron.Rectangle | { width: number; height: number } {
  const b = store.data.window
  if (!b) return { width: 1280, height: 820 }
  if (b.x === undefined || b.y === undefined) return { width: b.width, height: b.height }
  const visible = screen.getAllDisplays().some((d) => {
    const a = d.workArea
    return (
      b.x! < a.x + a.width - 100 &&
      b.x! + b.width > a.x + 100 &&
      b.y! >= a.y - 20 &&
      b.y! < a.y + a.height - 100
    )
  })
  return visible ? { x: b.x, y: b.y, width: b.width, height: b.height } : { width: b.width, height: b.height }
}

/** Aussehen ist vorerst fest: Stil IDE, dunkel in Grau wie IntelliJ, hell IntelliJ Light. Nur hell/dunkel ist
 *  wählbar; Stile, Farbschemata und Plugin-Themes bleiben im Code, sind aber nicht auswählbar. */
const LOOK_STYLE = 'app-ide' as const
const LOOK_PALETTE = 'ide' as const

/** Hintergrund vor dem ersten Rendern (sonst blitzt beim Start die falsche Farbe). Werte wie `--bg` in theme.css. */
const windowBackground = (): string =>
  lookGround(LOOK_STYLE, nativeTheme.shouldUseDarkColors ? 'dark' : 'light', LOOK_PALETTE).bg

/** Sprache der Oberfläche: feste Wahl oder die erste Systemsprache mit Texten, sonst Englisch. */
const uiLang = (): string => resolveLang(store.data.language, app.getPreferredSystemLanguages())

const lookSettings = (): LookSettings => ({
  projectBar: store.data.projectBar,
  style: LOOK_STYLE,
  palette: LOOK_PALETTE,
  theme: null,
  // Was gerade gilt, nicht was gespeichert ist: weicht es ab, lädt sich das Fenster neu.
  lang: language(),
})

/** Aus dem Menü: der Wechsel lädt das Fenster neu, Ungespeichertes ginge dabei verloren. */
async function chooseLanguage(choice: LanguageChoice): Promise<void> {
  if (await confirmUnsaved(null, 'close')) setLanguageChoice(choice)
}

/** Sprache wechseln: Main sofort, die Fenster laden sich neu, sobald sie die neue Sprache sehen. */
function setLanguageChoice(choice: LanguageChoice): void {
  store.update((d) => {
    d.language = choice
  })
  setLanguage(uiLang())
  // Plugins bekommen ihre Texte beim Start ihres Prozesses.
  plugins?.service.load()
  plugins?.service.startup()
  buildMenu()
  broadcastLook()
}

function setProjectBar(patch: Partial<ProjectBarSettings>): void {
  store.update((d) => {
    d.projectBar = normalizeProjectBar({ ...d.projectBar, ...patch })
  })
  buildMenu()
  broadcastLook()
}

function broadcastLook(): void {
  const look = lookSettings()
  send(IPC.look, look)
  notifier.send(IPC.look, look)
  win?.setBackgroundColor(windowBackground())
}

function setAppearance(a: Appearance): void {
  nativeTheme.themeSource = a
  store.update((d) => {
    d.appearance = a
  })
}

function createWindow(): void {
  win = new BrowserWindow({
    ...initialBounds(),
    minWidth: 640,
    minHeight: 400,
    show: false,
    backgroundColor: windowBackground(),
    ...(isMac
      ? { titleBarStyle: 'hiddenInset' as const, trafficLightPosition: { x: 14, y: 14 } }
      : // Windows: Menüleiste immer sichtbar. Vieles steht nur im Menü, und verborgen käme man allein über die
        // Alt-Taste heran – die gehört aber dem Terminal (siehe `before-input-event` unten).
        { autoHideMenuBar: process.platform !== 'win32' }),
    // Im Dev-Modus trüge das Fenster unter Windows sonst das Symbol von Electron; installiert kommt es aus der .exe.
    ...(process.platform === 'win32' && !app.isPackaged
      ? { icon: join(app.getAppPath(), 'resources/icon.png') }
      : {}),
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  })

  win.once('ready-to-show', () => win?.show())

  if (process.platform === 'win32') {
    // Ein Tippen auf Alt legte den Fokus auf die Menüleiste: das Terminal bekäme nichts mehr, und Alt wird dort
    // ständig gebraucht (Alt+B/F in der Shell, Alt+Ziffer für Tabs). Die Taste allein kommt deshalb weder bei der
    // Menüleiste noch bei der Seite an; Alt+Taste und alle Kürzel des Menüs gehen weiter.
    win.webContents.on('before-input-event', (e, input) => {
      if (isBareAlt(input)) e.preventDefault()
    })
    // Abmelden oder Herunterfahren: Windows beendet die App ohne `before-quit`, `shutDown()` läuft also nie.
    // Der Store schreibt verzögert – deshalb gleich, und zwar synchron. Nichts hier hält das Herunterfahren auf.
    win.on('query-session-end', () => void store.flush())
    win.on('session-end', () => {
      // Sichert Tabs und Store und beendet die Shells; auf deren Ende wartet niemand mehr.
      void tabs.shutdown().catch(() => undefined)
      void runs.shutdown().catch(() => undefined)
    })
  }

  let boundsTimer: NodeJS.Timeout | null = null
  const saveBounds = (): void => {
    if (boundsTimer) clearTimeout(boundsTimer)
    boundsTimer = setTimeout(() => {
      if (!win || win.isDestroyed() || win.isFullScreen() || win.isMinimized()) return
      const { x, y, width, height } = win.getBounds()
      store.update((d) => {
        d.window = { x, y, width, height }
      })
    }, 500)
  }
  win.on('resize', saveBounds)
  win.on('move', saveBounds)
  // Im Vollbild gibt es keine Fensterknöpfe: der Renderer nimmt dann den Platz dafür weg.
  const sendFullScreen = (): void => {
    if (win && !win.isDestroyed()) win.webContents.send(IPC.fullScreen, win.isFullScreen())
  }
  win.on('enter-full-screen', sendFullScreen)
  win.on('leave-full-screen', sendFullScreen)
  win.webContents.on('did-finish-load', sendFullScreen)
  // Offene Rückfragen nicht hängen lassen, wenn ihr Fenster verschwindet.
  win.webContents.on('did-start-navigation', (e) => {
    if (!e.isMainFrame || e.isSameDocument) return
    dialogs.abort()
    // Neu geladen: der Editor meldet Ungespeichertes von vorn.
    unsavedCounts = {}
  })
  win.webContents.on('render-process-gone', () => dialogs.abort())
  win.on('closed', () => dialogs.abort())

  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })
  // Nie woandershin; neu laden darf die Seite sich (Sprachwechsel).
  win.webContents.on('will-navigate', (e) => {
    if (e.url !== win?.webContents.getURL()) e.preventDefault()
  })

  if (process.env.ELECTRON_RENDERER_URL) void win.loadURL(process.env.ELECTRON_RENDERER_URL)
  else void win.loadFile(join(__dirname, '../renderer/index.html'))

  win.on('close', (e) => {
    if (closeConfirmed || unsavedIn(null) === 0) return
    e.preventDefault()
    void confirmUnsaved(null, 'close').then((ok) => {
      if (!ok) return
      closeConfirmed = true
      win?.close()
    })
  })
  win.on('focus', () => {
    tabs.markActiveSeen()
    if (tabs.activeTabId) notifier.clearTab(tabs.activeTabId)
    void autoFetch.check()
  })
  win.on('closed', () => {
    win = null
    app.quit() // das Toast-Fenster soll die App nicht am Leben halten
  })
}

app.whenReady().then(async () => {
  handlePreviewScheme((id) => {
    const g = tabs.state().groups.find((x) => x.id.toLowerCase() === id)
    return g && !g.host ? g.cwd : null
  })
  setLanguage(uiLang())
  nativeTheme.themeSource = store.data.appearance
  // Im Dev-Modus läuft das Electron-Binary – ohne das hier zeigt das Dock dessen Atom-Icon.
  if (!app.isPackaged && process.platform === 'darwin')
    app.dock?.setIcon(join(app.getAppPath(), 'resources/icon.png'))
  nativeTheme.on('updated', () => win?.setBackgroundColor(windowBackground()))
  registerIpc()
  plugins = initPlugins()
  plugins.service.load()
  buildMenu()
  if (store.data.liveLimits) account.liveFile = liveLimitsFile(profile.claudeData)
  await account.start()
  await timeTracker.start()
  void applyLiveLimits(store.data.liveLimits)
  void applyGroupSync(store.data.groupSync)
  void readTranscriptDays()
  tabs.restore()
  createWindow()
  autoFetch.start()
  void remote.service.start()
  void sync.service.start()
  setTimeout(() => void sendStats(), 60_000).unref()
  setInterval(() => void sendStats(), 86_400_000).unref()
  // Deckel zu: den letzten Stand noch ablegen; beim Aufwachen gleich nachsehen, ob woanders weitergearbeitet wurde.
  powerMonitor.on('suspend', () => void sync.service.flush())
  powerMonitor.on('resume', () => void sync.service.run())
  plugins.service.startup()
  updates.start()
  installDevHooks(() => win, tabs, {
    notify: showTestNotifications,
    toastclick: () => notifier.clickFirst(),
    plugins: menuCmd({ type: 'open-plugins' }),
    fullscreen: () => win?.setFullScreen(!win.isFullScreen()),
    // Anwendungsmenü als Text (Häkchen bei gewählten Einträgen), für Prüfungen ohne Bildschirmaufnahme.
    menu: () => {
      const dump = (items: Electron.MenuItem[], depth: number): string[] =>
        items.flatMap((i) => [
          `${'  '.repeat(depth)}${i.type === 'separator' ? '—' : i.label}${i.checked ? ' ✓' : ''}`,
          ...(i.submenu ? dump(i.submenu.items, depth + 1) : []),
        ])
      console.log(`[stellwerk] menu\n${dump(Menu.getApplicationMenu()?.items ?? [], 0).join('\n')}`)
    },
    stats: () => void askStats(),
    light: () => setAppearance('light'),
    dark: () => setAppearance('dark'),
    winstate: () =>
      console.log('[stellwerk] winstate', {
        fullscreen: win?.isFullScreen(),
        visible: win?.isVisible(),
        focused: win?.isFocused(),
        dockVisible: app.dock?.isVisible(),
        // Eingebettete Websites der Plugins liegen als weitere Ansichten über dem Fenster.
        views: win?.contentView.children.map((v) => v.getBounds()),
      }),
  })
})

let shutdown: 'idle' | 'running' | 'done' = 'idle'
app.on('before-quit', (e) => {
  if (shutdown === 'done') return
  e.preventDefault()
  if (shutdown === 'running') return
  // Vor dem Herunterfahren fragen – danach wären die Terminals schon beendet.
  if (!closeConfirmed && unsavedIn(null) > 0) {
    void confirmUnsaved(null, 'quit').then((ok) => {
      if (!ok) return
      closeConfirmed = true
      app.quit()
    })
    return
  }
  void shutDown().finally(() => app.quit())
})

/** Alles beenden; danach darf die App gehen. */
async function shutDown(): Promise<void> {
  shutdown = 'running'
  // Zuerst: danach sind die Tabs weg, und das andere Gerät soll den letzten Stand bekommen.
  await sync.service.stop()
  updates.stop()
  autoFetch.stop()
  localServices.files.closeWatchers()
  hosts.closeAll()
  dictation.cancel()
  localServices.lsp.stopAll()
  localServices.files.stopCheck()
  debug.closeAll()
  account.stop()
  timeTracker.stop()
  notifier.destroy()
  plugins?.service.stopAll()
  // Erst beenden, wenn alle Shells weg sind: ein später Exit von node-pty während des Node-Abbaus
  // bringt die App mit SIGABRT zum Absturz.
  await Promise.allSettled([tabs.shutdown(), runs.shutdown(), remote.service.stop()])
  shutdown = 'done'
}

// ---------- Updates ----------

function updateChannel(): UpdateChannel {
  return store.data.updateChannel ?? (app.getVersion().includes('-') ? 'preview' : 'stable')
}

/** Über das Menü: sagt immer, was herauskam (die Suche im Hintergrund bleibt still). */
async function checkForUpdates(): Promise<void> {
  const r = await updates.check()
  if (r === 'found') return installUpdate()
  const version = app.getVersion()
  await dialogs.ask({
    kind: r === 'failed' ? 'error' : 'info',
    message: t(`app:update.${r}`, { version }),
    detail: t(`app:update.${r}Detail`, { channel: t(`app:update.${updateChannel()}`) }),
    buttons: [{ id: 'ok', label: t('app:dialog.ok'), role: 'primary' }],
    cancel: 'ok',
  })
}

let installing = false
/** Neue Version jetzt einspielen. Fragt immer: Terminals und laufende Programme enden dabei. */
async function installUpdate(): Promise<void> {
  const { status, version } = updates.get()
  if (status !== 'ready' || installing) return
  installing = true
  try {
    const busy = tabs.state().tabs.filter((x) => x.claude?.status === 'busy').length
    const r = await dialogs.ask({
      kind: busy ? 'warning' : 'question',
      message: t('app:update.install', { version }),
      detail: [busy && t('app:update.busy', { count: busy }), t('app:update.installDetail')]
        .filter(Boolean)
        .join('\n\n'),
      buttons: [
        { id: 'later', label: t('app:update.later') },
        { id: 'now', label: t('app:update.now'), role: 'primary' },
      ],
      cancel: 'later',
      focus: busy ? 'later' : 'now',
    })
    if (r !== 'now' || !(await confirmUnsaved(null, 'quit'))) return
    closeConfirmed = true
    // Erst herunterfahren, dann austauschen: `quitAndInstall` schließt sonst das Fenster vor den Shells.
    await shutDown()
    updates.install()
  } finally {
    installing = false
  }
}

app.on('window-all-closed', () => app.quit())

function showMainWindow(): void {
  if (!win || win.isDestroyed()) return
  if (win.isMinimized()) win.restore()
  win.show()
  win.focus()
}
// Klick aufs Dock-Icon oder ein zweiter Start holt das Hauptfenster immer zurück.
app.on('activate', showMainWindow)
// Der Wert kann sich auch außerhalb von stellwerk ändern (Claude, Editor).
app.on('browser-window-focus', () => void readTranscriptDays())
app.on('second-instance', showMainWindow)
