// Tasten im Terminal, die nicht an das Programm gehen sollen (rein, ohne DOM).

/** Was der Handler von einer Taste wissen muss (Teil von `KeyboardEvent`). */
export interface KeyInfo {
  key: string
  ctrlKey: boolean
  shiftKey: boolean
  altKey: boolean
  metaKey: boolean
}

/**
 * Kürzel, die das Menü außerhalb von macOS für Tabs belegt: F2 (umbenennen), Ctrl+Bild↑/↓, Ctrl+(Shift+)Tab, Alt+1…9.
 * xterm schickte sie sonst als Escape-Folge an das Programm und bräche das Ereignis ab – das Menü bekäme sie nie.
 * AltGr (unter Windows Ctrl+Alt) bleibt unberührt: damit tippt man Zeichen.
 */
export function isMenuKey(e: KeyInfo): boolean {
  if (e.metaKey) return false
  if (e.key === 'F2') return !e.ctrlKey && !e.altKey && !e.shiftKey
  if (e.key === 'PageUp' || e.key === 'PageDown') return e.ctrlKey && !e.altKey && !e.shiftKey
  if (e.key === 'Tab') return e.ctrlKey && !e.altKey
  return /^[1-9]$/.test(e.key) && e.altKey && !e.ctrlKey && !e.shiftKey
}

/**
 * Zwischenablage wie in Windows Terminal: Ctrl+V fügt ein, Ctrl+C kopiert – aber nur, wenn etwas markiert ist, sonst
 * bleibt es das Abbruchsignal. Ctrl+Shift+C/V laufen weiter über das Menü.
 */
export function winClipboardKey(e: KeyInfo, hasSelection: boolean): 'copy' | 'paste' | null {
  if (!e.ctrlKey || e.shiftKey || e.altKey || e.metaKey) return null
  const k = e.key.toLowerCase()
  if (k === 'v') return 'paste'
  return k === 'c' && hasSelection ? 'copy' : null
}
