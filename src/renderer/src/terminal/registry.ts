import { Terminal, type ILink, type ILinkProvider, type ITheme } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import { WebglAddon } from '@xterm/addon-webgl'
import { WebLinksAddon } from '@xterm/addon-web-links'
import { INITIAL_PTY_SIZE, LOOK_STYLES } from '@shared/types'
import { isDark, lookStyle, onSchemeChange, onStyleChange, surfaceBackground, themeMode } from '../appearance'
import { findFileLinks } from './fileLinks'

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

/** Terminalfarben aus dem Erscheinungsbild, in allen Stilen gleich; Grund = Fläche des Stils. Ein Plugin-Theme
 *  ersetzt die Farben, die es nennt. */
export const terminalTheme = (dark = isDark()): ITheme => {
  const style = LOOK_STYLES[lookStyle()]
  const bg = surfaceBackground(dark) ?? (dark ? style.bg.dark : style.bg.light)
  const theme = themeMode(dark)
  const own = theme
    ? {
        foreground: theme.colors.text,
        cursor: theme.colors.accent,
        selectionBackground: `${theme.colors.accent}66`,
        ...theme.terminal,
      }
    : {}
  return { ...(dark ? CI_DARK_THEME : CI_LIGHT_THEME), ...own, background: bg, cursorAccent: bg }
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
    e.term.options.minimumContrastRatio = 4.5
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
    minimumContrastRatio: 4.5,
    // OSC-8-Links (z. B. von Claude): ohne eigenen Handler fragt xterm per confirm() und öffnet
    // window.open() ohne URL – das lehnt der WindowOpenHandler als about:blank ab.
    linkHandler: { activate: (_e, uri) => window.stellwerk.openExternal(uri), allowNonHttpProtocols: false },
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
