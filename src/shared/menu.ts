// Kontextmenüs der App: Einträge aus Main und Renderer, gezeigt von `renderer/menu/MenuHost.tsx`.

/** Symbole (Zeichnungen in `renderer/menu/icons.tsx`). Nur Einträge, an denen man sich orientiert, bekommen eins. */
export type MenuIcon =
  | 'terminal'
  | 'folder'
  | 'layers'
  | 'pencil'
  | 'play'
  | 'stop'
  | 'sliders'
  | 'clock'
  | 'chart'
  | 'gear'
  | 'sort'
  | 'trash'
  | 'copy'
  | 'cut'
  | 'paste'
  | 'plus'
  | 'split'
  | 'branch'
  | 'claude'
  | 'search'
  | 'goto'
  | 'bulb'
  | 'external'
  | 'close'
  | 'pin'
  | 'tag'
  | 'download'
  | 'upload'
  | 'undo'
  | 'refresh'
  | 'palette'
  | 'image'
  | 'warning'
  | 'more'
  | 'eye'
  | 'expand'
  | 'collapse'

export interface MenuAction {
  id: string
  label: string
  icon?: MenuIcon
  /** Wie in Electron (`CmdOrCtrl+W`) – nur angezeigt, nicht angemeldet. */
  accelerator?: string
  enabled?: boolean
  /** Häkchen (Umschalter, Auswahl). */
  checked?: boolean
  /** Löscht oder verwirft etwas. */
  danger?: boolean
  /** Erklärung beim Überfahren. */
  hint?: string
  /** Untermenü; `id` des Eintrags selbst wird dann nie gewählt. */
  submenu?: MenuItem[]
}
export type MenuItem = MenuAction | { separator: true }

const isSeparator = (x: MenuItem): x is { separator: true } => 'separator' in x

/**
 * Räumt auf, was bedingte Einträge hinterlassen: Trennlinien am Rand oder doppelt, leere Untermenüs. Ein Untermenü, in
 * dem nichts wählbar ist, wird grau.
 */
export function tidyMenu(items: readonly MenuItem[]): MenuItem[] {
  const out: MenuItem[] = []
  for (const it of items) {
    if (isSeparator(it)) {
      if (out.length && !isSeparator(out[out.length - 1])) out.push(it)
      continue
    }
    if (!it.submenu) {
      out.push(it)
      continue
    }
    const submenu = tidyMenu(it.submenu)
    if (!submenu.length) continue
    const usable = submenu.some((x) => !isSeparator(x) && x.enabled !== false)
    out.push({ ...it, submenu, enabled: it.enabled !== false && usable })
  }
  if (out.length && isSeparator(out[out.length - 1])) out.pop()
  return out
}

const SYMBOLS: Record<string, string> = {
  cmdorctrl: '⌘',
  cmd: '⌘',
  command: '⌘',
  ctrl: '⌃',
  control: '⌃',
  alt: '⌥',
  option: '⌥',
  shift: '⇧',
  enter: '↩',
  backspace: '⌫',
  delete: '⌦',
  escape: 'esc',
}
/** Reihenfolge der Zusatztasten wie in macOS. */
const ORDER = ['⌃', '⌥', '⇧', '⌘']

/** `CmdOrCtrl+Shift+F` → `⇧⌘F`; außerhalb von macOS bleibt es ausgeschrieben. */
export function acceleratorLabel(a: string, mac: boolean): string {
  const parts = a.split('+')
  if (!mac) return parts.map((p) => (/^cmdorctrl$/i.test(p) ? 'Ctrl' : p)).join('+')
  const key = parts.pop() ?? ''
  const mods = parts.map((p) => SYMBOLS[p.toLowerCase()] ?? p)
  mods.sort((x, y) => ORDER.indexOf(x) - ORDER.indexOf(y))
  return mods.join('') + (SYMBOLS[key.toLowerCase()] ?? key)
}
