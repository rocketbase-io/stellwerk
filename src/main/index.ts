import { app, BrowserWindow, ipcMain, Menu, shell, screen, type MenuItemConstructorOptions } from 'electron'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { Store } from './store'
import { TabManager } from './TabManager'
import { AccountWatcher } from './claude/account'
import { installStatusLine, liveLimitsFile, uninstallStatusLine } from './claude/statusline'
import { installDevHooks } from './devHooks'
import { Notifier, formatDuration } from './notify/Notifier'
import { folderName } from '@shared/names'
import { IPC, type CreateTabOptions, type InitialState, type MenuCommand } from '@shared/types'

app.setName('pitstop')

let win: BrowserWindow | null = null
const store = new Store(join(app.getPath('userData'), 'state.json'))

const send = (channel: string, ...args: unknown[]): void => {
  if (win && !win.isDestroyed()) win.webContents.send(channel, ...args)
}

// Letzte Ausgabe je Tab, damit der Renderer nach (Neu-)Laden den Bildschirm wiederherstellen kann.
const REPLAY_MAX = 256 * 1024
const replay = new Map<string, string>()

const notifier = new Notifier(
  () => win,
  (tabId) => tabs.setActive(tabId),
)

const tabs = new TabManager(store, {
  onState: (s) => {
    const ids = new Set(s.tabs.map((t) => t.id))
    for (const id of replay.keys()) if (!ids.has(id)) replay.delete(id)
    // Nachfrage erledigt → blauen Toast wegnehmen; Dock-Badge = wartende Sessions
    let waiting = 0
    for (const t of s.tabs) {
      const asks = t.claude?.status === 'waiting' || t.claude?.status === 'blocked'
      if (asks) waiting += 1
      else notifier.clearTab(t.id, 'question')
    }
    app.setBadgeCount(waiting)
    send(IPC.appState, s)
  },
  onClaudeEvent: (e) => {
    if (win?.isFocused() && tabs.activeTabId === e.tabId) return true
    if (store.data.notifications) {
      const detail =
        e.kind === 'done'
          ? `Fertig nach ${formatDuration(e.busyMs)}`
          : e.waitingFor === 'permission prompt'
            ? 'Braucht deine Freigabe'
            : e.waitingFor
              ? `Wartet: ${e.waitingFor}`
              : 'Wartet auf deine Antwort'
      const where = [folderName(e.cwd, homedir()), e.branch && `⎇ ${e.branch}`].filter(Boolean).join('  ')
      notifier.show(e.kind, e.tabId, e.name, detail, where)
    }
    return false
  },
  onHistory: (h) => send(IPC.history, h),
  onPtyData: (id, data) => {
    const next = (replay.get(id) ?? '') + data
    replay.set(id, next.length > REPLAY_MAX ? next.slice(next.length - REPLAY_MAX) : next)
    send(IPC.ptyData, id, data)
  },
})

const account = new AccountWatcher((a) => send(IPC.account, a))

/** Eigene Statusline in Claudes Einstellungen ein- oder austragen (liefert Limits nach jeder Antwort). */
async function applyLiveLimits(on: boolean): Promise<void> {
  const dir = app.getPath('userData')
  try {
    if (on) await installStatusLine(dir)
    else await uninstallStatusLine(dir)
    account.liveFile = on ? liveLimitsFile(dir) : null
  } catch (e) {
    console.error('[pitstop] Statusline einrichten fehlgeschlagen', e)
  }
  await account.check()
}

const isMac = process.platform === 'darwin'
/** Kürzel: macOS `Cmd+X`, Windows/Linux `Ctrl+Shift+X` – Ctrl+C/Ctrl+W gehören dort der Shell. */
const key = (k: string): string => (isMac ? `Cmd+${k}` : `Ctrl+Shift+${k}`)

function menuCmd(cmd: MenuCommand): () => void {
  return () => send(IPC.menu, cmd)
}

function showTestNotifications(): void {
  const id = tabs.activeTabId
  if (!id) return
  notifier.show('done', id, 'Beispiel-Session', 'Fertig nach 2 min 14 s', '~  ⎇ main')
  setTimeout(
    () =>
      notifier.show(
        'question',
        `${id}-test`,
        'Andere Session',
        'Braucht deine Freigabe',
        'projekt  ⎇ feature',
      ),
    400,
  )
}

function buildMenu(): void {
  const isDev = !app.isPackaged
  const template: MenuItemConstructorOptions[] = [
    ...(isMac ? ([{ role: 'appMenu' }] as MenuItemConstructorOptions[]) : []),
    {
      label: 'Shell',
      submenu: [
        { label: 'Neuer Tab', accelerator: key('T'), click: () => tabs.create() },
        {
          label: 'Tab schließen',
          accelerator: key('W'),
          click: () => tabs.activeTabId && tabs.close(tabs.activeTabId),
        },
        {
          label: 'Tab umbenennen',
          accelerator: isMac ? 'Cmd+Shift+R' : 'F2',
          click: menuCmd({ type: 'rename-active' }),
        },
        { type: 'separator' },
        {
          label: 'Benachrichtigungen',
          type: 'checkbox',
          checked: store.data.notifications,
          click: (item) =>
            store.update((d) => {
              d.notifications = item.checked
            }),
        },
        {
          label: 'Limits live mitlesen (Claude-Statusline)',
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
          label: 'Benachrichtigung testen',
          click: showTestNotifications,
        },
      ],
    },
    {
      label: 'Bearbeiten',
      submenu: [
        { label: 'Kopieren', accelerator: key('C'), click: menuCmd({ type: 'copy' }) },
        { label: 'Einsetzen', role: 'paste', accelerator: key('V') },
        { label: 'Alles auswählen', accelerator: key('A'), click: menuCmd({ type: 'select-all' }) },
        { type: 'separator' },
        { label: 'Terminal leeren', accelerator: key('K'), click: menuCmd({ type: 'clear' }) },
      ],
    },
    {
      label: 'Darstellung',
      submenu: [
        {
          label: 'Schrift größer',
          accelerator: 'CmdOrCtrl+Plus',
          click: menuCmd({ type: 'font-size', delta: 1 }),
        },
        {
          label: 'Schrift größer',
          accelerator: 'CmdOrCtrl+=',
          visible: false,
          click: menuCmd({ type: 'font-size', delta: 1 }),
        },
        {
          label: 'Schrift kleiner',
          accelerator: 'CmdOrCtrl+-',
          click: menuCmd({ type: 'font-size', delta: -1 }),
        },
        {
          label: 'Originalgröße',
          accelerator: 'CmdOrCtrl+0',
          click: menuCmd({ type: 'font-size', delta: 0 }),
        },
        { type: 'separator' },
        { role: 'togglefullscreen', label: 'Vollbild' },
        ...(isDev ? ([{ role: 'reload' }, { role: 'toggleDevTools' }] as MenuItemConstructorOptions[]) : []),
      ],
    },
    {
      label: 'Fenster',
      submenu: [
        {
          label: 'Nächster Tab',
          accelerator: isMac ? 'Cmd+Shift+]' : 'Ctrl+PageDown',
          click: menuCmd({ type: 'select-next' }),
        },
        {
          label: 'Vorheriger Tab',
          accelerator: isMac ? 'Cmd+Shift+[' : 'Ctrl+PageUp',
          click: menuCmd({ type: 'select-prev' }),
        },
        {
          label: 'Nächster Tab',
          accelerator: 'Ctrl+Tab',
          visible: false,
          click: menuCmd({ type: 'select-next' }),
        },
        {
          label: 'Vorheriger Tab',
          accelerator: 'Ctrl+Shift+Tab',
          visible: false,
          click: menuCmd({ type: 'select-prev' }),
        },
        { type: 'separator' },
        ...Array.from({ length: 9 }, (_, i) => ({
          label: `Tab ${i + 1}`,
          accelerator: isMac ? `Cmd+${i + 1}` : `Alt+${i + 1}`,
          click: menuCmd({ type: 'select-index', index: i === 8 ? -1 : i }),
        })),
        { type: 'separator' },
        { role: 'minimize', label: isMac ? 'Im Dock ablegen' : 'Minimieren' },
        ...(isMac ? ([{ role: 'zoom', label: 'Zoomen' }] as MenuItemConstructorOptions[]) : []),
        ...(isMac
          ? []
          : ([{ type: 'separator' }, { role: 'quit', label: 'Beenden' }] as MenuItemConstructorOptions[])),
      ],
    },
  ]
  Menu.setApplicationMenu(Menu.buildFromTemplate(template))
}

function registerIpc(): void {
  ipcMain.handle(IPC.getInitialState, (): InitialState => ({
    app: tabs.state(),
    account: account.account,
    history: tabs.history(),
    sidebarWidth: store.data.sidebarWidth,
    home: homedir(),
    notifications: store.data.notifications,
    replay: Object.fromEntries(replay),
  }))
  ipcMain.on(IPC.ptyWrite, (_e, id: string, data: string) => tabs.write(id, data))
  ipcMain.on(IPC.ptyResize, (_e, id: string, cols: number, rows: number) => tabs.resize(id, cols, rows))
  ipcMain.handle(IPC.createTab, (_e, opts?: CreateTabOptions) => tabs.create(opts ?? {}))
  ipcMain.on(IPC.closeTab, (_e, id: string) => tabs.close(id))
  ipcMain.on(IPC.renameTab, (_e, id: string, name: string | null) => tabs.rename(id, name))
  ipcMain.on(IPC.setActiveTab, (_e, id: string) => {
    tabs.setActive(id)
    notifier.clearTab(id)
  })
  ipcMain.on(IPC.toastClick, (_e, id: string) => notifier.click(id))
  ipcMain.on(IPC.toastDismiss, (_e, id: string) => notifier.remove(id))
  ipcMain.on(IPC.toastReady, () => notifier.markReady())
  ipcMain.on(IPC.moveTab, (_e, id: string, to: number) => tabs.move(id, to))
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

function createWindow(): void {
  win = new BrowserWindow({
    ...initialBounds(),
    minWidth: 640,
    minHeight: 400,
    show: false,
    backgroundColor: '#0b0e0c',
    ...(isMac
      ? { titleBarStyle: 'hiddenInset' as const, trafficLightPosition: { x: 14, y: 14 } }
      : { autoHideMenuBar: true }),
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  })

  win.once('ready-to-show', () => win?.show())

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

  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })
  win.webContents.on('will-navigate', (e) => e.preventDefault())

  if (process.env.ELECTRON_RENDERER_URL) void win.loadURL(process.env.ELECTRON_RENDERER_URL)
  else void win.loadFile(join(__dirname, '../renderer/index.html'))

  win.on('focus', () => {
    tabs.markActiveSeen()
    if (tabs.activeTabId) notifier.clearTab(tabs.activeTabId)
  })
  win.on('closed', () => {
    win = null
    app.quit() // das Toast-Fenster soll die App nicht am Leben halten
  })
}

app.whenReady().then(async () => {
  registerIpc()
  buildMenu()
  if (store.data.liveLimits) account.liveFile = liveLimitsFile(app.getPath('userData'))
  await account.start()
  void applyLiveLimits(store.data.liveLimits)
  tabs.restore()
  createWindow()
  installDevHooks(() => win, tabs, {
    notify: showTestNotifications,
    toastclick: () => notifier.clickFirst(),
    fullscreen: () => win?.setFullScreen(!win.isFullScreen()),
    winstate: () =>
      console.log('[pitstop] winstate', {
        fullscreen: win?.isFullScreen(),
        visible: win?.isVisible(),
        focused: win?.isFocused(),
        dockVisible: app.dock?.isVisible(),
      }),
  })
})

app.on('before-quit', () => {
  account.stop()
  tabs.shutdown()
  notifier.destroy()
})

app.on('window-all-closed', () => app.quit())

// Klick aufs Dock-Icon holt das Hauptfenster immer zurück.
app.on('activate', () => {
  if (!win || win.isDestroyed()) return
  if (win.isMinimized()) win.restore()
  win.show()
  win.focus()
})
