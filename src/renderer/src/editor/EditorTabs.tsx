import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { baseName, dirName } from './tree'
import { fileIcon } from './icons'
import {
  currentPath,
  moveFile,
  openRight,
  pinFile,
  revealInTree,
  setActive,
  toggleDiff,
  type GroupEditor,
} from './state'
import { SessionDot, type SessionEdit } from './sessions'
import { IS_MAC } from '../format'
import { joinPath } from '@shared/paths'
import { showMenu } from '../menu/store'

export const DRAG = 'application/x-stellwerk-file'

interface Props {
  g: GroupEditor
  /** Schließen mit Rückfrage bei ungespeicherten Änderungen (mehrere nacheinander). */
  onClose(paths: string[]): void
  conflicts: Map<string, string[]>
  sessions: Map<string, SessionEdit>
}

export function EditorTabs({ g, onClose, conflicts, sessions }: Props): React.JSX.Element {
  const { t } = useTranslation('editor')
  const [dropAt, setDropAt] = useState<number | null>(null)
  // Gleiche Dateinamen in verschiedenen Ordnern: Ordner dazuschreiben.
  const names = new Map<string, number>()
  for (const f of g.open) names.set(baseName(f.path), (names.get(baseName(f.path)) ?? 0) + 1)
  const current = currentPath(g)
  const beside = g.right && (g.focus === 'right' ? g.active : g.right)
  const active = g.open.find((f) => f.path === current)
  const canDiff = active && ((g.marks[active.path] && g.marks[active.path] !== 'D') || active.diff === 'head')

  const menu = async (path: string, i: number): Promise<void> => {
    const others = g.open.filter((f) => f.path !== path).map((f) => f.path)
    const right = g.open.slice(i + 1).map((f) => f.path)
    const saved = g.open.filter((f) => !g.dirty.includes(f.path)).map((f) => f.path)
    const choice = await showMenu([
      {
        id: 'close',
        label: t('tabs.menu.close'),
        icon: 'close',
        accelerator: IS_MAC ? 'Cmd+W' : 'Ctrl+Shift+W',
      },
      {
        id: 'close-more',
        label: t('tabs.menu.closeMore'),
        submenu: [
          { id: 'others', label: t('tabs.menu.closeOthers'), enabled: others.length > 0 },
          { id: 'right', label: t('tabs.menu.closeRight'), enabled: right.length > 0 },
          { id: 'saved', label: t('tabs.menu.closeSaved'), enabled: saved.length > 0 },
          { separator: true },
          { id: 'all', label: t('tabs.menu.closeAll') },
        ],
      },
      { separator: true },
      { id: 'split', label: t('tabs.menu.openRight'), icon: 'split' },
      { separator: true },
      {
        id: 'copy-path',
        label: t('tabs.menu.copyPathGroup'),
        icon: 'copy',
        submenu: [
          { id: 'rel', label: t('tabs.menu.pathRelative') },
          { id: 'abs', label: t('tabs.menu.pathAbsolute') },
        ],
      },
      {
        id: 'open-in',
        label: t('tabs.menu.openIn'),
        icon: 'external',
        submenu: [
          { id: 'tree', label: t('tabs.menu.inTree') },
          { id: 'finder', label: IS_MAC ? t('tabs.menu.inFinder') : t('tabs.menu.inFolder') },
        ],
      },
    ])
    switch (choice) {
      case 'close':
        return onClose([path])
      case 'others':
        return onClose(others)
      case 'right':
        return onClose(right)
      case 'saved':
        return onClose(saved)
      case 'all':
        return onClose(g.open.map((f) => f.path))
      case 'split':
        return openRight(g.groupId, path)
      case 'rel':
        return void navigator.clipboard.writeText(path)
      case 'abs':
        return void navigator.clipboard.writeText(joinPath(g.root, path))
      case 'tree':
        return revealInTree(g.groupId, path)
      case 'finder':
        return window.stellwerk.revealFile(g.groupId, path)
    }
  }

  return (
    <div className="editor-tabs-row">
      <div className="editor-tabs" onDragLeave={() => setDropAt(null)}>
        {g.open.map((f, i) => {
          const dirty = g.dirty.includes(f.path)
          const saved = g.justSaved.includes(f.path) && !dirty
          const icon = fileIcon(f.path)
          const dup = (names.get(baseName(f.path)) ?? 0) > 1
          const mark = g.marks[f.path]
          const conflict = conflicts.get(f.path)
          const session = sessions.get(f.path)
          const problem = g.diskChanged.includes(f.path) || f.path in g.saveError
          return (
            <div
              key={f.path}
              className={[
                'editor-tab',
                f.path === current ? 'active' : f.path === beside ? 'beside' : '',
                f.preview ? 'preview' : '',
                dirty ? 'dirty' : '',
                saved ? 'saved' : '',
                mark ? `mark-${mark}` : '',
                dropAt === i ? 'drop-before' : '',
              ].join(' ')}
              title={[
                f.path,
                session && t('tabs.lastChangedBy', { name: session.name }),
                conflict && t('tabs.alsoChangedBy', { names: conflict.join(', ') }),
              ]
                .filter(Boolean)
                .join('\n')}
              draggable
              onDragStart={(e) => e.dataTransfer.setData(DRAG, f.path)}
              onDragOver={(e) => {
                if (!e.dataTransfer.types.includes(DRAG)) return
                e.preventDefault()
                setDropAt(i)
              }}
              onDrop={(e) => {
                const p = e.dataTransfer.getData(DRAG)
                setDropAt(null)
                if (p) moveFile(g.groupId, p, i)
              }}
              onMouseDown={(e) => {
                if (e.button === 1) {
                  e.preventDefault()
                  onClose([f.path])
                } else if (e.button === 0) setActive(g.groupId, f.path)
              }}
              onContextMenu={(e) => {
                e.preventDefault()
                void menu(f.path, i)
              }}
              onDoubleClick={() => pinFile(g.groupId, f.path)}
            >
              <span className="file-icon" style={{ color: icon.color }}>
                {icon.glyph}
              </span>
              <span className="editor-tab-name">{baseName(f.path)}</span>
              {dup && <span className="editor-tab-dir">{dirName(f.path).split('/').pop()}</span>}
              {session && <SessionDot s={session} />}
              {(conflict || problem) && <span className="editor-tab-warn">⚠</span>}
              {f.diff && (
                <span className="editor-tab-diff">
                  {f.diff === 'disk' ? t('tabs.compare') : t('tabs.diff')}
                </span>
              )}
              <button
                className="editor-tab-close"
                title={
                  dirty
                    ? t('tabs.closeUnsaved')
                    : t('tabs.close', { keys: IS_MAC ? '⌘W' : t('keys.ctrlShift', { key: 'W' }) })
                }
                onMouseDown={(e) => e.stopPropagation()}
                onClick={() => onClose([f.path])}
              >
                <span className="x">×</span>
                <span className="d" />
              </button>
              {saved && <span className="editor-tab-saved">{t('tabs.saved')}</span>}
            </div>
          )
        })}
      </div>
      {active && (
        <div className="editor-tabs-actions">
          {canDiff && (
            <button
              className={`pill-btn ${active.diff === 'head' ? 'on' : ''}`}
              title={t('tabs.diffTitle')}
              onClick={() => toggleDiff(g.groupId, active.path, 'head')}
            >
              {t('tabs.diffButton')}
            </button>
          )}
          {!g.right && (
            <button
              className="icon-btn svg"
              title={t('tabs.split')}
              onClick={() => openRight(g.groupId, active.path)}
            >
              <svg viewBox="0 0 24 24">
                <path d="M5 5h14a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1M12 5v14" />
              </svg>
            </button>
          )}
          <button
            className="icon-btn svg"
            title={IS_MAC ? t('tabs.revealInFinder') : t('tabs.revealInFolder')}
            onClick={() => window.stellwerk.revealFile(g.groupId, active.path)}
          >
            <svg viewBox="0 0 24 24">
              <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
              <path d="m13 13 3 3m-1.5-5a3 3 0 1 1-6 0 3 3 0 0 1 6 0" />
            </svg>
          </button>
        </div>
      )}
    </div>
  )
}
