import { shell, WebContentsView, type BrowserWindow, type WebContents } from 'electron'
import type { PluginViewKey, UrlViewState, ViewBounds } from '@shared/plugins'
import { hostMatches } from './manifest'

// Eingebettete Websites (`type: "url"`). Eine `WebContentsView` statt eines iframes: viele Web-Apps verbieten das
// Einbetten, und ihre Login-Cookies gelten dort nicht. Sie liegt über dem HTML des Fensters – der Renderer meldet die
// Fläche und blendet sie aus, sobald etwas darüber liegen soll. Die Seite bekommt weder Preload noch stellwerk-API.

interface Entry {
  key: PluginViewKey
  groupId: string | null
  view: WebContentsView
  hosts: string[]
  home: string
  error: string | null
}

const pluginId = (key: string): string => key.slice('plugin:'.length).split('/')[0]
const instance = (key: string, groupId: string | null): string => `${key}@${groupId ?? ''}`

export class UrlViews {
  private entries = new Map<string, Entry>()
  private shown: string | null = null
  /** Jüngste Anfrage: Antworten auf ältere (Adresse wird noch ermittelt) zählen nicht mehr. */
  private seq = 0

  constructor(
    private getWin: () => BrowserWindow | null,
    private resolve: (
      key: string,
      groupId: string | null,
    ) => Promise<{ url: string; hosts: string[] } | null>,
    private onState: (s: UrlViewState) => void,
  ) {}

  /** Ansicht an `bounds` zeigen; null = ausblenden. Liefert false, wenn es noch keine Adresse gibt. */
  async show(key: PluginViewKey, groupId: string | null, bounds: ViewBounds | null): Promise<boolean> {
    const id = instance(key, groupId)
    const seq = ++this.seq
    if (!bounds) {
      if (this.shown === id) this.hide()
      return true
    }
    let e = this.entries.get(id)
    if (!e) {
      const target = await this.resolve(key, groupId)
      if (!target) return false
      if (seq !== this.seq) return true
      e = this.entries.get(id) ?? this.create(id, key, groupId, target)
    }
    const win = this.getWin()
    if (!win) return true
    if (this.shown !== id) {
      this.hide()
      win.contentView.addChildView(e.view)
      this.shown = id
      this.emit(e)
    }
    e.view.setBounds({
      x: Math.round(bounds.x),
      y: Math.round(bounds.y),
      width: Math.max(0, Math.round(bounds.width)),
      height: Math.max(0, Math.round(bounds.height)),
    })
    return true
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

  navigate(key: string, groupId: string | null, what: 'back' | 'reload' | 'home' | 'external'): void {
    const e = this.entries.get(instance(key, groupId))
    if (!e) return
    const wc = e.view.webContents
    if (what === 'back') wc.navigationHistory.goBack()
    else if (what === 'reload') wc.reload()
    else if (what === 'home') void wc.loadURL(e.home).catch(() => undefined)
    else openExternal(wc.getURL() || e.home)
  }

  /** Nur Ansichten behalten, die es noch gibt. */
  prune(keep: (key: PluginViewKey, groupId: string | null) => boolean): void {
    for (const [id, e] of this.entries) if (!keep(e.key, e.groupId)) this.drop(id)
  }

  /** Einstellungen des Plugins geändert: Adresse beim nächsten Öffnen neu ermitteln. */
  reset(plugin: string): void {
    for (const [id, e] of this.entries) if (pluginId(e.key) === plugin) this.drop(id)
  }

  /** Eingebettete Seite mit Tastaturfokus (für Kopieren, Rückgängig …). */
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

  private create(
    id: string,
    key: PluginViewKey,
    groupId: string | null,
    target: { url: string; hosts: string[] },
  ): Entry {
    const view = new WebContentsView({
      webPreferences: {
        // Eigene, dauerhafte Session je Plugin: Anmeldung bleibt, Cookies sind von allem anderen getrennt.
        partition: `persist:plugin-${pluginId(key)}`,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
      },
    })
    const e: Entry = { key, groupId, view, hosts: target.hosts, home: target.url, error: null }
    this.entries.set(id, e)
    const wc = view.webContents
    const { session } = wc
    session.setPermissionRequestHandler((_wc, _p, done) => done(false))
    session.setPermissionCheckHandler(() => false)
    if (session.listenerCount('will-download') === 0)
      session.on('will-download', (ev, item) => {
        ev.preventDefault()
        openExternal(item.getURL())
      })
    const allowed = (url: string): boolean => {
      try {
        const u = new URL(url)
        return /^https?:$/.test(u.protocol) && hostMatches(u.hostname, e.hosts)
      } catch {
        return false
      }
    }
    const guard = (ev: { preventDefault(): void; url: string; isMainFrame: boolean }): void => {
      if (!ev.isMainFrame || allowed(ev.url)) return
      ev.preventDefault()
      openExternal(ev.url)
    }
    wc.on('will-navigate', guard)
    wc.on('will-redirect', guard)
    wc.setWindowOpenHandler(({ url }) => {
      if (allowed(url)) void wc.loadURL(url).catch(() => undefined)
      else openExternal(url)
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
      if (!isMainFrame || code === -3) return // -3 = abgebrochen (z. B. von guard)
      e.error = text || String(code)
      changed()
    })
    void wc.loadURL(target.url).catch(() => undefined)
    return e
  }

  private emit(e: Entry): void {
    const wc = e.view.webContents
    if (!wc || wc.isDestroyed()) return
    this.onState({
      key: e.key,
      groupId: e.groupId,
      url: wc.getURL(),
      title: wc.getTitle(),
      loading: wc.isLoading(),
      canGoBack: wc.navigationHistory.canGoBack(),
      error: e.error,
    })
  }
}

function openExternal(url: string): void {
  if (/^https?:\/\//.test(url)) void shell.openExternal(url)
}
