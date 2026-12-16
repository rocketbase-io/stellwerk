// Aufruf- und Typhierarchie (⌃⌥H / ⌃H wie in IntelliJ) als Baum im unteren Panel. Kinder werden erst beim Aufklappen
// beim Language Server geholt.
import { useSyncExternalStore } from 'react'
import { useTranslation } from 'react-i18next'
import { fileIcon } from './icons'
import { baseName } from './tree'
import { revealLine } from './state'
import {
  hierarchyChildren,
  prepareHierarchy,
  projectPath,
  type HierarchyDir,
  type HierarchyItem,
  type HierarchyRoot,
} from './lsp/session'
import type { monaco } from './monaco'
import { KIND } from './SymbolSearch'
import { requestPane } from './toolPanes'

export const HIERARCHY_PANE = 'hierarchy'

interface Node {
  id: number
  item: HierarchyItem
  /** Aufrufstellen im Eltern- bzw. Kindeintrag (nur Aufrufhierarchie). */
  ranges: { line: number; col: number }[]
  open: boolean
  loading: boolean
  children: Node[] | null
}

interface State {
  h: HierarchyRoot
  dir: HierarchyDir
  roots: Node[]
  /** Leer, weil der Server nichts kennt („keine Hierarchie hier“). */
  empty?: boolean
}

const states = new Map<string, State>()
const listeners = new Set<() => void>()
let version = 0
let ids = 0
const emit = (): void => {
  version++
  for (const l of listeners) l()
}

const node = (item: HierarchyItem, ranges: Node['ranges'] = []): Node => ({
  id: ++ids,
  item,
  ranges,
  open: false,
  loading: false,
  children: null,
})

async function expand(groupId: string, n: Node): Promise<void> {
  const st = states.get(groupId)
  if (!st) return
  if (n.children) {
    n.open = !n.open
    emit()
    return
  }
  n.loading = true
  n.open = true
  emit()
  const kids = await hierarchyChildren(st.h, st.dir, n.item)
  n.children = kids.map((k) =>
    node(
      k.item,
      k.ranges.map((r) => ({ line: r.start.line + 1, col: r.start.character + 1 })),
    ),
  )
  n.loading = false
  emit()
}

async function load(groupId: string, st: State): Promise<void> {
  states.set(groupId, st)
  emit()
  requestPane(groupId, HIERARCHY_PANE)
  // Erste Ebene gleich aufklappen (wie IntelliJ).
  await Promise.all(st.roots.map((r) => expand(groupId, r)))
}

/** Hierarchie für die Stelle im Editor öffnen; ohne Server mit dieser Fähigkeit: false. */
export async function openHierarchy(
  model: monaco.editor.ITextModel,
  position: monaco.IPosition,
  kind: HierarchyRoot['kind'],
): Promise<boolean> {
  const h = await prepareHierarchy(model, position, kind)
  if (!h) return false
  // Aufrufe: zuerst „wer ruft das?“; Typen: zuerst die Untertypen (Implementierungen).
  const st: State = { h, dir: kind === 'call' ? 'in' : 'out', roots: h.items.map((i) => node(i)) }
  await load(h.groupId, st)
  // Typ ohne Untertypen: gleich die Obertypen zeigen (sonst stünde nur die Klasse selbst da).
  if (kind === 'type' && states.get(h.groupId) === st && st.roots.every((r) => !r.children?.length))
    setDir(h.groupId, 'in')
  return true
}

function setDir(groupId: string, dir: HierarchyDir): void {
  const st = states.get(groupId)
  if (!st || st.dir === dir) return
  void load(groupId, { ...st, dir, roots: st.h.items.map((i) => node(i)) })
}

export function closeHierarchy(groupId: string): void {
  states.delete(groupId)
  emit()
}

export function useHierarchy(groupId: string): State | null {
  useSyncExternalStore(
    (cb) => {
      listeners.add(cb)
      return () => listeners.delete(cb)
    },
    () => version,
  )
  return states.get(groupId) ?? null
}

function open(st: State, item: HierarchyItem, at?: { line: number; col: number }): void {
  const rel = projectPath(st.h.root, item.uri)
  if (!rel) return
  const p = at ?? { line: item.selectionRange.start.line + 1, col: item.selectionRange.start.character + 1 }
  revealLine(st.h.groupId, rel, p.line, '', p.col)
}

function Row({ st, n, depth }: { st: State; n: Node; depth: number }): React.JSX.Element {
  const rel = projectPath(st.h.root, n.item.uri)
  const file = rel ?? n.item.uri.replace(/^jdt:\/\/contents\//, '').split('?')[0]
  const icon = fileIcon(file)
  // Aufrufhierarchie: Klick springt zur Aufrufstelle (beim Aufrufer), sonst zur Deklaration.
  const at = st.h.kind === 'call' && st.dir === 'in' ? n.ranges[0] : undefined
  return (
    <>
      <div
        className={`hier-row ${rel ? '' : 'lib'}`}
        style={{ paddingLeft: 8 + depth * 14 }}
        onClick={() => open(st, n.item, at)}
        title={rel ?? file}
      >
        <span
          className="hier-twisty"
          onClick={(e) => {
            e.stopPropagation()
            void expand(st.h.groupId, n)
          }}
        >
          {n.loading ? '…' : n.children && !n.children.length ? '' : n.open ? '▾' : '▸'}
        </span>
        <span className="sym-kind">{KIND[n.item.kind] ?? '·'}</span>
        <span className="hier-name">{n.item.name}</span>
        {n.item.detail && <span className="hier-detail">{n.item.detail}</span>}
        <span className="hier-file">
          <span className="file-icon" style={{ color: icon.color }}>
            {icon.glyph}
          </span>
          {baseName(file)}
          {n.ranges.length > 1 && ` (${n.ranges.length}×)`}
        </span>
      </div>
      {n.open && n.children?.map((c) => <Row key={c.id} st={st} n={c} depth={depth + 1} />)}
    </>
  )
}

export function HierarchyView({ groupId }: { groupId: string }): React.JSX.Element | null {
  const { t } = useTranslation('editor')
  const st = useHierarchy(groupId)
  if (!st) return null
  const labels =
    st.h.kind === 'call'
      ? { in: t('hierarchy.callers'), out: t('hierarchy.callees') }
      : { in: t('hierarchy.supertypes'), out: t('hierarchy.subtypes') }
  return (
    <div className="hierarchy">
      <div className="hier-head">
        <span className="hier-title">{st.h.kind === 'call' ? t('hierarchy.call') : t('hierarchy.type')}</span>
        {(['in', 'out'] as const).map((d) => (
          <button
            key={d}
            className={`hier-dir ${st.dir === d ? 'active' : ''}`}
            onClick={() => setDir(groupId, d)}
          >
            {labels[d]}
          </button>
        ))}
        <span className="hier-spacer" />
        <button className="icon-btn" title={t('hierarchy.close')} onClick={() => closeHierarchy(groupId)}>
          ×
        </button>
      </div>
      <div className="hier-list">
        {st.roots.map((r) => (
          <Row key={r.id} st={st} n={r} depth={0} />
        ))}
      </div>
    </div>
  )
}
