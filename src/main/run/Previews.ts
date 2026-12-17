import { mkdir, readdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { session, shell, WebContentsView, type BrowserWindow, type Session, type WebContents } from 'electron'
import type { ViewBounds } from '@shared/plugins'
import { normalizeUrl, runId, type PreviewState } from '@shared/run'
import { collect, type ConsoleEntry, type NetworkEntry } from './report'

// Vorschau der Oberfläche eines gestarteten Projekts: eine echte Chromium-Seite neben Chromes DevTools, beide als
// `WebContentsView` über dem Fenster (wie `plugins/urlViews.ts`). Die Seite bekommt weder Preload noch stellwerk-API.
// Fehler sammeln Konsole und `webRequest` – nicht das DevTools-Protokoll, das sich mit offenen DevTools ausschließt.

interface Entry {
  groupId: string
  profileId: string
  view: WebContentsView
  tools: WebContentsView | null
  error: string | null
  console: ConsoleEntry[]
  network: NetworkEntry[]
  retry: NodeJS.Timeout | null
  retries: number
}

const RETRY_MS = 1500
const MAX_RETRIES = 60
const KEEP_SHOTS = 20
const LOCAL = /^(localhost|127(\.\d+){3}|\[::1\]|.+\.localhost)$/i

export class Previews {
  private entries = new Map<string, Entry>()
  private shown: string | null = null
  private sessions = new WeakSet<Session>()

  constructor(
    private getWin: () => BrowserWindow | null,
    /** Ordner für Bildschirmfotos. */
    private shotDir: string,
    private onState: (s: PreviewState) => void,
  ) {}

  /** Vorschau an `bounds` zeigen (null = ausblenden), DevTools an `tools` (null = zu). */
  show(
    groupId: string,
    profileId: string,
    url: string,
    bounds: ViewBounds | null,
    tools: ViewBounds | null,
  ): void {
    const id = runId(groupId, profileId)
    if (!bounds) {
      if (this.shown === id) this.hide()
      return
    }
    const win = this.getWin()
    const home = normalizeUrl(url)
    if (!win || !home) return
    const e = this.entries.get(id) ?? this.create(id, groupId, profileId, home)
    if (this.shown !== id) {
      this.hide()
      win.contentView.addChildView(e.view)
      if (e.tools) win.contentView.addChildView(e.tools)
      this.shown = id
      this.emit(e)
    }
    e.view.setBounds(round(bounds))
    if (tools) {
      const view = e.tools ?? this.openTools(e, win)
      view.setBounds(round(tools))
    }
  }

  /** DevTools schließen (Ausblenden lässt sie offen). */
  closeTools(groupId: string, profileId: string): void {
    const e = this.entries.get(runId(groupId, profileId))
    if (!e?.tools) return
    const { tools } = e
    e.tools = null
    e.view.webContents.closeDevTools()
    this.getWin()?.contentView.removeChildView(tools)
    tools.webContents.close()
  }

  private openTools(e: Entry, win: BrowserWindow): WebContentsView {
    const tools = new WebContentsView()
    e.tools = tools
    win.contentView.addChildView(tools)
    e.view.webContents.setDevToolsWebContents(tools.webContents)
    e.view.webContents.openDevTools({ mode: 'detach', activate: false })
    return tools
  }

  hide(): void {
    const e = this.shown ? this.entries.get(this.shown) : null
    this.shown = null
    const win = this.getWin()
    if (!e || !win) return
    const views = [e.view, ...(e.tools ? [e.tools] : [])]
    const focused = views.some((v) => v.webContents.isFocused())
    for (const v of views) win.contentView.removeChildView(v)
    if (focused) win.webContents.focus()
  }

  navigate(groupId: string, profileId: string, what: string): void {
    const e = this.entries.get(runId(groupId, profileId))
    if (!e) return
    const wc = e.view.webContents
    if (what === 'back') wc.navigationHistory.goBack()
    else if (what === 'forward') wc.navigationHistory.goForward()
    else if (what === 'reload') this.reload(e)
    else if (what === 'external') openExternal(wc.getURL())
    else {
      const url = normalizeUrl(what)
      if (url) this.load(e, url)
    }
  }

  /** Nach einem Fehlschlag merkt sich Chromium keine Seite – dann die Adresse neu laden. */
  private reload(e: Entry): void {
    e.retries = 0
    e.view.webContents.reloadIgnoringCache()
  }

  private load(e: Entry, url: string): void {
    e.retries = 0
    void e.view.webContents.loadURL(url).catch(() => undefined)
  }

  problems(
    groupId: string,
    profileId: string,
  ): { url: string; console: ConsoleEntry[]; network: NetworkEntry[] } | null {
    const e = this.entries.get(runId(groupId, profileId))
    return e ? { url: e.view.webContents.getURL(), console: e.console, network: e.network } : null
  }

  /** Bild der Seite als PNG; liefert den Pfad. */
  async screenshot(groupId: string, profileId: string): Promise<string | null> {
    const e = this.entries.get(runId(groupId, profileId))
    const image = await e?.view.webContents.capturePage()
    if (!image || image.isEmpty()) return null
    await mkdir(this.shotDir, { recursive: true })
    const old = (await readdir(this.shotDir)).filter((f) => f.endsWith('.png')).sort()
    for (const f of old.slice(0, Math.max(0, old.length - KEEP_SHOTS + 1)))
      await rm(join(this.shotDir, f), { force: true })
    const path = join(this.shotDir, `${new Date().toISOString().replace(/[:.]/g, '-')}.png`)
    await writeFile(path, image.toPNG())
    return path
  }

  /** Nur Vorschauen behalten, deren Profil es noch gibt. */
  prune(keep: (groupId: string, profileId: string) => boolean): void {
    for (const [id, e] of this.entries) if (!keep(e.groupId, e.profileId)) this.drop(id)
  }

  /** Seite oder DevTools mit Tastaturfokus (für Kopieren, Rückgängig …). */
  focused(): WebContents | null {
    const e = this.shown ? this.entries.get(this.shown) : null
    return [e?.view.webContents, e?.tools?.webContents].find((wc) => wc?.isFocused()) ?? null
  }

  private drop(id: string): void {
    const e = this.entries.get(id)
    if (!e) return
    if (this.shown === id) this.hide()
    if (e.retry) clearTimeout(e.retry)
    this.closeTools(e.groupId, e.profileId)
    this.entries.delete(id)
    e.view.webContents.close()
  }

  private create(id: string, groupId: string, profileId: string, url: string): Entry {
    // Je Projekt eigene Cookies: auf localhost teilten sich sonst alle Projekte eine Anmeldung.
    const ses = session.fromPartition(`persist:preview-${groupId}`)
    this.prepare(ses)
    const view = new WebContentsView({
      webPreferences: { session: ses, sandbox: true, contextIsolation: true, nodeIntegration: false },
    })
    view.setBackgroundColor('#ffffff')
    const e: Entry = {
      groupId,
      profileId,
      view,
      tools: null,
      error: null,
      console: [],
      network: [],
      retry: null,
      retries: 0,
    }
    this.entries.set(id, e)
    const wc = view.webContents
    const changed = (): void => this.emit(e)
    wc.on('did-start-navigation', (ev) => {
      if (!ev.isMainFrame || ev.isSameDocument) return
      e.console = []
      e.network = []
      e.error = null
      changed()
    })
    for (const name of [
      'did-start-loading',
      'did-stop-loading',
      'did-navigate',
      'did-navigate-in-page',
    ] as const)
      wc.on(name as 'did-stop-loading', changed)
    wc.on('did-navigate', () => {
      e.retries = 0
    })
    wc.on('page-title-updated', changed)
    wc.on('did-fail-load', (_ev, code, text, failed, isMainFrame) => {
      if (!isMainFrame || code === -3) return // -3 = abgebrochen
      e.error = text || String(code)
      changed()
      // Server startet noch oder gerade neu (-102 = Verbindung abgelehnt): von selbst wieder versuchen.
      if (code !== -102 || e.retries >= MAX_RETRIES) return
      if (e.retry) clearTimeout(e.retry)
      e.retry = setTimeout(() => {
        if (wc.isDestroyed() || !e.error) return
        e.retries++
        void wc.loadURL(failed).catch(() => undefined)
      }, RETRY_MS)
    })
    wc.on('console-message', (ev) => {
      if ((ev.level !== 'error' && ev.level !== 'warning') || /Electron Security Warning/.test(ev.message))
        return
      collect<ConsoleEntry>(e.console, {
        level: ev.level,
        message: ev.message,
        source: ev.sourceId ? `${ev.sourceId}:${ev.lineNumber}` : '',
      })
      changed()
    })
    const web = (u: string): boolean => /^https?:\/\//.test(u)
    wc.on('will-navigate', (ev) => {
      if (!web(ev.url)) ev.preventDefault()
    })
    // Neue Fenster der App bleiben in der Vorschau, fremde Seiten gehen in den Browser.
    wc.setWindowOpenHandler(({ url: to }) => {
      if (web(to) && LOCAL.test(new URL(to).hostname)) this.load(e, to)
      else openExternal(to)
      return { action: 'deny' }
    })
    // Selbst ausgestelltes Zertifikat eines lokalen Dev-Servers.
    wc.on('certificate-error', (ev, u, _err, _cert, done) => {
      if (!LOCAL.test(new URL(u).hostname)) return done(false)
      ev.preventDefault()
      done(true)
    })
    this.load(e, url)
    return e
  }

  /** Einmal je Projekt: Rechte und fehlgeschlagene Anfragen. */
  private prepare(ses: Session): void {
    if (this.sessions.has(ses)) return
    this.sessions.add(ses)
    const allowed = (p: string): boolean => p === 'clipboard-sanitized-write'
    ses.setPermissionRequestHandler((_wc, p, done) => done(allowed(p)))
    ses.setPermissionCheckHandler((_wc, p) => allowed(p))
    const note = (id: number | undefined, method: string, url: string, result: string): void => {
      if (/\/favicon\.ico$/.test(url)) return
      const e = [...this.entries.values()].find((x) => x.view.webContents.id === id)
      if (!e) return
      collect<NetworkEntry>(e.network, { method, url, result })
      this.emit(e)
    }
    ses.webRequest.onCompleted((d) => {
      if (d.statusCode >= 400) note(d.webContentsId, d.method, d.url, String(d.statusCode))
    })
    ses.webRequest.onErrorOccurred((d) => {
      // Abgebrochene Anfragen (Seite gewechselt, Suche beim Tippen) sind kein Fehler.
      if (d.error !== 'net::ERR_ABORTED') note(d.webContentsId, d.method, d.url, d.error)
    })
  }

  private emit(e: Entry): void {
    const wc = e.view.webContents
    if (!wc || wc.isDestroyed()) return
    this.onState({
      groupId: e.groupId,
      profileId: e.profileId,
      url: wc.getURL(),
      title: wc.getTitle(),
      loading: wc.isLoading(),
      canGoBack: wc.navigationHistory.canGoBack(),
      canGoForward: wc.navigationHistory.canGoForward(),
      error: e.error,
      problems: e.console.filter((c) => c.level === 'error').length + e.network.length,
    })
  }
}

const round = (b: ViewBounds): ViewBounds => ({
  x: Math.round(b.x),
  y: Math.round(b.y),
  width: Math.max(0, Math.round(b.width)),
  height: Math.max(0, Math.round(b.height)),
})

function openExternal(url: string): void {
  if (/^https?:\/\//.test(url)) void shell.openExternal(url)
}
