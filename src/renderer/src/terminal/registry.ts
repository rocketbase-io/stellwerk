import { Terminal, type ILink, type ILinkProvider, type ITheme } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import { WebglAddon } from '@xterm/addon-webgl'
import { WebLinksAddon } from '@xterm/addon-web-links'
import { t } from '@shared/i18n'
import { isRemoteId } from '@shared/remote'
import { INITIAL_PTY_SIZE } from '@shared/types'
import { ideScheme, isDark, onSchemeChange, onStyleChange, surfaceBackground, themeMode } from '../appearance'
import { pastePath } from '@shared/shell'
import { IS_WIN, PLATFORM } from '../format'
import { showMenu } from '../menu/store'
import { findFileLinks } from './fileLinks'
import { isMenuKey, winClipboardKey } from '@shared/termKeys'
import { disposeSearch, openSearch } from './search'

// xterm-Instanzen leben außerhalb von React: Tabs werden versteckt, nicht zerstört.

/** Terminalfarben aus dem Erscheinungsbild (Signal- und Grundfarben); den Grund setzt `terminalTheme` je Stil. */
export const CI_DARK_THEME: ITheme = {
  background: '#18203a',
  foreground: '#d9e6f2',
  cursor: '#84d7f7',
  cursorAccent: '#18203a',
  selectionBackground: 'rgba(63, 121, 214, 0.45)',
  black: '#3a4866',
  red: '#ff4b4b',
  green: '#3ee06b',
  yellow: '#ffc531',
  blue: '#6b9bea',
  magenta: '#b48cf0',
  cyan: '#84d7f7',
  white: '#d9e6f2',
  brightBlack: '#7b8aa6',
  brightRed: '#ff7a7a',
  brightGreen: '#7beb97',
  brightYellow: '#ffd76a',
  brightBlue: '#9bbcf2',
  brightMagenta: '#cdb0f6',
  brightCyan: '#b5e8fb',
  brightWhite: '#eef8fd',
}

export const CI_LIGHT_THEME: ITheme = {
  background: '#ffffff',
  foreground: '#131b2d',
  cursor: '#3f79d6',
  cursorAccent: '#ffffff',
  selectionBackground: 'rgba(63, 121, 214, 0.32)',
  black: '#27324a',
  red: '#d92d2d',
  green: '#12924a',
  yellow: '#946000',
  blue: '#2f66c0',
  magenta: '#7d3fc7',
  cyan: '#17739a',
  white: '#46567a',
  brightBlack: '#7b8aa6',
  brightRed: '#b52323',
  brightGreen: '#0d7a3d',
  brightYellow: '#875500',
  brightBlue: '#24529c',
  brightMagenta: '#6431a3',
  brightCyan: '#14678a',
  brightWhite: '#0b1120',
}

/** Terminalfarben des Stils IDE: Konsolenfarben von IntelliJ (New UI, Schemata Dark und Light). */
export const IDE_DARK_THEME: ITheme = {
  background: '#1e1f22',
  foreground: '#bcbec4',
  cursor: '#ced0d6',
  cursorAccent: '#1e1f22',
  selectionBackground: '#214283',
  black: '#000000',
  red: '#f0524f',
  green: '#5c962c',
  yellow: '#a68a0d',
  blue: '#3993d4',
  magenta: '#a771bf',
  cyan: '#00a3a3',
  white: '#808080',
  brightBlack: '#595959',
  brightRed: '#ff4050',
  brightGreen: '#4fc414',
  brightYellow: '#e5bf00',
  brightBlue: '#1fb0ff',
  brightMagenta: '#ed7eed',
  brightCyan: '#00e5e5',
  brightWhite: '#ffffff',
}

export const IDE_LIGHT_THEME: ITheme = {
  background: '#ffffff',
  foreground: '#080808',
  cursor: '#000000',
  cursorAccent: '#ffffff',
  selectionBackground: '#a6d2ff',
  black: '#000000',
  red: '#cd3131',
  green: '#067d17',
  yellow: '#8a6a00',
  blue: '#0451a5',
  magenta: '#871094',
  cyan: '#00627a',
  white: '#6c707e',
  brightBlack: '#818594',
  brightRed: '#db3b4b',
  brightGreen: '#208a3c',
  brightYellow: '#a46704',
  brightBlue: '#3574f0',
  brightMagenta: '#a626a4',
  brightCyan: '#007e8a',
  brightWhite: '#27282e',
}

/** Terminalfarben aus dem Erscheinungsbild (im Stil IDE die von IntelliJ, siehe `ideScheme`); Grund = Fläche des
 *  Stils. Ein Plugin-Theme ersetzt die Farben, die es nennt. */
export const terminalTheme = (dark = isDark()): ITheme => {
  const bg = surfaceBackground(dark)
  const theme = themeMode(dark)
  const own = theme
    ? {
        foreground: theme.colors.text,
        cursor: theme.colors.accent,
        selectionBackground: `${theme.colors.accent}66`,
        ...theme.terminal,
      }
    : {}
  const base = ideScheme(dark)
    ? dark
      ? IDE_DARK_THEME
      : IDE_LIGHT_THEME
    : dark
      ? CI_DARK_THEME
      : CI_LIGHT_THEME
  return { ...base, ...own, background: bg, cursorAccent: bg }
}

export const FONT_FAMILY = '"JetBrains Mono", "SF Mono", Menlo, "Cascadia Mono", Consolas, monospace'
const DEFAULT_FONT_SIZE = 13

interface Entry {
  term: Terminal
  fit: FitAddon
  host: HTMLDivElement
  opened: boolean
  cols: number
  rows: number
  /** Feste Größe statt Einpassen: ein anderes Gerät bestimmt sie (`renderer/remote/`). */
  fixed: { cols: number; rows: number } | null
}

const entries = new Map<string, Entry>()

/**
 * Tabs, in deren Eingabezeile seit dem letzten Absenden etwas getippt wurde (grob: Enter, ⌃C, ⌃U leeren).
 * Ein Diktat beginnt dort in einer neuen Zeile (Soft-Break), in einer leeren Zeile direkt.
 */
const lineDirty = new Set<string>()
function trackInput(id: string, data: string): void {
  if (data === '\r' || data === '\x03' || data === '\x15') lineDirty.delete(id)
  // ESC-Folgen (Cursortasten, Fokus, Antworten auf Terminal-Abfragen) ändern die Zeile nicht – außer Einfügen.
  else if (data.startsWith('\x1b')) {
    if (data.startsWith('\x1b[200~') || data === '\x1b\r') lineDirty.add(id)
  } else if (data === '\x16' || [...data].some((c) => c >= ' ' && c !== '\x7f')) lineDirty.add(id)
}

onSchemeChange((dark) => {
  for (const e of entries.values()) {
    e.term.options.theme = terminalTheme(dark)
    e.term.options.minimumContrastRatio = 4.5
  }
})
onStyleChange(() => {
  for (const e of entries.values()) {
    e.term.options.theme = terminalTheme()
  }
})
let fontSize = Number(localStorage.getItem('stellwerk.fontSize')) || DEFAULT_FONT_SIZE
const fontListeners = new Set<(size: number) => void>()

/** Aktuelle Schriftgröße (gilt auch für den Editor). */
export const getFontSize = (): number => fontSize

export function onFontSize(cb: (size: number) => void): () => void {
  fontListeners.add(cb)
  return () => fontListeners.delete(cb)
}

const isClearKey = (e: KeyboardEvent): boolean =>
  e.key.toLowerCase() === 'k' &&
  !e.altKey &&
  (navigator.platform.startsWith('Mac') ? e.metaKey && !e.ctrlKey && !e.shiftKey : e.ctrlKey && e.shiftKey)

/** ⌘F = Ausgabe durchsuchen. Außerhalb von macOS nur über das Menü: Ctrl+F gehört der Shell, Ctrl+Shift+F der Projektsuche. */
const isFindKey = (e: KeyboardEvent): boolean =>
  navigator.platform.startsWith('Mac') &&
  e.key.toLowerCase() === 'f' &&
  e.metaKey &&
  !e.ctrlKey &&
  !e.altKey &&
  !e.shiftKey

// ---------- Web-Links ----------

/** Öffnet einen Link im eingebauten Browser des Tabs (gesetzt von App). */
let webLinkTarget: ((tabId: string, url: string) => void) | null = null
export function setWebLinkTarget(fn: ((tabId: string, url: string) => void) | null): void {
  webLinkTarget = fn
}

/** Klick = Standardbrowser, ⌘-Klick (sonst Strg) = Browser in stellwerk. */
/**
 * Terminal eines anderen Geräts: Abfragen aus der Ausgabe (Cursor-Position, Geräteart, Farben) beantwortet dort schon
 * das eigene Terminal. Antwortete dieses hier auch, landete die Antwort beim Fernsteuern als Eingabe im Prompt.
 */
function muteQueries(term: Terminal): void {
  const p = term.parser
  const drop = (): boolean => true
  p.registerCsiHandler({ final: 'c' }, drop) // Geräteart
  p.registerCsiHandler({ prefix: '>', final: 'c' }, drop)
  p.registerCsiHandler({ prefix: '=', final: 'c' }, drop)
  p.registerCsiHandler({ final: 'n' }, drop) // Status, Cursor-Position
  p.registerCsiHandler({ prefix: '?', final: 'n' }, drop)
  p.registerCsiHandler({ intermediates: '$', final: 'p' }, drop) // Modus-Abfragen
  p.registerCsiHandler({ prefix: '?', intermediates: '$', final: 'p' }, drop)
  p.registerCsiHandler({ prefix: '?', final: 'u' }, drop) // Tastatur-Protokoll
  p.registerCsiHandler({ prefix: '>', final: 'q' }, drop) // Terminal-Version
  p.registerCsiHandler({ final: 't' }, drop) // Fenstergröße
  p.registerDcsHandler({ intermediates: '$', final: 'q' }, drop)
  p.registerDcsHandler({ intermediates: '+', final: 'q' }, drop)
  // Farben: setzen bleibt, nur Abfragen („?“) fallen weg.
  for (const osc of [4, 10, 11, 12]) p.registerOscHandler(osc, (data) => data.includes('?'))
}

function openWebLink(id: string, e: MouseEvent, uri: string): void {
  hideLinkHint()
  const inApp = IS_MAC_TERM ? e.metaKey : e.ctrlKey
  if (inApp && webLinkTarget && /^https?:\/\//i.test(uri)) webLinkTarget(id, uri)
  else window.stellwerk.openExternal(uri)
}

// ---------- Hinweis beim Darüberfahren ----------

const IS_MAC_TERM = navigator.platform.startsWith('Mac')
let hintEl: HTMLDivElement | null = null

/** Kleiner Hinweis an der Maus, was Klick bzw. ⌘-Klick mit dem Link macht (liegt im Terminal, `xterm-hover`). */
function showLinkHint(term: Terminal, e: MouseEvent, text: string): void {
  const root = term.element
  if (!root) return
  hideLinkHint()
  const el = document.createElement('div')
  el.className = 'xterm-hover term-link-hint'
  el.textContent = text
  el.style.left = `${e.clientX + 12}px`
  el.style.top = `${e.clientY + 16}px`
  root.appendChild(el)
  // Nicht über den Fensterrand hinaus.
  const r = el.getBoundingClientRect()
  if (r.right > window.innerWidth - 8) el.style.left = `${Math.max(8, window.innerWidth - 8 - r.width)}px`
  if (r.bottom > window.innerHeight - 8) el.style.top = `${e.clientY - 10 - r.height}px`
  hintEl = el
}

function hideLinkHint(): void {
  hintEl?.remove()
  hintEl = null
}

const modKey = (): string => (IS_MAC_TERM ? '⌘' : t('shell:shortcut.ctrl'))
const webHint = (): string => t('shell:linkHint.web', { key: modKey() })
const fileHint = (): string => t('shell:linkHint.file', { key: modKey() })

// ---------- Datei:Zeile-Links → Editor ----------

/** Ein Pfad in der Terminal-Ausgabe, den die App im Editor öffnen kann. */
export interface FileLinkTarget {
  /** Prüft (synchron), ob es die Datei im Projekt gibt – liefert sonst null. */
  resolve(tabId: string, path: string): string | null
  open(tabId: string, rel: string, line: number, col: number): void
}

let fileLinks: FileLinkTarget | null = null
export function setFileLinkTarget(t: FileLinkTarget | null): void {
  fileLinks = t
}

function fileLinkProvider(id: string, term: Terminal): ILinkProvider {
  return {
    provideLinks(y, callback) {
      const target = fileLinks
      const line = term.buffer.active.getLine(y - 1)
      if (!target || !line) return callback(undefined)
      const text = line.translateToString(true)
      const links: ILink[] = []
      for (const f of findFileLinks(text)) {
        const rel = target.resolve(id, f.path)
        if (!rel) continue
        links.push({
          range: { start: { x: f.start + 1, y }, end: { x: f.end, y } },
          text: text.slice(f.start, f.end),
          decorations: { pointerCursor: true, underline: true },
          hover: (e) => showLinkHint(term, e, fileHint()),
          leave: hideLinkHint,
          activate: (e) => {
            // Nur mit ⌘ (wie iTerm), damit ein Klick zum Markieren nicht den Editor öffnet.
            if (!(e.metaKey || e.ctrlKey)) return
            hideLinkHint()
            target.open(id, rel, f.line, f.col)
          },
        })
      }
      callback(links.length ? links : undefined)
    },
  }
}

/** Text wie eingefügt in das Terminal schreiben (bracketed paste, falls das Programm es will). */
export function pasteText(id: string, text: string): void {
  const e = entries.get(id)
  if (!e) return window.stellwerk.ptyWrite(id, text)
  e.term.paste(text)
}

/** Ohne bekannte Build-Nummer gilt Windows 10 (22H2): dort bricht xterm Zeilen nicht selbst neu um. */
const UNKNOWN_BUILD = 19045

/** Rechtsklick unter Windows: Kopieren, Einfügen, Alles markieren, Leeren (wie Windows Terminal). */
async function termMenu(id: string, term: Terminal): Promise<void> {
  const what = await showMenu([
    {
      id: 'copy',
      label: t('app:menu.copy'),
      icon: 'copy',
      accelerator: 'Ctrl+C',
      enabled: term.hasSelection(),
    },
    {
      id: 'paste',
      label: t('app:menu.paste'),
      icon: 'paste',
      accelerator: 'Ctrl+V',
      enabled: !term.options.disableStdin,
    },
    { separator: true },
    { id: 'find', label: t('app:menu.findInTerminal') },
    { id: 'all', label: t('app:menu.selectAll') },
    { id: 'clear', label: t('app:menu.clearTerminal') },
  ])
  if (what === 'copy') void navigator.clipboard.writeText(term.getSelection())
  else if (what === 'paste') {
    const text = await navigator.clipboard.readText().catch(() => '')
    if (text) pasteText(id, text)
  } else if (what === 'all') term.selectAll()
  else if (what === 'clear') term.clear()
  else if (what === 'find') return searchTerm(id)
  term.focus()
}

function create(id: string): Entry {
  const term = new Terminal({
    // Wie die Shell starten (bis zum ersten fit), sonst bleibt zsh' `%` stehen.
    cols: INITIAL_PTY_SIZE.cols,
    rows: INITIAL_PTY_SIZE.rows,
    fontFamily: FONT_FAMILY,
    fontSize,
    lineHeight: 1.15,
    cursorBlink: true,
    cursorStyle: 'bar',
    allowProposedApi: true,
    macOptionIsMeta: false, // Option bleibt für @, € usw. auf deutscher Tastatur
    macOptionClickForcesSelection: true,
    scrollback: 10_000,
    theme: terminalTheme(),
    // Im hellen Modus Farben von Programmen (z. B. Claudes dunkles Theme) notfalls nachdunkeln.
    minimumContrastRatio: 4.5,
    // OSC-8-Links (z. B. von Claude): ohne eigenen Handler fragt xterm per confirm() und öffnet
    // window.open() ohne URL – das lehnt der WindowOpenHandler als about:blank ab.
    linkHandler: {
      activate: (e, uri) => openWebLink(id, e, uri),
      hover: (e) => showLinkHint(term, e, webHint()),
      leave: hideLinkHint,
      allowNonHttpProtocols: false,
    },
    // ConPTY bricht Zeilen selbst um: ohne die Angabe rechnet xterm beim Ändern der Größe wie unter Unix, und Zeilen
    // gehen verloren oder stehen doppelt da. Nur für eigene ptys – die Ausgabe eines anderen Geräts kommt von dort.
    ...(IS_WIN && !isRemoteId(id)
      ? {
          windowsPty: {
            backend: 'conpty' as const,
            buildNumber: window.stellwerkEnv?.winBuild || UNKNOWN_BUILD,
          },
        }
      : {}),
  })
  const fit = new FitAddon()
  term.loadAddon(fit)
  term.loadAddon(
    new WebLinksAddon((e, uri) => openWebLink(id, e, uri), {
      hover: (e) => showLinkHint(term, e, webHint()),
      leave: hideLinkHint,
    }),
  )
  if (isRemoteId(id)) muteQueries(term)
  term.onData((data) => {
    window.stellwerk.ptyWrite(id, data)
    trackInput(id, data)
  })
  term.registerLinkProvider(fileLinkProvider(id, term))
  term.attachCustomKeyEventHandler((e) => {
    // ⌘K = Terminal leeren (das Menü registriert das Kürzel nicht, damit Monaco ⌘K-Akkorde bekommt).
    if (isClearKey(e)) {
      if (e.type === 'keydown') term.clear()
      return false
    }
    if (isFindKey(e)) {
      if (e.type === 'keydown') searchTerm(id)
      e.preventDefault()
      return false
    }
    // Außerhalb von macOS: Tab-Kürzel des Menüs durchlassen (ohne `preventDefault`, sonst bekäme Electron sie nicht).
    if (!IS_MAC_TERM && isMenuKey(e)) return false
    if (IS_WIN) {
      const clip = winClipboardKey(e, term.hasSelection())
      // Einfügen übernimmt der Browser: das `paste`-Ereignis landet bei xterm (bracketed paste).
      if (clip === 'paste') return false
      if (clip === 'copy') {
        if (e.type === 'keydown') {
          void navigator.clipboard.writeText(term.getSelection())
          term.clearSelection()
        }
        e.preventDefault()
        return false
      }
    }
    // Shift+Enter = Zeilenumbruch in Claude (ESC + CR, wie iTerm2)
    if (e.key === 'Enter' && e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey) {
      if (e.type === 'keydown') {
        window.stellwerk.ptyWrite(id, '\x1b\r')
        lineDirty.add(id)
      }
      return false
    }
    return true
  })
  const host = document.createElement('div')
  host.className = 'term-host'
  if (IS_WIN)
    host.addEventListener('contextmenu', (e) => {
      // Programme mit Mausunterstützung (vim, htop) bekommen den Rechtsklick selbst; mit Shift kommt das Menü trotzdem.
      if (term.modes.mouseTrackingMode !== 'none' && !e.shiftKey) return
      e.preventDefault()
      void termMenu(id, term)
    })
  const entry: Entry = { term, fit, host, opened: false, cols: 0, rows: 0, fixed: null }
  entries.set(id, entry)
  return entry
}

export function getEntry(id: string): Entry {
  return entries.get(id) ?? create(id)
}

export function writeTo(id: string, data: string): void {
  getEntry(id).term.write(data)
}

// ---------- WebGL ----------

/**
 * Chromium hält je Fenster nur rund 16 WebGL-Kontexte und nimmt beim nächsten dem ältesten seinen weg. Das Terminal
 * fiel dann auf den DOM-Renderer zurück, und der zeichnet Blockzeichen als Schrift: zwischen den Zeilen bleibt die
 * Lücke der Zeilenhöhe stehen (Claudes Logo, Rahmen). Deshalb bekommen nur gezeigte Terminals einen Kontext, die
 * zuletzt gezeigten behalten ihn.
 */
const MAX_WEBGL = 8
/** In der Reihenfolge, in der die Terminals zuletzt gezeigt wurden. */
const webgls = new Map<string, WebglAddon>()
const lostAt = new Map<string, number>()

function dropWebgl(id: string, addon = webgls.get(id)): void {
  if (!addon || webgls.get(id) !== addon) return
  webgls.delete(id)
  // Den Kontext gleich freigeben: sonst zählt er bei Chromium mit, bis der Canvas aufgeräumt ist.
  for (const c of entries.get(id)?.host.querySelectorAll('canvas') ?? [])
    c.getContext('webgl2')?.getExtension('WEBGL_lose_context')?.loseContext()
  try {
    addon.dispose()
  } catch {
    // schon entfernt
  }
}

function giveWebgl(id: string, e: Entry): void {
  const have = webgls.get(id)
  if (have) {
    webgls.delete(id)
    webgls.set(id, have)
    return
  }
  for (const old of [...webgls.keys()]) {
    if (webgls.size < MAX_WEBGL) break
    dropWebgl(old)
  }
  try {
    const webgl = new WebglAddon()
    webgl.onContextLoss(() => {
      if (webgls.get(id) !== webgl) return
      dropWebgl(id, webgl)
      // Ist das Terminal gerade zu sehen, gleich einen neuen holen – höchstens alle 5 s, falls die Grafik ganz streikt.
      const now = Date.now()
      if (now - (lostAt.get(id) ?? 0) < 5000 || !e.host.checkVisibility({ visibilityProperty: true })) return
      lostAt.set(id, now)
      window.setTimeout(() => {
        if (entries.get(id) === e && e.host.checkVisibility({ visibilityProperty: true })) giveWebgl(id, e)
      }, 100)
    })
    e.term.loadAddon(webgl)
    webgls.set(id, webgl)
  } catch {
    // ohne WebGL weiter mit dem DOM-Renderer
  }
}

/**
 * Hängt das Terminal in den Container ein; öffnet es beim ersten Mal. `shown: false` für Terminals, die nur
 * bereitstehen (verdeckte Tabs): sie zeichnen erst mit WebGL, wenn sie gezeigt werden.
 */
export function attach(id: string, container: HTMLElement, shown = true): void {
  const e = getEntry(id)
  if (e.host.parentElement !== container) container.appendChild(e.host)
  if (!e.opened) {
    e.term.open(e.host)
    e.opened = true
  }
  if (shown) giveWebgl(id, e)
}

/** Suchleiste des Terminals öffnen (⌘F, Menü). */
export function searchTerm(id: string): void {
  const e = entries.get(id)
  if (e?.opened) openSearch(id, e.term, e.host)
}

/** Wie `attach`, entfernt aber andere Terminals aus dem Container (Panel zeigt immer nur eines). */
export function attachOnly(id: string, container: HTMLElement): void {
  const host = getEntry(id).host
  for (const child of Array.from(container.children)) if (child !== host) child.remove()
  attach(id, container)
}

export function fitTerm(id: string): void {
  const e = entries.get(id)
  if (!e || !e.opened || e.host.clientWidth === 0 || e.host.clientHeight === 0) return
  if (e.fixed) return applyFixed(e)
  try {
    e.fit.fit()
  } catch {
    return
  }
  if (e.term.cols !== e.cols || e.term.rows !== e.rows) {
    e.cols = e.term.cols
    e.rows = e.term.rows
    window.stellwerk.ptyResize(id, e.cols, e.rows)
  }
}

/**
 * Terminal mit vorgegebener Größe zeigen: passt sie nicht in die Fläche, wird die Schrift kleiner (nie das Raster –
 * sonst stimmte die Ausgabe nicht mehr mit der des Programms überein).
 */
function applyFixed(e: Entry): void {
  const want = e.fixed
  if (!want) return
  try {
    if (e.term.options.fontSize !== fontSize) e.term.options.fontSize = fontSize
    const room = e.fit.proposeDimensions()
    if (room && (room.cols < want.cols || room.rows < want.rows)) {
      const scale = Math.min(room.cols / want.cols, room.rows / want.rows)
      e.term.options.fontSize = Math.max(6, Math.floor(fontSize * scale))
    }
    if (e.term.cols !== want.cols || e.term.rows !== want.rows) e.term.resize(want.cols, want.rows)
  } catch {
    // Terminal noch nicht bereit
  }
}

/** Größe vorgeben (null = wieder selbst einpassen und dem Programm melden). */
export function setFixedSize(id: string, size: { cols: number; rows: number } | null): void {
  const e = entries.get(id)
  if (!e) return
  if (size) {
    e.fixed = size
    if (e.opened) applyFixed(e)
    return
  }
  if (!e.fixed) return
  e.fixed = null
  e.term.options.fontSize = fontSize
  // Größe sicher neu melden, auch wenn sie zufällig gleich geblieben ist.
  e.cols = 0
  e.rows = 0
  fitTerm(id)
}

/** Eingabe sperren (Lesen eines entfernten Terminals). */
export function setReadOnly(id: string, on: boolean): void {
  const e = entries.get(id)
  if (e) e.term.options.disableStdin = on
}

export function focusTerm(id: string): void {
  entries.get(id)?.term.focus()
}

export function disposeTerm(id: string): void {
  const e = entries.get(id)
  if (!e) return
  dropWebgl(id)
  lostAt.delete(id)
  disposeSearch(id)
  e.term.dispose()
  e.host.remove()
  entries.delete(id)
}

// Wie iTerm: Sonderzeichen mit Backslash escapen. Claude Code erkennt eingefügte Bildpfade und hängt sie an.
// Unter Windows wäre `\` der Trenner im Pfad – dort Anführungszeichen (`pastePath`).
export function shellEscape(path: string, platform: string = PLATFORM): string {
  if (platform === 'win32') return pastePath(path, platform)
  return path.replace(/[\s!"#$&'()*;<>?[\\\]^`{|}~]/g, '\\$&')
}

/** Fügt die Pfade hereingezogener Dateien wie einen Paste ein (bracketed paste, falls das Programm es will). */
export function pasteFiles(id: string, files: FileList): boolean {
  const paths = Array.from(files)
    .map((f) => window.stellwerk.pathForFile(f))
    .filter(Boolean)
  const e = entries.get(id)
  if (!e || !paths.length) return false
  e.term.paste(paths.map((p) => shellEscape(p)).join(' ') + ' ')
  e.term.focus()
  return true
}

/**
 * Diktierten Text in die Eingabezeile schreiben, ohne abzusenden. Steht dort schon etwas (Text, angehängtes Bild),
 * kommt er in eine neue Zeile (ESC + CR = Soft-Break in Claude, wie Shift+Enter).
 */
export function insertDictation(id: string, text: string): void {
  const clean = text.replace(/[\r\n]+/g, ' ').trim()
  if (!clean) return
  const write = (): void => {
    window.stellwerk.ptyWrite(id, clean)
    lineDirty.add(id)
    entries.get(id)?.term.focus()
  }
  if (lineDirty.has(id)) {
    window.stellwerk.ptyWrite(id, '\x1b\r')
    // Getrennt schicken: in einem Stück hielte Claude ESC+CR samt Text für eine Einfügung.
    window.setTimeout(write, 40)
  } else write()
}

export function selection(id: string): string {
  return entries.get(id)?.term.getSelection() ?? ''
}

export function selectAll(id: string): void {
  entries.get(id)?.term.selectAll()
}

export function clearTerm(id: string): void {
  entries.get(id)?.term.clear()
}

/** delta 0 = zurücksetzen. Gilt für alle Tabs. */
export function changeFontSize(delta: number): void {
  setFontSize(delta === 0 ? DEFAULT_FONT_SIZE : fontSize + delta)
  localStorage.setItem('stellwerk.fontSize', String(fontSize))
}

/** Nach einer Änderung von außen (Sync) neu aus dem localStorage lesen. */
export function reloadFontSize(): void {
  setFontSize(Number(localStorage.getItem('stellwerk.fontSize')) || DEFAULT_FONT_SIZE)
}

function setFontSize(size: number): void {
  const next = Math.min(28, Math.max(9, size))
  if (next === fontSize) return
  fontSize = next
  for (const [id, e] of entries) {
    e.term.options.fontSize = fontSize
    fitTerm(id)
  }
  for (const cb of fontListeners) cb(fontSize)
}
