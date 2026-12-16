import { useState } from 'react'
import { baseName, dirName } from './tree'
import { fileIcon } from './icons'
import { moveFile, pinFile, revealInTree, setActive, toggleDiff, type GroupEditor } from './state'
import { SessionDot, type SessionEdit } from './sessions'
import { IS_MAC } from '../format'

const DRAG = 'application/x-stellwerk-file'

interface Props {
  g: GroupEditor
  /** Schließen mit Rückfrage bei ungespeicherten Änderungen (mehrere nacheinander). */
  onClose(paths: string[]): void
  conflicts: Map<string, string[]>
  sessions: Map<string, SessionEdit>
}

export function EditorTabs({ g, onClose, conflicts, sessions }: Props): React.JSX.Element {
  const [dropAt, setDropAt] = useState<number | null>(null)
  // Gleiche Dateinamen in verschiedenen Ordnern: Ordner dazuschreiben.
  const names = new Map<string, number>()
  for (const f of g.open) names.set(baseName(f.path), (names.get(baseName(f.path)) ?? 0) + 1)
  const active = g.open.find((f) => f.path === g.active)
  const canDiff = active && ((g.marks[active.path] && g.marks[active.path] !== 'D') || active.diff === 'head')

  const menu = async (path: string, i: number): Promise<void> => {
    const others = g.open.filter((f) => f.path !== path).map((f) => f.path)
    const right = g.open.slice(i + 1).map((f) => f.path)
    const saved = g.open.filter((f) => !g.dirty.includes(f.path)).map((f) => f.path)
    const choice = await window.stellwerk.popupMenu([
      { id: 'close', label: 'Schließen', accelerator: 'CmdOrCtrl+W' },
      { id: 'others', label: 'Andere schließen', enabled: others.length > 0 },
      { id: 'right', label: 'Rechts davon schließen', enabled: right.length > 0 },
      { id: 'saved', label: 'Gespeicherte schließen', enabled: saved.length > 0 },
      { id: 'all', label: 'Alle schließen' },
      { separator: true },
      { id: 'rel', label: 'Relativen Pfad kopieren' },
      { id: 'abs', label: 'Pfad kopieren' },
      { separator: true },
      { id: 'tree', label: 'Im Dateibaum zeigen' },
      { id: 'finder', label: IS_MAC ? 'Im Finder zeigen' : 'Im Ordner zeigen' },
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
      case 'rel':
        return void navigator.clipboard.writeText(path)
      case 'abs':
        return void navigator.clipboard.writeText(`${g.root}/${path}`)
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
                f.path === g.active ? 'active' : '',
                f.preview ? 'preview' : '',
                dirty ? 'dirty' : '',
                saved ? 'saved' : '',
                mark ? `mark-${mark}` : '',
                dropAt === i ? 'drop-before' : '',
              ].join(' ')}
              title={[
                f.path,
                session && `Zuletzt von Claude „${session.name}“ geändert`,
                conflict && `⚠ Auch geändert von: ${conflict.join(', ')}`,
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
              {f.diff && <span className="editor-tab-diff">{f.diff === 'disk' ? 'Vergleich' : 'Diff'}</span>}
              <button
                className="editor-tab-close"
                title={
                  dirty ? 'Ungespeichert – schließen' : `Schließen (${IS_MAC ? '⌘W' : 'Strg+Umschalt+W'})`
                }
                onMouseDown={(e) => e.stopPropagation()}
                onClick={() => onClose([f.path])}
              >
                <span className="x">×</span>
                <span className="d" />
              </button>
              {saved && <span className="editor-tab-saved">gespeichert</span>}
            </div>
          )
        })}
      </div>
      {active && (
        <div className="editor-tabs-actions">
          {canDiff && (
            <button
              className={`pill-btn ${active.diff === 'head' ? 'on' : ''}`}
              title="Änderungen gegenüber dem letzten Commit anzeigen"
              onClick={() => toggleDiff(g.groupId, active.path, 'head')}
            >
              ± Änderungen
            </button>
          )}
          <button
            className="icon-btn svg"
            title={IS_MAC ? 'Im Finder zeigen' : 'Im Ordner zeigen'}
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
