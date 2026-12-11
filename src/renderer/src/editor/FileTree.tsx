import { memo, useEffect, useMemo, useRef } from 'react'
import type { GitMark } from '@shared/types'
import { baseName, buildTree, dirMarks, type TreeDir } from './tree'
import { fileIcon } from './icons'
import { collapseAll, openFile, toggleDir, type GroupEditor } from './state'

const INDENT = 12

const MARK_TITLE: Record<GitMark, string> = {
  M: 'Geändert',
  A: 'Hinzugefügt',
  D: 'Gelöscht',
  U: 'Neu (nicht in git)',
  R: 'Umbenannt',
  C: 'Konflikt',
}

interface Props {
  g: GroupEditor
  name: string
  /** Dateien (relativ), die andere Claude-Sessions der Gruppe gleichzeitig geändert haben. */
  conflicts: Set<string>
}

export function FileTree({ g, name, conflicts }: Props): React.JSX.Element {
  const tree = useMemo(() => buildTree(g.files), [g.files])
  const dMarks = useMemo(() => dirMarks(g.marks), [g.marks])
  const expanded = useMemo(() => new Set(g.expanded), [g.expanded])
  const dirty = useMemo(() => new Set(g.dirty), [g.dirty])
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!g.revealInTree) return
    const el = ref.current?.querySelector<HTMLElement>(`[data-path="${CSS.escape(g.revealInTree.path)}"]`)
    el?.scrollIntoView({ block: 'center' })
    el?.classList.add('revealed')
    const t = window.setTimeout(() => el?.classList.remove('revealed'), 1200)
    return () => window.clearTimeout(t)
  }, [g.revealInTree])

  const changed = Object.keys(g.marks).length

  return (
    <div className="side-panel">
      <div className="side-head">
        <span className="side-title" title={g.root}>
          {name}
        </span>
        {changed > 0 && (
          <span className="side-badge" title={`${changed} geänderte Dateien (git)`}>
            {changed}
          </span>
        )}
        <span className="side-spacer" />
        <button className="icon-btn" title="Alle zuklappen" onClick={() => collapseAll(g.groupId)}>
          ⊟
        </button>
      </div>
      <div className="file-tree" ref={ref} role="tree">
        {!g.filesLoaded && <div className="side-empty">Lade Dateien …</div>}
        {g.filesLoaded && g.files.length === 0 && <div className="side-empty">Keine Dateien gefunden</div>}
        <DirChildren
          dir={tree}
          depth={0}
          g={g}
          expanded={expanded}
          dMarks={dMarks}
          dirty={dirty}
          conflicts={conflicts}
        />
      </div>
    </div>
  )
}

interface ChildProps {
  dir: TreeDir
  depth: number
  g: GroupEditor
  expanded: Set<string>
  dMarks: Map<string, GitMark>
  dirty: Set<string>
  conflicts: Set<string>
}

function DirChildren(p: ChildProps): React.JSX.Element {
  const { dir, depth, g } = p
  return (
    <>
      {dir.dirs.map((d) => {
        const open = p.expanded.has(d.path)
        const mark = p.dMarks.get(d.path)
        return (
          <div key={d.path} role="group">
            <div
              className={`tree-row dir ${mark ? `mark-${mark}` : ''}`}
              style={{ paddingLeft: 8 + depth * INDENT }}
              data-path={d.path}
              onClick={() => toggleDir(g.groupId, d.path)}
              role="treeitem"
              aria-expanded={open}
            >
              <Guides depth={depth} />
              <span className={`chev-icon ${open ? 'open' : ''}`}>›</span>
              <span className="tree-name">{d.name}</span>
              {mark && <span className="dir-dot" title="Enthält Änderungen" />}
            </div>
            {open && <DirChildren {...p} dir={d} depth={depth + 1} />}
          </div>
        )
      })}
      {dir.files.map((f) => (
        <FileRow
          key={f}
          path={f}
          depth={depth}
          groupId={g.groupId}
          active={g.active === f}
          mark={g.marks[f]}
          dirty={p.dirty.has(f)}
          conflict={p.conflicts.has(f)}
          flash={f in g.flash}
        />
      ))}
    </>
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

interface FileRowProps {
  path: string
  depth: number
  groupId: string
  active: boolean
  mark: GitMark | undefined
  dirty: boolean
  conflict: boolean
  flash: boolean
}

const FileRow = memo(function FileRow(p: FileRowProps): React.JSX.Element {
  const icon = fileIcon(p.path)
  const title = [
    p.path,
    p.mark && MARK_TITLE[p.mark],
    p.dirty && 'Ungespeicherte Änderungen',
    p.conflict && '⚠ Auch eine andere Claude-Session der Gruppe hat diese Datei geändert',
  ]
    .filter(Boolean)
    .join(' · ')
  return (
    <div
      className={`tree-row file ${p.active ? 'active' : ''} ${p.mark ? `mark-${p.mark}` : ''} ${p.flash ? 'flash' : ''}`}
      style={{ paddingLeft: 8 + p.depth * INDENT }}
      data-path={p.path}
      title={title}
      role="treeitem"
      onClick={() => openFile(p.groupId, p.path)}
      onDoubleClick={() => openFile(p.groupId, p.path, true)}
    >
      <Guides depth={p.depth} />
      <span className="file-icon" style={{ color: icon.color }}>
        {icon.glyph}
      </span>
      <span className="tree-name">{baseName(p.path)}</span>
      {p.conflict && <span className="tree-conflict">⚠</span>}
      {p.dirty && <span className="tree-dirty" />}
      {p.mark && <span className="tree-mark">{p.mark}</span>}
    </div>
  )
})
