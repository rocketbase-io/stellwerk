import { Terminal, type ILink, type ILinkProvider, type ITheme } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import { WebglAddon } from '@xterm/addon-webgl'
import { WebLinksAddon } from '@xterm/addon-web-links'
import { INITIAL_PTY_SIZE } from '@shared/types'
import { isDark, lookStyle, onSchemeChange, onStyleChange, surfaceBackground } from '../appearance'
import { findFileLinks } from './fileLinks'

// xterm-Instanzen leben außerhalb von React: Tabs werden versteckt, nicht zerstört.

export const DARK_THEME: ITheme = {
  background: '#0b0e0c',
  foreground: '#cdd6c9',
  cursor: '#7dff9b',
  cursorAccent: '#0b0e0c',
  selectionBackground: 'rgba(125, 255, 155, 0.22)',
  black: '#1a1f1b',
  red: '#ff6b5e',
  green: '#7dff9b',
  yellow: '#ffc35a',
  blue: '#6cb6ff',
  magenta: '#d58cff',
  cyan: '#5fe0d0',
  white: '#cdd6c9',
  brightBlack: '#56625a',
  brightRed: '#ff8f84',
  brightGreen: '#a8ffbd',
  brightYellow: '#ffd88a',
  brightBlue: '#9ccdff',
  brightMagenta: '#e6b3ff',
  brightCyan: '#94f0e4',
  brightWhite: '#f2f7ef',
}

/** Heller Modus: dunkle Schrift; „white“/„brightWhite“ sind hier dunkel, damit Hervorhebungen lesbar bleiben. */
export const LIGHT_THEME: ITheme = {
  background: '#f8f9f6',
  foreground: '#18211b',
  cursor: '#157a36',
  cursorAccent: '#f8f9f6',
  selectionBackground: 'rgba(30, 150, 70, 0.2)',
  black: '#27322a',
  red: '#c4342a',
  green: '#1b7a37',
  yellow: '#8a5c00',
  blue: '#1d64b8',
  magenta: '#8a3db5',
  cyan: '#0b7a70',
  white: '#435047',
  brightBlack: '#5f6b63',
  brightRed: '#a5291f',
  brightGreen: '#13652c',
  brightYellow: '#734c00',
  brightBlue: '#17519a',
  brightMagenta: '#713196',
  brightCyan: '#08655d',
  brightWhite: '#121a14',
}

/** Neutrale Farben für alle Stile außer Retro (ausgewogen, ohne Grünstich); Hintergrund kommt vom Stil. */
export const NEUTRAL_DARK_THEME: ITheme = {
  background: '#16171d',
  foreground: '#d6d7dc',
  cursor: '#e6e7eb',
  cursorAccent: '#16171d',
  selectionBackground: 'rgba(140, 165, 215, 0.3)',
  black: '#2a2c33',
  red: '#ef6b73',
  green: '#8fd694',
  yellow: '#e8c26a',
  blue: '#6fa8ff',
  magenta: '#c58af9',
  cyan: '#5fd1d6',
  white: '#d6d7dc',
  brightBlack: '#6b6f7a',
  brightRed: '#ff8a91',
  brightGreen: '#a9e6ad',
  brightYellow: '#f3d68c',
  brightBlue: '#96c0ff',
  brightMagenta: '#d9a9ff',
  brightCyan: '#8be3e6',
  brightWhite: '#f4f4f6',
}

export const NEUTRAL_LIGHT_THEME: ITheme = {
  background: '#ffffff',
  foreground: '#1f2328',
  cursor: '#1f2328',
  cursorAccent: '#ffffff',
  selectionBackground: 'rgba(40, 90, 180, 0.18)',
  black: '#2b2f36',
  red: '#c4373f',
  green: '#2f7d3a',
  yellow: '#8a6100',
  blue: '#1f5fbf',
  magenta: '#8a3fb0',
  cyan: '#127a80',
  white: '#4a5059',
  brightBlack: '#6b7280',
  brightRed: '#a52d34',
  brightGreen: '#24672e',
  brightYellow: '#6f4e00',
  brightBlue: '#194e9e',
  brightMagenta: '#722f93',
  brightCyan: '#0d6267',
  brightWhite: '#111418',
}

/** Classic: Signal- und Grundfarben aus dem Erscheinungsbild (Nacht bzw. Weiß als Grund kommt vom Stil). */
export const CLASSIC_DARK_THEME: ITheme = {
  background: '#18203a',
  foreground: '#d9e6f2',
  cursor: '#84d7f7',
  cursorAccent: '#18203a',
  selectionBackground: 'rgba(63, 121, 214, 0.38)',
  black: '#27324a',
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

export const CLASSIC_LIGHT_THEME: ITheme = {
  background: '#ffffff',
  foreground: '#131b2d',
  cursor: '#3f79d6',
  cursorAccent: '#ffffff',
  selectionBackground: 'rgba(63, 121, 214, 0.2)',
  black: '#27324a',
  red: '#d92d2d',
  green: '#12924a',
  yellow: '#a86a00',
  blue: '#2f66c0',
  magenta: '#7d3fc7',
  cyan: '#1b7fa6',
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

/** Terminalfarben je Stil: Retro grün auf eigenem Grund, Classic in CI-Farben, alle anderen neutral auf der Fläche
 *  des Stils. */
export const terminalTheme = (dark = isDark()): ITheme => {
  const bg = surfaceBackground(dark)
  if (!bg) return dark ? DARK_THEME : LIGHT_THEME
  const classic = lookStyle() === 'app-classic'
  const base = classic
    ? dark
      ? CLASSIC_DARK_THEME
      : CLASSIC_LIGHT_THEME
    : dark
      ? NEUTRAL_DARK_THEME
      : NEUTRAL_LIGHT_THEME
  return { ...base, background: bg, cursorAccent: bg }
}

/** Modern wie ein klassisches Terminal mit Block-Cursor, sonst Strich. */
const cursorStyle = (): 'block' | 'bar' => (lookStyle() === 'terminal-modern' ? 'block' : 'bar')

export const FONT_FAMILY = '"JetBrains Mono", "SF Mono", Menlo, monospace'
const DEFAULT_FONT_SIZE = 13

interface Entry {
  term: Terminal
  fit: FitAddon
  host: HTMLDivElement
  opened: boolean
  cols: number
  rows: number
}

const entries = new Map<string, Entry>()

onSchemeChange((dark) => {
  for (const e of entries.values()) {
    e.term.options.theme = terminalTheme(dark)
    e.term.options.minimumContrastRatio = dark ? 1 : 4.5
  }
})
onStyleChange(() => {
  for (const e of entries.values()) {
    e.term.options.theme = terminalTheme()
    e.term.options.cursorStyle = cursorStyle()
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
          activate: (e) => {
            // Nur mit ⌘ (wie iTerm), damit ein Klick zum Markieren nicht den Editor öffnet.
            if (!(e.metaKey || e.ctrlKey)) return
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

function create(id: string): Entry {
  const term = new Terminal({
    // Wie die Shell starten (bis zum ersten fit), sonst bleibt zsh' `%` stehen.
    cols: INITIAL_PTY_SIZE.cols,
    rows: INITIAL_PTY_SIZE.rows,
    fontFamily: FONT_FAMILY,
    fontSize,
    lineHeight: 1.15,
    cursorBlink: true,
    cursorStyle: cursorStyle(),
    allowProposedApi: true,
    macOptionIsMeta: false, // Option bleibt für @, € usw. auf deutscher Tastatur
    macOptionClickForcesSelection: true,
    scrollback: 10_000,
    theme: terminalTheme(),
    // Im hellen Modus Farben von Programmen (z. B. Claudes dunkles Theme) notfalls nachdunkeln.
    minimumContrastRatio: isDark() ? 1 : 4.5,
  })
  const fit = new FitAddon()
  term.loadAddon(fit)
  term.loadAddon(new WebLinksAddon((_e, uri) => window.stellwerk.openExternal(uri)))
  term.onData((data) => window.stellwerk.ptyWrite(id, data))
  term.registerLinkProvider(fileLinkProvider(id, term))
  term.attachCustomKeyEventHandler((e) => {
    // ⌘K = Terminal leeren (das Menü registriert das Kürzel nicht, damit Monaco ⌘K-Akkorde bekommt).
    if (isClearKey(e)) {
      if (e.type === 'keydown') term.clear()
      return false
    }
    // Shift+Enter = Zeilenumbruch in Claude (ESC + CR, wie iTerm2)
    if (e.key === 'Enter' && e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey) {
      if (e.type === 'keydown') window.stellwerk.ptyWrite(id, '\x1b\r')
      return false
    }
    return true
  })
  const host = document.createElement('div')
  host.className = 'term-host'
  const entry: Entry = { term, fit, host, opened: false, cols: 0, rows: 0 }
  entries.set(id, entry)
  return entry
}

export function getEntry(id: string): Entry {
  return entries.get(id) ?? create(id)
}

export function writeTo(id: string, data: string): void {
  getEntry(id).term.write(data)
}

/** Hängt das Terminal in den Container ein; öffnet es beim ersten Mal. */
export function attach(id: string, container: HTMLElement): void {
  const e = getEntry(id)
  if (e.host.parentElement !== container) container.appendChild(e.host)
  if (!e.opened) {
    e.term.open(e.host)
    e.opened = true
    try {
      const webgl = new WebglAddon()
      webgl.onContextLoss(() => webgl.dispose())
      e.term.loadAddon(webgl)
    } catch {
      // ohne WebGL weiter mit dem DOM-Renderer
    }
  }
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

export function focusTerm(id: string): void {
  entries.get(id)?.term.focus()
}

export function disposeTerm(id: string): void {
  const e = entries.get(id)
  if (!e) return
  e.term.dispose()
  e.host.remove()
  entries.delete(id)
}

// Wie iTerm: Sonderzeichen mit Backslash escapen. Claude Code erkennt eingefügte Bildpfade und hängt sie an.
function shellEscape(path: string): string {
  return path.replace(/[\s!"#$&'()*;<>?[\\\]^`{|}~]/g, '\\$&')
}

/** Fügt die Pfade hereingezogener Dateien wie einen Paste ein (bracketed paste, falls das Programm es will). */
export function pasteFiles(id: string, files: FileList): boolean {
  const paths = Array.from(files)
    .map((f) => window.stellwerk.pathForFile(f))
    .filter(Boolean)
  const e = entries.get(id)
  if (!e || !paths.length) return false
  e.term.paste(paths.map(shellEscape).join(' ') + ' ')
  e.term.focus()
  return true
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
  fontSize = delta === 0 ? DEFAULT_FONT_SIZE : Math.min(28, Math.max(9, fontSize + delta))
  localStorage.setItem('stellwerk.fontSize', String(fontSize))
  for (const [id, e] of entries) {
    e.term.options.fontSize = fontSize
    fitTerm(id)
  }
  for (const cb of fontListeners) cb(fontSize)
}
