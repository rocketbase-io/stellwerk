import { memo, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { GitMark } from '@shared/types'
import {
  baseName,
  buildTree,
  dirMarks,
  dirName,
  flattenTree,
  ignoredMatcher,
  parentRow,
  type TreeRow,
} from './tree'
import { getSettings, useSettings } from './settings'
import { fileIcon } from './icons'
import {
  collapseAll,
  createPath,
  importFiles,
  notify,
  openFile,
  pinFile,
  renamePath,
  currentPath,
  openRight,
  showDiff,
  toggleDir,
  trashPath,
  type GroupEditor,
} from './state'
import { SessionDot, type SessionEdit } from './sessions'
import { IS_MAC } from '../format'
import { joinPath } from '@shared/paths'
import { showMenu } from '../menu/store'
import { askDialog } from '../dialogs/store'

const INDENT = 12
const DRAG = 'application/x-stellwerk-tree'

/** Ein Eintrag des Baums (verschieben) oder Dateien von außen (kopieren)? */
function accepts(e: React.DragEvent): boolean {
  const { types } = e.dataTransfer
  if (types.includes(DRAG)) return true
  if (!types.includes('Files')) return false
  e.dataTransfer.dropEffect = 'copy'
  return true
}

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
  const isIgnored = useMemo(() => ignoredMatcher(g.ignored), [g.ignored])
  const dMarks = useMemo(() => dirMarks(g.marks), [g.marks])
  const expanded = useMemo(() => new Set(g.expanded), [g.expanded])
  const dirty = useMemo(() => new Set(g.dirty), [g.dirty])
  const { compactFolders } = useSettings()
  const rows = useMemo(() => flattenTree(tree, expanded, compactFolders), [tree, expanded, compactFolders])
  const [cursor, setCursor] = useState<string | null>(null)
  // Mehrfachauswahl (⌘-Klick, ⇧-Klick); leer = nur der Cursor zählt.
  const [selected, setSelected] = useState<Set<string>>(() => new Set())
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

  const addFiles = async (files: FileList | 'copied', dir: string): Promise<void> => {
    const dirs = await importFiles(g.groupId, dir, files === 'copied' ? files : [...files], async (names) => {
      const r = await askDialog({
        kind: 'question',
        message: t('import.title', { count: names.length, name: names[0] }),
        detail: t('import.detail'),
        buttons: [
          { id: 'cancel', label: t('confirmClose.cancel') },
          { id: 'replace', label: t('import.replace'), role: 'danger' },
          { id: 'both', label: t('import.both'), role: 'primary' },
        ],
        cancel: 'cancel',
      })
      return r === 'both' || r === 'replace' ? r : null
    })
    if (dirs.length) setExtraDirs((d) => [...d, ...dirs])
  }

  /** Klick mit ⌘/⇧ wählt aus statt zu öffnen; false = nicht öffnen/aufklappen. */
  const pick = (path: string, e: React.MouseEvent): boolean => {
    if (e.metaKey || e.ctrlKey) {
      const next = new Set(selected.size ? selected : cursor ? [cursor] : [])
      if (!next.delete(path)) next.add(path)
      setSelected(next)
      setCursor(path)
      return false
    }
    if (e.shiftKey && cursor) {
      const a = rows.findIndex((r) => r.path === cursor)
      const b = rows.findIndex((r) => r.path === path)
      if (a >= 0 && b >= 0) {
        setSelected(new Set(rows.slice(Math.min(a, b), Math.max(a, b) + 1).map((r) => r.path)))
        return false
      }
    }
    if (selected.size) setSelected(new Set())
    return true
  }

  /** Geänderte Dateien (laut git) in oder unter den Pfaden. */
  const changedUnder = (paths: string[]): string[] =>
    Object.keys(g.marks).filter((f) => paths.some((p) => f === p || f.startsWith(`${p}/`)))

  const discard = async (paths: string[]): Promise<void> => {
    const files = changedUnder(paths)
    if (!files.length) return
    try {
      const r = await window.stellwerk.gitAction(g.groupId, { type: 'discard', wd: g.root, paths: files })
      if (!r.ok && !r.cancelled) notify(g.groupId, r.message, true)
    } catch (e) {
      notify(g.groupId, e instanceof Error ? e.message : String(e), true)
    }
  }

  const multiMenu = async (paths: string[]): Promise<void> => {
    const files = paths.filter((p) => rows.find((r) => r.path === p)?.kind === 'file')
    const changed = changedUnder(paths)
    const choice = await showMenu([
      { id: 'open', label: t('tree.menu.openMany', { count: files.length }), enabled: files.length > 0 },
      { separator: true },
      {
        id: 'discard',
        label: t('tree.menu.discardMany', { count: changed.length }),
        icon: 'undo',
        danger: true,
        enabled: changed.length > 0,
      },
      { separator: true },
      { id: 'rel', label: t('tree.menu.copyRelPaths'), icon: 'copy' },
      {
        id: 'trash',
        label: t('tree.menu.trashMany', { count: paths.length }),
        icon: 'trash',
        danger: true,
      },
    ])
    switch (choice) {
      case 'open':
        for (const f of files) {
          openFile(g.groupId, f, true)
          pinFile(g.groupId, f)
        }
        return
      case 'discard':
        return discard(paths)
      case 'rel':
        return void navigator.clipboard.writeText(paths.join('\n'))
      case 'trash':
        if (!(await confirmDiscard(paths.length === 1 ? paths[0] : ''))) return
        for (const p of paths) await trashPath(g.groupId, p)
        setSelected(new Set())
        return
    }
  }

  const menu = async (row: TreeRow | null): Promise<void> => {
    if (row && selected.size > 1 && selected.has(row.path)) return multiMenu([...selected])
    if (row && !selected.has(row.path)) setSelected(new Set())
    const isDir = !row || row.kind === 'dir'
    const dir = !row ? '' : row.kind === 'dir' ? row.path : dirName(row.path)
    if (row) setCursor(row.path)
    const changed = row ? changedUnder([row.path]).length > 0 : false
    const choice = await showMenu([
      {
        id: 'new',
        label: t('tree.menu.new'),
        icon: 'plus',
        submenu: [
          { id: 'new-file', label: t('tree.menu.newFile') },
          { id: 'new-dir', label: t('tree.menu.newDir'), icon: 'folder' },
        ],
      },
      ...(row?.kind === 'file' && g.active
        ? [{ id: 'split', label: t('tabs.menu.openRight'), icon: 'split' } as const]
        : []),
      { separator: true },
      {
        id: 'copy-path',
        label: t('tabs.menu.copyPathGroup'),
        icon: 'copy',
        submenu: [
          { id: 'rel', label: t('tabs.menu.pathRelative'), enabled: !!row },
          { id: 'abs', label: t('tabs.menu.pathAbsolute') },
        ],
      },
      {
        id: 'open-in',
        label: t('tabs.menu.openIn'),
        icon: 'external',
        submenu: [
          { id: 'terminal', label: t('tabs.menu.inTerminal'), icon: 'terminal' },
          { id: 'finder', label: IS_MAC ? t('tabs.menu.inFinder') : t('tabs.menu.inFolder') },
        ],
      },
      {
        id: 'git',
        label: 'Git',
        icon: 'branch',
        submenu: changed
          ? [
              ...(row?.kind === 'file' && g.marks[row.path] !== 'D'
                ? [{ id: 'diff', label: t('tree.menu.showChanges') }]
                : []),
              { id: 'discard', label: t('tree.menu.discard'), danger: true },
            ]
          : [],
      },
      { separator: true },
      ...(row
        ? [
            {
              id: 'rename',
              label: t('tree.menu.rename'),
              icon: 'pencil',
              accelerator: IS_MAC ? 'Enter' : 'F2',
            } as const,
            {
              id: 'trash',
              label: t('tree.menu.trash'),
              icon: 'trash',
              danger: true,
              accelerator: IS_MAC ? 'Cmd+Backspace' : 'Delete',
            } as const,
          ]
        : []),
    ])
    const abs = row ? joinPath(g.root, row.path) : g.root
    switch (choice) {
      case 'new-file':
      case 'new-dir':
        return startNew(choice, dir)
      case 'split':
        if (row) openRight(g.groupId, row.path)
        return
      case 'rename':
        if (row) setEdit({ kind: 'rename', path: row.path, isDir })
        return
      case 'trash':
        if (row) await remove(row)
        return
      case 'diff':
        if (row) showDiff(g.groupId, row.path)
        return
      case 'discard':
        if (row) await discard([row.path])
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
      case 'Escape':
        if (selected.size) setSelected(new Set())
        return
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
        const parent = row ? parentRow(rows, row.path) : null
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
  const newDepth = newAt > 0 ? rows[newAt - 1].depth + 1 : 0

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
          if (!cursor && rows.length) setCursor(currentPath(g) ?? rows[0].path)
        }}
        onContextMenu={(e) => {
          if (e.target === e.currentTarget) {
            e.preventDefault()
            void menu(null)
          }
        }}
        onDragOver={(e) => {
          if (!accepts(e)) return
          e.preventDefault()
          // Zeilen melden ihren Ordner selbst und halten das Ereignis an.
          setDropDir('')
        }}
        onDragLeave={(e) => {
          if (!(e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget)))
            setDropDir(null)
        }}
        onPaste={(e) => {
          // ⌘V mit im Finder kopierten Dateien; im Eingabefeld gehört es dem Namen.
          if (edit) return
          // Linux: nicht jeder Dateimanager gibt die Dateien an die Seite weiter, dann liest Main die Zwischenablage.
          if (!e.clipboardData.files.length && IS_MAC) return
          e.preventDefault()
          void addFiles(
            e.clipboardData.files.length ? e.clipboardData.files : 'copied',
            cursorDir(cursor, rows),
          )
        }}
        onDrop={(e) => {
          const from = e.dataTransfer.getData(DRAG)
          const to = dropDir
          setDropDir(null)
          if (from && to !== null) {
            e.preventDefault()
            void move(from, to)
          } else if (e.dataTransfer.files.length) {
            e.preventDefault()
            void addFiles(e.dataTransfer.files, to ?? '')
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
                  initial={baseName(row.path)}
                  onDone={commit}
                  onCancel={() => setEdit(null)}
                />
              ) : row.kind === 'dir' ? (
                <DirRow
                  row={row}
                  open={expanded.has(row.path)}
                  mark={dMarks.get(row.path)}
                  ignored={isIgnored(row.path)}
                  cursor={cursor === row.path}
                  selected={selected.has(row.path)}
                  drop={dropDir === row.path}
                  onClick={(e) => {
                    if (!pick(row.path, e)) return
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
                  active={currentPath(g) === row.path}
                  cursor={cursor === row.path}
                  selected={selected.has(row.path)}
                  pick={pick}
                  mark={g.marks[row.path]}
                  ignored={isIgnored(row.path)}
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
  ignored: boolean
  cursor: boolean
  selected: boolean
  drop: boolean
  onClick(e: React.MouseEvent): void
  onMenu(): void
  onDragOver(): void
}): React.JSX.Element {
  const { t } = useTranslation('editor')
  return (
    <div
      className={`tree-row dir ${p.mark ? `mark-${p.mark}` : ''} ${p.ignored ? 'ignored' : ''} ${p.cursor ? 'cursor' : ''} ${p.selected ? 'selected' : ''} ${p.drop ? 'drop' : ''}`}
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
        if (!accepts(e)) return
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
  selected: boolean
  pick(path: string, e: React.MouseEvent): boolean
  mark: GitMark | undefined
  ignored: boolean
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
    p.ignored && t('tree.ignored'),
    p.dirty && t('tree.unsaved'),
    p.conflict && t('tabs.alsoChangedBy', { names: p.conflict.join(', ') }),
  ]
    .filter(Boolean)
    .join(' · ')
  return (
    <div
      className={`tree-row file ${p.active ? 'active' : ''} ${p.cursor ? 'cursor' : ''} ${p.selected ? 'selected' : ''} ${p.mark ? `mark-${p.mark}` : ''} ${p.ignored ? 'ignored' : ''} ${p.flash ? 'flash' : ''}`}
      style={{ paddingLeft: 8 + p.depth * INDENT }}
      data-path={p.path}
      title={title}
      role="treeitem"
      aria-selected={p.cursor}
      draggable
      onDragStart={(e) => e.dataTransfer.setData(DRAG, p.path)}
      onDragOver={(e) => {
        if (!accepts(e)) return
        e.preventDefault()
        e.stopPropagation()
        p.onDragOver()
      }}
      onClick={(e) => {
        if (!p.pick(p.path, e)) return
        p.onCursor(p.path)
        openFile(p.groupId, p.path, !getSettings().previewTabs)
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
