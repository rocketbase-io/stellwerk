import { t } from '@shared/i18n'
import type { MenuItem } from '@shared/menu'
import { IS_MAC } from '../format'
import { showMenu } from '../menu/store'
import { editorCommand, type EditorCommand } from './commands'
import type { monaco } from './monaco'

/** Was nicht Monaco kann, sondern die Editor-Sicht der Gruppe. */
const COMMANDS: Record<string, EditorCommand> = {
  search: 'search',
  palette: 'command-palette',
  format: 'format',
  claude: 'send-to-claude',
}

/**
 * Kontextmenü im Editor, aufgebaut wie in IntelliJ: Häufiges offen, der Rest nach Thema in Untermenüs. Einträge sind
 * Monaco-Aktionen (`id` = Aktion); was hier gerade nicht geht, ist grau statt weg – so bleibt alles an seinem Platz.
 */
function items(ed: monaco.editor.ICodeEditor): MenuItem[] {
  const can = (id: string): boolean => ed.getAction(id)?.isSupported() ?? false
  const act = (id: string, key: Parameters<typeof label>[0], accelerator?: string): MenuItem => ({
    id,
    label: label(key),
    accelerator,
    enabled: can(id),
  })
  const selected = !ed.getSelection()?.isEmpty()
  const readOnly = ed.getRawOptions().readOnly === true
  return [
    { ...act('editor.action.quickFix', 'quickFix', 'Alt+Enter'), icon: 'bulb' } as MenuItem,
    { separator: true },
    { id: 'cut', label: label('cut'), icon: 'cut', accelerator: 'CmdOrCtrl+X', enabled: !readOnly },
    { id: 'copy', label: label('copy'), icon: 'copy', accelerator: 'CmdOrCtrl+C' },
    { id: 'paste', label: label('paste'), icon: 'paste', accelerator: 'CmdOrCtrl+V', enabled: !readOnly },
    { separator: true },
    {
      id: 'goto',
      label: label('goto'),
      icon: 'goto',
      submenu: [
        act('editor.action.revealDefinition', 'definition', 'F12'),
        act('editor.action.goToTypeDefinition', 'typeDefinition'),
        act('editor.action.goToImplementation', 'implementation', 'CmdOrCtrl+F12'),
        act('editor.action.goToReferences', 'references', 'Shift+F12'),
        act('editor.action.peekDefinition', 'peek', 'Alt+F12'),
        { separator: true },
        act('stellwerk.callHierarchy', 'callHierarchy', 'Ctrl+Alt+H'),
        act('stellwerk.typeHierarchy', 'typeHierarchy', IS_MAC ? 'Ctrl+H' : 'Alt+Shift+H'),
        { separator: true },
        act('editor.action.quickOutline', 'symbol', 'Shift+CmdOrCtrl+O'),
        act('editor.action.gotoLine', 'line', 'Ctrl+G'),
      ],
    },
    { id: 'search', label: label('search'), icon: 'search', accelerator: 'Shift+CmdOrCtrl+F' },
    { separator: true },
    { ...act('editor.action.rename', 'rename', 'Shift+F6'), icon: 'pencil' } as MenuItem,
    {
      id: 'code',
      label: label('code'),
      submenu: [
        act('editor.action.refactor', 'refactor', 'Ctrl+Shift+R'),
        act('editor.action.sourceAction', 'sourceAction'),
        act('editor.action.organizeImports', 'organizeImports', 'Ctrl+Alt+O'),
        act('editor.action.changeAll', 'changeAll', 'CmdOrCtrl+F2'),
        act('editor.action.commentLine', 'comment', 'CmdOrCtrl+/'),
        { separator: true },
        { id: 'format', label: label('format'), accelerator: 'Shift+Alt+F', enabled: !readOnly },
      ],
    },
    {
      id: 'git',
      label: 'Git',
      icon: 'branch',
      submenu: [
        act('stellwerk.git.diff', 'gitDiff'),
        act('stellwerk.git.stage', 'gitStage'),
        { separator: true },
        act('stellwerk.git.annotate', 'gitAnnotate'),
        act('stellwerk.git.history', 'gitHistory'),
        act('stellwerk.git.compareBranch', 'gitCompare'),
        { separator: true },
        act('stellwerk.git.rollbackLines', 'gitRollbackLines', 'Alt+CmdOrCtrl+Z'),
        { ...act('stellwerk.git.rollbackFile', 'gitRollbackFile'), danger: true } as MenuItem,
      ],
    },
    { separator: true },
    {
      id: 'claude',
      label: label(selected ? 'claudeSelection' : 'claudeFile'),
      icon: 'claude',
      accelerator: IS_MAC ? 'Alt+Cmd+K' : 'Ctrl+Shift+M',
    },
    { id: 'palette', label: label('palette'), icon: 'palette', accelerator: 'Shift+CmdOrCtrl+P' },
  ]
}

type Key =
  | 'quickFix'
  | 'cut'
  | 'copy'
  | 'paste'
  | 'goto'
  | 'definition'
  | 'typeDefinition'
  | 'implementation'
  | 'references'
  | 'peek'
  | 'callHierarchy'
  | 'typeHierarchy'
  | 'symbol'
  | 'line'
  | 'search'
  | 'rename'
  | 'code'
  | 'refactor'
  | 'sourceAction'
  | 'organizeImports'
  | 'changeAll'
  | 'comment'
  | 'format'
  | 'gitDiff'
  | 'gitStage'
  | 'gitAnnotate'
  | 'gitHistory'
  | 'gitCompare'
  | 'gitRollbackLines'
  | 'gitRollbackFile'
  | 'claudeSelection'
  | 'claudeFile'
  | 'palette'
  | 'selectAll'
const label = (key: Key): string => t(`editor:menu.${key}`)

const CLIPBOARD: Record<string, string> = {
  cut: 'editor.action.clipboardCutAction',
  copy: 'editor.action.clipboardCopyAction',
  paste: 'editor.action.clipboardPasteAction',
}

/** Rechtsklick im Editor der Editor-Sicht. `groupId` erst beim Klick lesen: der Editor wechselt die Gruppe nicht, aber die Datei. */
export function attachEditorMenu(ed: monaco.editor.ICodeEditor, groupId: () => string): monaco.IDisposable {
  return ed.onContextMenu((e) => {
    e.event.preventDefault()
    if (!ed.getModel()) return
    const at = { x: e.event.browserEvent.clientX, y: e.event.browserEvent.clientY }
    void showMenu(items(ed), at).then((id) => {
      if (!id) return
      if (COMMANDS[id]) return editorCommand(groupId(), COMMANDS[id])
      ed.focus()
      if (CLIPBOARD[id]) ed.trigger('menu', CLIPBOARD[id], null)
      else void ed.getAction(id)?.run()
    })
  })
}

/** Schreibgeschützter Vergleich (Git-Sicht): nur Kopieren und Auswählen. */
export function attachReadOnlyMenu(ed: monaco.editor.ICodeEditor): monaco.IDisposable {
  return ed.onContextMenu((e) => {
    e.event.preventDefault()
    const at = { x: e.event.browserEvent.clientX, y: e.event.browserEvent.clientY }
    void showMenu(
      [
        { id: 'copy', label: label('copy'), icon: 'copy', accelerator: 'CmdOrCtrl+C' },
        { id: 'all', label: label('selectAll'), accelerator: 'CmdOrCtrl+A' },
      ],
      at,
    ).then((id) => {
      ed.focus()
      if (id === 'copy') ed.trigger('menu', CLIPBOARD.copy, null)
      else if (id === 'all') ed.trigger('menu', 'editor.action.selectAll', null)
    })
  })
}
