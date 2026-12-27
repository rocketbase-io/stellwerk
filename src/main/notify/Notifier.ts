import { app, BrowserWindow, Notification, screen } from 'electron'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { IPC, type Toast, type ToastKind } from '@shared/types'
import { TOAST_CARD_H, TOAST_WIDTH, toastBounds } from './place'
import { isWayland } from './wayland'

const WIDTH = TOAST_WIDTH
const CARD_H = TOAST_CARD_H
const MAX_TOASTS = 4
const LIFETIME: Record<ToastKind, number> = { done: 7000, question: 20000 }

/**
 * Eigene, kleine Toasts rechts im Arbeitsbereich (macOS und Linux oben, Windows unten über der Taskleiste, `place.ts`):
 * grün = fertig, blau = Nachfrage. Klick springt zur Session. Unter Wayland stattdessen Benachrichtigungen des
 * Systems (`wayland.ts`): gleiche Meldungen, gleiche Dauer, Klick ebenso.
 */
export class Notifier {
  private win: BrowserWindow | null = null
  private ready = false
  private toasts: Toast[] = []
  private timers = new Map<string, NodeJS.Timeout>()
  /** Erst beim ersten Gebrauch: vor `app.ready` weiß Electron es noch nicht. */
  private systemMode: boolean | null = null
  private native = new Map<string, Notification>()
  private flashing: BrowserWindow | null = null

  private get system(): boolean {
    return (this.systemMode ??= isWayland() && Notification.isSupported())
  }

  constructor(
    private getMainWin: () => BrowserWindow | null,
    private onActivate: (tabId: string) => void,
  ) {}

  show(
    kind: ToastKind,
    tabId: string,
    title: string,
    detail: string,
    where: string,
    color: string | null = null,
  ): void {
    // Pro Tab nur eine Meldung je Art – die neue ersetzt die alte.
    for (const t of this.toasts.filter((t) => t.tabId === tabId)) this.remove(t.id, false)
    const toast: Toast = { id: randomUUID(), kind, tabId, title, detail, where, color }
    for (const old of [toast, ...this.toasts].slice(MAX_TOASTS)) this.remove(old.id, false)
    this.toasts = [toast, ...this.toasts]
    if (this.system) this.notify(toast)
    this.timers.set(
      toast.id,
      setTimeout(() => this.remove(toast.id), LIFETIME[kind]),
    )
    this.render()
    if (kind === 'question' && process.platform === 'darwin') app.dock?.bounce('informational')
    if (kind === 'question' && process.platform === 'win32') this.flash()
  }

  /** Windows: das Symbol in der Taskleiste blinkt, bis das Fenster den Fokus bekommt (von selbst hört es nicht auf). */
  private flash(): void {
    const main = this.getMainWin()
    if (!main || main.isDestroyed() || main.isFocused() || this.flashing === main) return
    this.flashing = main
    main.flashFrame(true)
    const stop = (): void => {
      main.off('focus', stop)
      main.off('closed', stop)
      if (this.flashing === main) this.flashing = null
      if (!main.isDestroyed()) main.flashFrame(false)
    }
    main.on('focus', stop)
    main.on('closed', stop)
  }

  /** Meldungen eines Tabs entfernen (z. B. wenn der Nutzer ihn öffnet). */
  clearTab(tabId: string, kind?: ToastKind): void {
    const hit = this.toasts.filter((t) => t.tabId === tabId && (!kind || t.kind === kind))
    if (hit.length === 0) return
    if (process.env.STELLWERK_DEV_DIR) console.log('[stellwerk] toast clearTab', tabId, kind)
    for (const t of hit) this.remove(t.id, false)
    this.render()
  }

  click(id: string): void {
    const toast = this.toasts.find((t) => t.id === id)
    if (process.env.STELLWERK_DEV_DIR) console.log('[stellwerk] toast click', id, toast?.tabId)
    if (!toast) return
    this.remove(id)
    const main = this.getMainWin()
    if (main) {
      if (main.isMinimized()) main.restore()
      main.show()
      main.focus()
      if (process.platform === 'darwin') app.focus({ steal: true })
    }
    this.onActivate(toast.tabId)
  }

  /** Für Tests: die oberste Meldung anklicken. */
  clickFirst(): void {
    if (this.toasts[0]) this.click(this.toasts[0].id)
  }

  remove(id: string, render = true): void {
    const timer = this.timers.get(id)
    if (timer) clearTimeout(timer)
    this.timers.delete(id)
    this.toasts = this.toasts.filter((t) => t.id !== id)
    const n = this.native.get(id)
    this.native.delete(id)
    n?.close()
    if (render) this.render()
  }

  /** Nachricht an das Toast-Fenster, falls es existiert. */
  send(channel: string, ...args: unknown[]): void {
    if (this.win && !this.win.isDestroyed()) this.win.webContents.send(channel, ...args)
  }

  markReady(): void {
    this.ready = true
    this.render()
  }

  destroy(): void {
    for (const t of this.timers.values()) clearTimeout(t)
    for (const n of this.native.values()) n.close()
    this.native.clear()
    this.win?.destroy()
    this.win = null
  }

  private ensureWindow(): BrowserWindow {
    if (this.win && !this.win.isDestroyed()) return this.win
    this.ready = false
    const win = new BrowserWindow({
      width: WIDTH,
      height: CARD_H,
      show: false,
      frame: false,
      transparent: true,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      focusable: false,
      skipTaskbar: true,
      hasShadow: false,
      alwaysOnTop: true,
      backgroundColor: '#00000000',
      ...(process.platform === 'darwin' ? { type: 'panel' } : {}),
      webPreferences: {
        preload: join(__dirname, '../preload/index.js'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    })
    win.setAlwaysOnTop(true, 'screen-saver')
    joinAllSpaces(win)
    win.setIgnoreMouseEvents(true)
    if (process.env.ELECTRON_RENDERER_URL) void win.loadURL(`${process.env.ELECTRON_RENDERER_URL}/toast.html`)
    else void win.loadFile(join(__dirname, '../renderer/toast.html'))
    win.on('closed', () => {
      this.win = null
      this.ready = false
    })
    this.win = win
    return win
  }

  /** Benachrichtigung des Systems; die Dauer bestimmt weiter der eigene Timer (`remove` schließt sie). */
  private notify(toast: Toast): void {
    const n = new Notification({
      title: toast.title,
      body: [toast.detail, toast.where].filter(Boolean).join('\n'),
      urgency: toast.kind === 'question' ? 'critical' : 'normal',
      timeoutType: 'never',
    })
    n.on('click', () => this.click(toast.id))
    // Vom Nutzer weggeklickt: nur unsere Liste nachziehen.
    n.on('close', () => this.native.get(toast.id) === n && this.remove(toast.id, false))
    this.native.set(toast.id, n)
    n.show()
  }

  private render(): void {
    if (this.system) return
    if (this.toasts.length === 0) {
      // Nicht verstecken, nur leeren und klick-durchlässig machen: jedes erneute Einblenden lässt macOS
      // zum Space des Fensters springen, falls es dort festhängt – man flog aus dem Vollbild auf den Schreibtisch.
      // Das gilt nur für macOS. Sonst verstecken: ein unsichtbares Fenster auf der obersten Ebene stört
      // Anwendungen im Vollbild (Spiele, Videos), und Spaces gibt es dort nicht.
      if (this.win && !this.win.isDestroyed()) {
        this.win.webContents.send(IPC.toasts, [])
        this.win.setIgnoreMouseEvents(true)
        if (process.platform !== 'darwin') this.win.hide()
      }
      return
    }
    const win = this.ensureWindow()
    if (!this.ready) return // markReady() rendert erneut
    const main = this.getMainWin()
    const display = main ? screen.getDisplayMatching(main.getBounds()) : screen.getPrimaryDisplay()
    const bounds = toastBounds(display.workArea, this.toasts.length)
    win.setBounds(bounds)
    // Windows: liegt das Fenster noch auf einem Bildschirm mit anderer Skalierung, rechnet das erste `setBounds` mit
    // dessen Faktor – Größe oder Lage stimmen dann nicht. Auf dem Zielbildschirm angekommen, stimmt das zweite.
    if (process.platform === 'win32') {
      const now = win.getBounds()
      if (
        now.x !== bounds.x ||
        now.y !== bounds.y ||
        now.width !== bounds.width ||
        now.height !== bounds.height
      )
        win.setBounds(bounds)
    }
    win.webContents.send(IPC.toasts, this.toasts)
    win.setIgnoreMouseEvents(false)
    if (!win.isVisible()) {
      joinAllSpaces(win) // macOS verliert die Einstellung mitunter; sonst holt es den Schreibtisch nach vorne
      win.showInactive()
    }
    if (process.env.STELLWERK_DEV_DIR)
      console.log('[stellwerk] toasts', this.toasts.length, win.getBounds(), win.isVisible())
  }
}

/**
 * Auf allen Spaces sichtbar, auch über Vollbild-Apps. skipTransformProcessType: sonst schaltet Electron die
 * ganze App kurz auf „Hintergrund-App“ um – das versteckt Fenster und Dock und wirft das Hauptfenster aus dem
 * Vollbild (App danach unbedienbar).
 */
function joinAllSpaces(win: BrowserWindow): void {
  win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true })
}

export function formatDuration(ms: number): string {
  const s = Math.round(ms / 1000)
  if (s < 60) return `${s} s`
  const m = Math.floor(s / 60)
  if (m < 60) return `${m} min ${s % 60} s`
  return `${Math.floor(m / 60)} h ${m % 60} min`
}
