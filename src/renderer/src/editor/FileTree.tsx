import { memo, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { GitMark } from '@shared/types'
import { baseName, buildTree, dirMarks, dirName, flattenTree, type TreeRow } from './tree'
import { fileIcon } from './icons'
import {
  collapseAll,
  createPath,
  openFile,
  renamePath,
  toggleDir,
  trashPath,
  type GroupEditor,
} from './state'
import { SessionDot, type SessionEdit } from './sessions'
import { IS_MAC } from '../format'

const INDENT = 12
const DRAG = 'application/x-stellwerk-tree'

/** Eingabezeile im Baum: neue Datei/neuer Ordner in `dir` oder Umbenennen von `path`. */
type Edit = { kind: 'new-file' | 'new-dir'; dir: string } | { kind: 'rename'; path: string; isDir: boolean }

interface Props {
  g: GroupEditor
  name: string
  /** Dateien (relativ), die andere Claude-Sessions der Gruppe gleichzeitig geändert haben. */
  conflicts: Map<string, string[]>
  /** Letzte Änderung durch eine Claude-Session je Datei. */
  sessions: Map<string, SessionEdit>
  /** Schließt offene Dateien unter einem Pfad – mit Rückfrage bei Ungespeichertem; false = abgebrochen. */
  confirmDiscard(prefix: string): Promise<boolean>
  /** Neues Terminal der Gruppe in diesem Ordner. */
  openTerminal(dir: string): void
}

export function FileTree({
  g,
  name,
  conflicts,
  sessions,
  confirmDiscard,
  openTerminal,
}: Props): React.JSX.Element {
  const { t } = useTranslation('editor')
  const [extraDirs, setExtraDirs] = useState<string[]>([])
  // Eben angelegte leere Ordner – nur, solange git darin noch keine Dateien kennt.
  const emptyDirs = useMemo(
    () => extraDirs.filter((x) => !g.files.some((f) => f.startsWith(`${x}/`))),
    [extraDirs, g.files],
  )
  const tree = useMemo(() => buildTree(g.files, emptyDirs), [g.files, emptyDirs])
  const dMarks = useMemo(() => dirMarks(g.marks), [g.marks])
  const expanded = useMemo(() => new Set(g.expanded), [g.expanded])
  const dirty = useMemo(() => new Set(g.dirty), [g.dirty])
  const rows = useMemo(() => flattenTree(tree, expanded), [tree, expanded])
  const [cursor, setCursor] = useState<string | null>(null)
  const [edit, setEdit] = useState<Edit | null>(null)
  const [dropDir, setDropDir] = useState<string | null>(null)
  const ref = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!g.revealInTree) return
    const path = g.revealInTree.path
    const frame = requestAnimationFrame(() => setCursor(path))
    const el = ref.current?.querySelector<HTMLElement>(`[data-path="${CSS.escape(g.revealInTree.path)}"]`)
    el?.scrollIntoView({ block: 'center' })
    el?.classList.add('revealed')
    const timer = window.setTimeout(() => el?.classList.remove('revealed'), 1200)
    return () => {
      cancelAnimationFrame(frame)
      window.clearTimeout(timer)
    }
  }, [g.revealInTree])

  useEffect(() => {
    if (cursor)
      ref.current?.querySelector(`[data-path="${CSS.escape(cursor)}"]`)?.scrollIntoView({ block: 'nearest' })
  }, [cursor])

  const changed = Object.keys(g.marks).length

  const startNew = (kind: 'new-file' | 'new-dir', dir: string): void => {
    if (dir) toggleDir(g.groupId, dir, true)
    setEdit({ kind, dir })
  }

  const commit = async (value: string): Promise<void> => {
    const e = edit
    setEdit(null)
    const v = value.trim().replace(/^\/+|\/+$/g, '')
    if (!e || !v || v.split('/').some((x) => x === '..' || x === '.')) return
    if (e.kind === 'rename') {
      const to = dirName(e.path) ? `${dirName(e.path)}/${v}` : v
      if (to !== e.path) await renamePath(g.groupId, e.path, to)
      return
    }
    const rel = e.dir ? `${e.dir}/${v}` : v
    const ok = await createPath(g.groupId, rel, e.kind === 'new-dir' ? 'dir' : 'file')
    if (ok && e.kind === 'new-dir') setExtraDirs((d) => [...d, rel])
    else if (ok) {
      // Zwischenordner (a/b/neu.ts) sichtbar machen.
      setExtraDirs((d) => [...d, dirName(rel)].filter(Boolean))
    }
  }

  const remove = async (row: TreeRow): Promise<void> => {
    if (!(await confirmDiscard(row.path))) return
    const ok = await trashPath(g.groupId, row.path)
    if (ok) setExtraDirs((d) => d.filter((x) => x !== row.path && !x.startsWith(`${row.path}/`)))
  }

  const move = async (from: string, toDir: string): Promise<void> => {
    if (from === toDir || toDir.startsWith(`${from}/`) || dirName(from) === toDir) return
    const to = toDir ? `${toDir}/${baseName(from)}` : baseName(from)
    if (await renamePath(g.groupId, from, to)) if (toDir) toggleDir(g.groupId, toDir, true)
  }

  const menu = async (row: TreeRow | null): Promise<void> => {
    const isDir = !row || row.kind === 'dir'
    const dir = !row ? '' : row.kind === 'dir' ? row.path : dirName(row.path)
    if (row) setCursor(row.path)
    const choice = await window.stellwerk.popupMenu([
      { id: 'new-file', label: t('tree.menu.newFile') },
      { id: 'new-dir', label: t('tree.menu.newDir') },
      { separator: true },
      ...(row
        ? [
            { id: 'rename', label: t('tree.menu.rename'), accelerator: IS_MAC ? 'Enter' : 'F2' },
            { id: 'trash', label: t('tree.menu.trash'), accelerator: IS_MAC ? 'Cmd+Backspace' : 'Delete' },
            { separator: true } as const,
          ]
        : []),
      { id: 'rel', label: t('tabs.menu.copyRelPath'), enabled: !!row },
      { id: 'abs', label: t('tabs.menu.copyPath') },
      { separator: true },
      { id: 'terminal', label: t('tree.menu.openTerminal') },
      { id: 'finder', label: IS_MAC ? t('tabs.revealInFinder') : t('tabs.revealInFolder') },
    ])
    const abs = row ? `${g.root}/${row.path}` : g.root
    switch (choice) {
      case 'new-file':
      case 'new-dir':
        return startNew(choice, dir)
      case 'rename':
        if (row) setEdit({ kind: 'rename', path: row.path, isDir })
        return
      case 'trash':
        if (row) await remove(row)
        return
      case 'rel':
        if (row) void navigator.clipboard.writeText(row.path)
        return
      case 'abs':
        return void navigator.clipboard.writeText(abs)
      case 'terminal':
        return openTerminal(dir)
      case 'finder':
        return window.stellwerk.revealFile(g.groupId, row?.path ?? '.')
    }
  }

  const onKey = (e: React.KeyboardEvent): void => {
    if (edit) return
    const i = rows.findIndex((r) => r.path === cursor)
    const row = rows[i]
    const go = (n: number): void => {
      const next = rows[Math.max(0, Math.min(rows.length - 1, n))]
      if (next) setCursor(next.path)
    }
    switch (e.key) {
      case 'ArrowDown':
        e.preventDefault()
        if (e.metaKey && row?.kind === 'file') return openFile(g.groupId, row.path, true)
        return go(i + 1)
      case 'ArrowUp':
        e.preventDefault()
        return go(i < 0 ? rows.length - 1 : i - 1)
      case 'Home':
        e.preventDefault()
        return go(0)
      case 'End':
        e.preventDefault()
        return go(rows.length - 1)
      case 'ArrowRight':
        e.preventDefault()
        if (row?.kind === 'dir') {
          if (!expanded.has(row.path)) toggleDir(g.groupId, row.path, true)
          else go(i + 1)
        }
        return
      case 'ArrowLeft': {
        e.preventDefault()
        if (row?.kind === 'dir' && expanded.has(row.path)) return toggleDir(g.groupId, row.path, false)
        const parent = row ? dirName(row.path) : ''
        if (parent) setCursor(parent)
        return
      }
      case ' ':
        e.preventDefault()
        if (row?.kind === 'file') openFile(g.groupId, row.path)
        else if (row) toggleDir(g.groupId, row.path)
        return
      case 'Enter':
        e.preventDefault()
        if (!row) return
        // macOS wie Finder: Enter = umbenennen, ⌘↓ = öffnen. Sonst Enter = öffnen, F2 = umbenennen.
        if (IS_MAC && !e.metaKey) setEdit({ kind: 'rename', path: row.path, isDir: row.kind === 'dir' })
        else if (row.kind === 'file') openFile(g.groupId, row.path, true)
        else toggleDir(g.groupId, row.path)
        return
      case 'F2':
        e.preventDefault()
        if (row) setEdit({ kind: 'rename', path: row.path, isDir: row.kind === 'dir' })
        return
      case 'Backspace':
      case 'Delete':
        if (row && (e.key === 'Delete' || e.metaKey)) {
          e.preventDefault()
          void remove(row)
        }
        return
    }
  }

  // Eingabezeile für „neu“: direkt unter dem Zielordner (bzw. ganz oben).
  const newAt =
    edit && edit.kind !== 'rename' ? (edit.dir ? rows.findIndex((r) => r.path === edit.dir) + 1 : 0) : -1
  const newDepth = edit && edit.kind !== 'rename' ? (edit.dir ? edit.dir.split('/').length : 0) : 0

  return (
    <div className="side-panel">
      <div className="side-head">
        <span className="side-title" title={g.root}>
          {name}
        </span>
        {changed > 0 && (
          <span className="side-badge" title={t('tree.changedCount', { count: changed })}>
            {changed}
          </span>
        )}
        <span className="side-spacer" />
        <button
          className="icon-btn svg"
          title={t('tree.newFile')}
          onClick={() => startNew('new-file', cursorDir(cursor, rows))}
        >
          <svg viewBox="0 0 24 24">
            <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" />
            <path d="M14 3v5h5M12 11v6M9 14h6" />
          </svg>
        </button>
        <button
          className="icon-btn svg"
          title={t('tree.newDir')}
          onClick={() => startNew('new-dir', cursorDir(cursor, rows))}
        >
          <svg viewBox="0 0 24 24">
            <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
            <path d="M12 10v6M9 13h6" />
          </svg>
        </button>
        <button className="icon-btn svg" title={t('tree.collapseAll')} onClick={() => collapseAll(g.groupId)}>
          <svg viewBox="0 0 24 24">
            <path d="m7 15 5-5 5 5M7 20l5-5 5 5M5 4h14" />
          </svg>
        </button>
      </div>
      <div
        className={`file-tree ${dropDir === '' ? 'drop-root' : ''}`}
        ref={ref}
        role="tree"
        tabIndex={0}
        aria-label={t('view.files')}
        onKeyDown={onKey}
        onFocus={() => {
          if (!cursor && rows.length) setCursor(g.active ?? rows[0].path)
        }}
        onContextMenu={(e) => {
          if (e.target === e.currentTarget) {
            e.preventDefault()
            void menu(null)
          }
        }}
        onDragOver={(e) => {
          if (!e.dataTransfer.types.includes(DRAG)) return
          e.preventDefault()
          if (e.target === e.currentTarget) setDropDir('')
        }}
        onDragLeave={(e) => {
          if (e.target === e.currentTarget) setDropDir(null)
        }}
        onDrop={(e) => {
          const from = e.dataTransfer.getData(DRAG)
          const to = dropDir
          setDropDir(null)
          if (from && to !== null) {
            e.preventDefault()
            void move(from, to)
          }
        }}
      >
        {!g.filesLoaded && <div className="side-empty">{t('tree.loading')}</div>}
        {g.filesLoaded && g.files.length === 0 && !edit && (
          <div className="side-empty">
            {t('tree.empty')}
            <button className="pill-btn" onClick={() => startNew('new-file', '')}>
              {t('tree.newFile')}
            </button>
          </div>
        )}
        {newAt === 0 && (
          <EditRow depth={newDepth} edit={edit!} onDone={commit} onCancel={() => setEdit(null)} />
        )}
        {rows.map((row, i) => {
          const renaming = edit?.kind === 'rename' && edit.path === row.path
          return (
            <div key={row.path} style={{ display: 'contents' }}>
              {renaming ? (
                <EditRow
                  depth={row.depth}
                  edit={edit}
                  initial={row.name}
                  onDone={commit}
                  onCancel={() => setEdit(null)}
                />
              ) : row.kind === 'dir' ? (
                <DirRow
                  row={row}
                  open={expanded.has(row.path)}
                  mark={dMarks.get(row.path)}
                  cursor={cursor === row.path}
                  drop={dropDir === row.path}
                  onClick={() => {
                    setCursor(row.path)
                    toggleDir(g.groupId, row.path)
                  }}
                  onMenu={() => void menu(row)}
                  onDragOver={() => setDropDir(row.path)}
                />
              ) : (
                <FileRow
                  path={row.path}
                  depth={row.depth}
                  groupId={g.groupId}
                  active={g.active === row.path}
                  cursor={cursor === row.path}
                  mark={g.marks[row.path]}
                  dirty={dirty.has(row.path)}
                  conflict={conflicts.get(row.path)}
                  session={sessions.get(row.path)}
                  flash={row.path in g.flash}
                  onCursor={setCursor}
                  onMenu={() => void menu(row)}
                  onDragOver={() => setDropDir(dirName(row.path))}
                />
              )}
              {newAt === i + 1 && (
                <EditRow depth={newDepth} edit={edit!} onDone={commit} onCancel={() => setEdit(null)} />
              )}
            </div>
          )
        })}
      </div>
    </div>
  )
}

/** Ordner, in dem „neu“ anlegt: der markierte Ordner oder der Ordner der markierten Datei. */
function cursorDir(cursor: string | null, rows: TreeRow[]): string {
  const row = rows.find((r) => r.path === cursor)
  if (!row) return ''
  return row.kind === 'dir' ? row.path : dirName(row.path)
}

function EditRow(p: {
  depth: number
  edit: Edit
  initial?: string
  onDone(value: string): void
  onCancel(): void
}): React.JSX.Element {
  const { t } = useTranslation('editor')
  const ref = useRef<HTMLInputElement>(null)
  const done = useRef(false)
  useEffect(() => {
    const el = ref.current
    if (!el) return
    el.focus()
    // Beim Umbenennen den Namen ohne Endung markieren (wie Finder/VS Code).
    const dot = p.initial ? p.initial.lastIndexOf('.') : -1
    el.setSelectionRange(
      0,
      dot > 0 && !(p.edit.kind === 'rename' && p.edit.isDir) ? dot : (p.initial?.length ?? 0),
    )
  }, [p.initial, p.edit])
  const icon =
    p.edit.kind === 'new-dir' || (p.edit.kind === 'rename' && p.edit.isDir) ? null : fileIcon(p.initial ?? '')
  const finish = (ok: boolean): void => {
    if (done.current) return
    done.current = true
    if (ok && ref.current?.value.trim()) p.onDone(ref.current.value)
    else p.onCancel()
  }
  return (
    <div className="tree-row edit" style={{ paddingLeft: 8 + p.depth * INDENT }}>
      <Guides depth={p.depth} />
      {icon ? (
        <span className="file-icon" style={{ color: icon.color }}>
          {icon.glyph}
        </span>
      ) : (
        <span className="chev-icon">›</span>
      )}
      <input
        ref={ref}
        className="tree-input"
        defaultValue={p.initial ?? ''}
        spellCheck={false}
        placeholder={
          p.edit.kind === 'new-dir' ? t('tree.dirName') : p.edit.kind === 'new-file' ? t('tree.fileName') : ''
        }
        onKeyDown={(e) => {
          e.stopPropagation()
          if (e.key === 'Enter') finish(true)
          else if (e.key === 'Escape') finish(false)
        }}
        onBlur={() => finish(true)}
      />
    </div>
  )
}

function Guides({ depth }: { depth: number }): React.JSX.Element | null {
  if (depth === 0) return null
  return (
    <>
      {Array.from({ length: depth }, (_, i) => (
        <span key={i} className="tree-guide" style={{ left: 13 + i * INDENT }} />
      ))}
    </>
  )
}

function DirRow(p: {
  row: TreeRow
  open: boolean
  mark: GitMark | undefined
  cursor: boolean
  drop: boolean
  onClick(): void
  onMenu(): void
  onDragOver(): void
}): React.JSX.Element {
  const { t } = useTranslation('editor')
  return (
    <div
      className={`tree-row dir ${p.mark ? `mark-${p.mark}` : ''} ${p.cursor ? 'cursor' : ''} ${p.drop ? 'drop' : ''}`}
      style={{ paddingLeft: 8 + p.row.depth * INDENT }}
      data-path={p.row.path}
      onClick={p.onClick}
      onContextMenu={(e) => {
        e.preventDefault()
        p.onMenu()
      }}
      draggable
      onDragStart={(e) => e.dataTransfer.setData(DRAG, p.row.path)}
      onDragOver={(e) => {
        if (!e.dataTransfer.types.includes(DRAG)) return
        e.preventDefault()
        e.stopPropagation()
        p.onDragOver()
      }}
      role="treeitem"
      aria-expanded={p.open}
      aria-selected={p.cursor}
    >
      <Guides depth={p.row.depth} />
      <span className={`chev-icon ${p.open ? 'open' : ''}`}>›</span>
      <span className="tree-name">{p.row.name}</span>
      {p.mark && <span className="dir-dot" title={t('tree.containsChanges')} />}
    </div>
  )
}

interface FileRowProps {
  path: string
  depth: number
  groupId: string
  active: boolean
  cursor: boolean
  mark: GitMark | undefined
  dirty: boolean
  conflict: string[] | undefined
  session: SessionEdit | undefined
  flash: boolean
  onCursor(path: string): void
  onMenu(): void
  onDragOver(): void
}

const FileRow = memo(function FileRow(p: FileRowProps): React.JSX.Element {
  const { t } = useTranslation('editor')
  const icon = fileIcon(p.path)
  const title = [
    p.path,
    p.mark && t(`tree.marks.${p.mark}`),
    p.dirty && t('tree.unsaved'),
    p.conflict && t('tabs.alsoChangedBy', { names: p.conflict.join(', ') }),
  ]
    .filter(Boolean)
    .join(' · ')
  return (
    <div
      className={`tree-row file ${p.active ? 'active' : ''} ${p.cursor ? 'cursor' : ''} ${p.mark ? `mark-${p.mark}` : ''} ${p.flash ? 'flash' : ''}`}
      style={{ paddingLeft: 8 + p.depth * INDENT }}
      data-path={p.path}
      title={title}
      role="treeitem"
      aria-selected={p.cursor}
      draggable
      onDragStart={(e) => e.dataTransfer.setData(DRAG, p.path)}
      onDragOver={(e) => {
        if (!e.dataTransfer.types.includes(DRAG)) return
        e.preventDefault()
        e.stopPropagation()
        p.onDragOver()
      }}
      onClick={() => {
        p.onCursor(p.path)
        openFile(p.groupId, p.path)
      }}
      onDoubleClick={() => openFile(p.groupId, p.path, true)}
      onContextMenu={(e) => {
        e.preventDefault()
        p.onMenu()
      }}
    >
      <Guides depth={p.depth} />
      <span className="file-icon" style={{ color: icon.color }}>
        {icon.glyph}
      </span>
      <span className="tree-name">{baseName(p.path)}</span>
      {p.session && <SessionDot s={p.session} />}
      {p.conflict && <span className="tree-conflict">⚠</span>}
      {p.dirty && <span className="tree-dirty" />}
      {p.mark && <span className="tree-mark">{p.mark}</span>}
    </div>
  )
})
