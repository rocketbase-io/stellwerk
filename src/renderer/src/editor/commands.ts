// Befehle aus Menü/Kopfzeile an die Editor-Sicht einer Gruppe.
export type EditorCommand =
  | 'save'
  | 'save-all'
  | 'close'
  | 'quick-open'
  | 'search'
  | 'toggle-panel'
  | 'focus'
  | 'select-all'
  | 'next-tab'
  | 'prev-tab'
  | 'command-palette'
  | 'goto-symbol'
  | 'workspace-symbol'
  | 'goto-line'
  | 'go-back'
  | 'go-forward'
  | 'format'
  | 'send-to-claude'
  | 'settings'
  | 'split'
  | 'undo'
  | 'redo'

const handlers = new Map<string, (cmd: EditorCommand) => void>()
/** Befehl für eine Sicht, die gerade erst eingeblendet wird (z. B. ⌘P aus der Terminal-Sicht). */
const pending = new Map<string, EditorCommand>()

export function registerEditor(groupId: string, fn: (cmd: EditorCommand) => void): () => void {
  handlers.set(groupId, fn)
  const cmd = pending.get(groupId)
  if (cmd) {
    pending.delete(groupId)
    requestAnimationFrame(() => fn(cmd))
  }
  return () => {
    if (handlers.get(groupId) === fn) handlers.delete(groupId)
  }
}

export function editorCommand(groupId: string, cmd: EditorCommand): void {
  const fn = handlers.get(groupId)
  if (fn) fn(cmd)
  else pending.set(groupId, cmd)
}
