import { shell, WebContentsView, type BrowserWindow, type WebContents } from 'electron'
import type { BrowserAction, BrowserState } from '@shared/types'

// Eingebauter Browser je Terminal-Tab (⌘-Klick auf einen Link im Terminal, angeheftete Links). Eine
// `WebContentsView` statt eines iframes: viele Seiten verbieten das Einbetten, und ihre Anmeldung gilt dort nicht.
// Sie liegt über dem HTML des Fensters – der Renderer meldet die Fläche und blendet sie aus, sobald etwas darüber
// liegen soll (wie `plugins/urlViews.ts`). Die Seite bekommt weder Preload noch stellwerk-API.

/** Eine gemeinsame, dauerhafte Session: einmal anmelden (z. B. bei claude.ai) reicht für alle Tabs. */
const PARTITION = 'persist:browser'

interface Entry {
  tabId: string
  view: WebContentsView
  error: string | null
  requested: string
}

export const isWebUrl = (url: string): boolean => /^https?:\/\//i.test(url)

export class BrowserViews {
  private entries = new Map<string, Entry>()
  private shown: string | null = null

  constructor(
    private getWin: () => BrowserWindow | null,
    private onState: (s: BrowserState) => void,
  ) {}

  /** Adresse im Browser des Tabs laden (legt ihn bei Bedarf an). */
  open(tabId: string, url: string): void {
    if (!isWebUrl(url)) return
    const e = this.entries.get(tabId) ?? this.create(tabId)
    e.error = null
    e.requested = url
    void e.view.webContents.loadURL(url).catch(() => undefined)
    this.emit(e)
  }

  /** Browser des Tabs an `bounds` zeigen; null = ausblenden. */
  show(tabId: string, bounds: { x: number; y: number; width: number; height: number } | null): void {
    if (!bounds) {
      if (this.shown === tabId) this.hide()
      return
    }
    const e = this.entries.get(tabId)
    const win = this.getWin()
    if (!e || !win) return
    if (this.shown !== tabId) {
      this.hide()
      win.contentView.addChildView(e.view)
      this.shown = tabId
      this.emit(e)
    }
    e.view.setBounds({
      x: Math.round(bounds.x),
      y: Math.round(bounds.y),
      width: Math.max(0, Math.round(bounds.width)),
      height: Math.max(0, Math.round(bounds.height)),
    })
  }

  hide(): void {
    const e = this.shown ? this.entries.get(this.shown) : null
    this.shown = null
    const win = this.getWin()
    if (!e || !win) return
    const focused = e.view.webContents.isFocused()
    win.contentView.removeChildView(e.view)
    if (focused) win.webContents.focus()
  }

  navigate(tabId: string, what: BrowserAction): void {
    const e = this.entries.get(tabId)
    if (!e) return
    const wc = e.view.webContents
    if (what === 'back') wc.navigationHistory.goBack()
    else if (what === 'forward') wc.navigationHistory.goForward()
    else if (what === 'reload') wc.reload()
    else if (isWebUrl(wc.getURL())) void shell.openExternal(wc.getURL())
  }

  /** Browser geschlossener Tabs freigeben. */
  retain(tabIds: Set<string>): void {
    for (const id of [...this.entries.keys()]) if (!tabIds.has(id)) this.drop(id)
  }

  /** Seite mit Tastaturfokus (für Kopieren, Rückgängig …). */
  focused(): WebContents | null {
    const wc = this.shown ? this.entries.get(this.shown)?.view.webContents : null
    return wc?.isFocused() ? wc : null
  }

  private drop(id: string): void {
    const e = this.entries.get(id)
    if (!e) return
    if (this.shown === id) this.hide()
    this.entries.delete(id)
    e.view.webContents.close()
  }

  private create(tabId: string): Entry {
    const view = new WebContentsView({
      webPreferences: { partition: PARTITION, sandbox: true, contextIsolation: true, nodeIntegration: false },
    })
    const e: Entry = { tabId, view, error: null, requested: '' }
    this.entries.set(tabId, e)
    const wc = view.webContents
    // Ohne „Electron“ im User-Agent: manche Anmeldungen lehnen eingebettete Browser sonst ab.
    wc.setUserAgent(wc.getUserAgent().replace(/\s(Electron|stellwerk)\/\S+/g, ''))
    const { session } = wc
    if (session.listenerCount('will-download') === 0) {
      session.setPermissionRequestHandler((_wc, _p, done) => done(false))
      session.setPermissionCheckHandler(() => false)
      session.on('will-download', (ev, item) => {
        ev.preventDefault()
        if (isWebUrl(item.getURL())) void shell.openExternal(item.getURL())
      })
    }
    // Nur Webseiten im Browser; alles andere (mailto:, file:, eigene Schemata) nicht.
    const guard = (ev: { preventDefault(): void; url: string; isMainFrame: boolean }): void => {
      if (ev.isMainFrame && !isWebUrl(ev.url)) ev.preventDefault()
    }
    wc.on('will-navigate', guard)
    wc.on('will-redirect', guard)
    // Neue Fenster (target=_blank) im selben Browser öffnen.
    wc.setWindowOpenHandler(({ url }) => {
      if (isWebUrl(url)) void wc.loadURL(url).catch(() => undefined)
      return { action: 'deny' }
    })
    const changed = (): void => this.emit(e)
    wc.on('did-start-loading', () => {
      e.error = null
      changed()
    })
    wc.on('did-stop-loading', changed)
    wc.on('did-navigate', changed)
    wc.on('did-navigate-in-page', changed)
    wc.on('page-title-updated', changed)
    wc.on('did-fail-load', (_ev, code, text, _url, isMainFrame) => {
      if (!isMainFrame || code === -3) return // -3 = abgebrochen
      e.error = text || String(code)
      changed()
    })
    return e
  }

  private emit(e: Entry): void {
    const wc = e.view.webContents
    if (!wc || wc.isDestroyed()) return
    this.onState({
      tabId: e.tabId,
      url: wc.getURL(),
      requested: e.requested,
      title: wc.getTitle(),
      loading: wc.isLoading(),
      canGoBack: wc.navigationHistory.canGoBack(),
      canGoForward: wc.navigationHistory.canGoForward(),
      error: e.error,
    })
  }
}
