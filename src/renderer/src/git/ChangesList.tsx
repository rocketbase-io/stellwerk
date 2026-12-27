import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { joinPath } from '@shared/paths'
import type { GitChange, GitListExtras, GitWorkdir } from '@shared/types'
import { fileIcon } from '../editor/icons'
import { MenuIcon } from '../menu/icons'
import { showMenu } from '../menu/store'
import {
  changeSections,
  checkedOf,
  listRows,
  type ChangeEntry,
  type ListRow,
  type SectionId,
} from './changesModel'
import { openViewMenu, useChangesView } from './changesView'
import { splitPath, type Act } from './util'

// Schlüssel unter `changes.kind`; Texte erst beim Rendern übersetzen.
const KIND_KEY = { M: 'M', A: 'A', D: 'D', R: 'R', C: 'C', T: 'T', U: 'U', '!': 'conflict' } as const
const kindKey = (k: string): (typeof KIND_KEY)[keyof typeof KIND_KEY] | null =>
  k in KIND_KEY ? KIND_KEY[k as keyof typeof KIND_KEY] : null

const INDENT = 16
const NO_EXTRAS: GitListExtras = { ignored: [], modules: [] }

type Run = (a: Parameters<Act>[0], label: string) => Promise<boolean>

interface Props {
  groupId: string
  wd: GitWorkdir
  changes: GitChange[]
  selected: GitChange | null
  /** Ändert sich mit der Liste und nach Aktionen. */
  reloadKey: number
  /** Welche git-Seite „meine“ bzw. „eingehende“ Version ist (im Rebase vertauscht). */
  sides: { mine: 'ours' | 'theirs'; incoming: 'ours' | 'theirs' }
  onSelect(c: GitChange): void
  onOpenFile(abs: string): void
  onRefresh(): void
  run: Run
}

/** Offene Änderungen, geordnet wie im Auge-Menü gewählt (`changesView.ts`), mit Werkzeugleiste darüber. */
export function ChangesList(p: Props): React.JSX.Element {
  const { groupId, wd, run } = p
  const { t } = useTranslation('git')
  const view = useChangesView()
  /** Zugeklappt: Abschnitt (`changes`), Modul oder Ordner (`changes|d:src/main`). */
  const [shut, setShut] = useState<ReadonlySet<string>>(() => new Set())
  const [extras, setExtras] = useState(NO_EXTRAS)

  // Module und Ignoriertes kosten eigene git-Aufrufe: nur, wenn die Ansicht sie zeigt.
  const { module, ignored } = view
  useEffect(() => {
    if (!module && !ignored) return
    let stale = false
    window.stellwerk
      .gitListExtras(groupId, wd.path, { modules: module, ignored })
      .then((x) => !stale && setExtras(x))
      .catch(() => !stale && setExtras(NO_EXTRAS))
    return () => {
      stale = true
    }
  }, [groupId, wd.path, module, ignored, p.reloadKey])

  const by = { module, dir: view.dir, modules: extras.modules, root: wd.name }
  const shutIn = (id: SectionId): Set<string> =>
    new Set([...shut].filter((k) => k.startsWith(`${id}|`)).map((k) => k.slice(id.length + 1)))
  const sections = changeSections(p.changes, view.areas).map((s) => ({
    ...s,
    byPath: new Map(s.entries.map((e) => [e.path, e])),
  }))
  // Ganz ignorierte Ordner meldet git als einen Eintrag mit `/` am Ende; im Baum sind sie ein Blatt.
  const ignoredDirs = new Set(extras.ignored.filter((x) => x.endsWith('/')).map((x) => x.slice(0, -1)))
  const ignoredPaths = ignored ? extras.ignored.map((x) => x.replace(/\/$/, '')) : []

  const toggle = (key: string): void =>
    setShut((cur) => {
      const next = new Set(cur)
      if (!next.delete(key)) next.add(key)
      return next
    })
  /** Alles zu heißt: die Abschnitte bleiben offen, ihre Module und Ordner klappen zu; ohne Gruppen die Abschnitte. */
  const collapseAll = (): void => {
    const keys = [
      ...sections.map((s) => [s.id, [...s.byPath.keys()]] as const),
      ['ignored', ignoredPaths] as const,
    ]
    setShut(
      new Set(
        keys.flatMap(([id, paths]) =>
          module || view.dir
            ? listRows(paths, by, new Set()).flatMap((r) => (r.kind === 'file' ? [] : [`${id}|${r.key}`]))
            : [id],
        ),
      ),
    )
  }

  const stage = (paths: string[]): void => void run({ type: 'stage', wd: wd.path, paths }, t('action.stage'))
  const unstage = (paths: string[]): void =>
    void run({ type: 'unstage', wd: wd.path, paths }, t('action.unstage'))
  const discard = (paths: string[]): void =>
    void run({ type: 'discard', wd: wd.path, paths }, t('action.discard'))
  /** Nur der nicht gestagte Teil lässt sich verwerfen. */
  const openPaths = (entries: ChangeEntry[]): string[] =>
    entries.filter((e) => e.change.area === 'unstaged' || e.change.area === 'untracked').map((e) => e.path)

  const sectionMenu = async (entries: ChangeEntry[]): Promise<void> => {
    const id = await showMenu([{ id: 'discard', label: t('changes.discardAll'), icon: 'undo', danger: true }])
    if (id === 'discard') discard(openPaths(entries))
  }

  const check = (entries: ChangeEntry[], label: string): React.JSX.Element => {
    const state = checkedOf(entries)
    const paths = entries.map((e) => e.path)
    return (
      <Check
        state={state}
        label={state === 'on' ? t('changes.uncheck', { name: label }) : t('changes.check', { name: label })}
        onChange={() => (state === 'on' ? unstage(paths) : stage(paths))}
      />
    )
  }
  /** Knöpfe beim Überfahren; gestaged wird mit Häkchen über diese, sonst über ＋ und −. */
  const actions = (entries: ChangeEntry[]): React.JSX.Element => {
    const open = openPaths(entries)
    const staged = entries.some((e) => e.change.area === 'staged')
    return (
      <>
        {open.length > 0 && (
          <Action title={t('changes.discard')} onClick={() => discard(open)}>
            ↺
          </Action>
        )}
        {view.areas === 'staging' && open.length > 0 && (
          <Action title={t('changes.stage')} onClick={() => stage(open)}>
            ＋
          </Action>
        )}
        {view.areas === 'staging' && staged && (
          <Action title={t('changes.unstage')} onClick={() => unstage(entries.map((e) => e.path))}>
            −
          </Action>
        )}
      </>
    )
  }
  const conflictActions = (c: GitChange): React.JSX.Element => {
    const resolve = (side: 'ours' | 'theirs' | 'mark', label: string): void =>
      void run({ type: 'resolve', wd: wd.path, path: c.path, side }, label)
    return (
      <>
        <Action word title={t('changes.takeOurs')} onClick={() => resolve(p.sides.mine, t('action.ours'))}>
          {t('changes.mine')}
        </Action>
        <Action
          word
          title={t('changes.takeTheirs')}
          onClick={() => resolve(p.sides.incoming, t('action.theirs'))}
        >
          {t('changes.incoming')}
        </Action>
        <Action word title={t('changes.markResolved')} onClick={() => resolve('mark', t('action.resolved'))}>
          {t('changes.resolvedShort')}
        </Action>
      </>
    )
  }

  return (
    <>
      <div className="git-tools">
        <button className="icon-btn" title={t('changes.refresh')} onClick={p.onRefresh}>
          <MenuIcon name="refresh" />
        </button>
        <button
          className="icon-btn"
          title={t('changes.view.title')}
          aria-haspopup="menu"
          onClick={() => void openViewMenu()}
        >
          <MenuIcon name="eye" />
        </button>
        <span className="git-tools-sep" />
        <button className="icon-btn" title={t('changes.expandAll')} onClick={() => setShut(new Set())}>
          <MenuIcon name="expand" />
        </button>
        <button className="icon-btn" title={t('changes.collapseAll')} onClick={collapseAll}>
          <MenuIcon name="collapse" />
        </button>
      </div>
      {sections.map((s) => {
        const checks = view.areas === 'check' && s.id !== 'conflict'
        const entriesOf = (files: string[]): ChangeEntry[] => files.map((f) => s.byPath.get(f)!)
        const title = t(`changes.section.${s.id}`)
        return (
          <section key={s.id} className="git-section">
            <SectionHead
              title={title}
              count={s.entries.length}
              bad={s.id === 'conflict'}
              open={!shut.has(s.id)}
              onToggle={() => toggle(s.id)}
              check={checks && check(s.entries, title)}
            >
              {s.id === 'staged' && (
                <Action title={t('changes.unstageAll')} onClick={() => unstage([...s.byPath.keys()])}>
                  −
                </Action>
              )}
              {(s.id === 'unstaged' || s.id === 'untracked') && (
                <Action title={t('changes.stageAll')} onClick={() => stage([...s.byPath.keys()])}>
                  ＋
                </Action>
              )}
              {openPaths(s.entries).length > 0 && (
                <Action title={t('changes.more')} onClick={() => void sectionMenu(s.entries)}>
                  ⋯
                </Action>
              )}
            </SectionHead>
            {!shut.has(s.id) &&
              listRows([...s.byPath.keys()], by, shutIn(s.id)).map((row) => {
                if (row.kind !== 'file')
                  return (
                    <FolderRow
                      key={row.key}
                      row={row}
                      open={!shut.has(`${s.id}|${row.key}`)}
                      onToggle={() => toggle(`${s.id}|${row.key}`)}
                      check={checks && check(entriesOf(row.files), row.name)}
                      actions={s.id !== 'conflict' && actions(entriesOf(row.files))}
                    />
                  )
                const e = s.byPath.get(row.path)!
                const c = e.change
                const kk = kindKey(c.kind)
                return (
                  <FileRow
                    key={row.path}
                    path={row.path}
                    kind={c.kind}
                    depth={row.depth}
                    showDir={!view.dir}
                    active={p.selected?.path === c.path && p.selected.area === c.area}
                    title={`${c.origPath ? `${c.origPath} → ` : ''}${c.path} · ${kk ? t(`changes.kind.${kk}`) : c.kind}${e.checked === 'mixed' ? ` · ${t('changes.partly')}` : ''}`}
                    onSelect={() => p.onSelect(c)}
                    onOpen={c.kind === 'D' ? undefined : () => p.onOpenFile(joinPath(wd.path, c.path))}
                    check={checks && check([e], splitPath(row.path).name)}
                    actions={c.area === 'conflict' ? conflictActions(c) : actions([e])}
                  />
                )
              })}
          </section>
        )
      })}
      {ignoredPaths.length > 0 && (
        <section className="git-section">
          <SectionHead
            title={t('changes.section.ignored')}
            count={ignoredPaths.length}
            open={!shut.has('ignored')}
            onToggle={() => toggle('ignored')}
          />
          {!shut.has('ignored') &&
            listRows(ignoredPaths, by, shutIn('ignored')).map((row) =>
              row.kind === 'file' ? (
                <FileRow
                  key={row.path}
                  path={row.path}
                  kind="I"
                  folder={ignoredDirs.has(row.path)}
                  depth={row.depth}
                  showDir={!view.dir}
                  title={row.path}
                  onOpen={() => p.onOpenFile(joinPath(wd.path, row.path))}
                />
              ) : (
                <FolderRow
                  key={row.key}
                  row={row}
                  open={!shut.has(`ignored|${row.key}`)}
                  onToggle={() => toggle(`ignored|${row.key}`)}
                />
              ),
            )}
        </section>
      )}
    </>
  )
}

/** Dateien eines Commits in derselben Ordnung (ohne Module: die kennt nur der heutige Stand). */
export function CommitFiles({
  files,
  current,
  onSelect,
}: {
  files: { path: string; origPath?: string | null; kind: string }[]
  current: string | null
  onSelect(path: string): void
}): React.JSX.Element {
  const { dir } = useChangesView()
  const [shut, setShut] = useState<ReadonlySet<string>>(() => new Set())
  const byPath = new Map(files.map((f) => [f.path, f]))
  return (
    <>
      {listRows([...byPath.keys()], { module: false, dir, modules: [], root: '' }, shut).map((row) => {
        if (row.kind !== 'file')
          return (
            <FolderRow
              key={row.key}
              row={row}
              open={!shut.has(row.key)}
              onToggle={() =>
                setShut((cur) => {
                  const next = new Set(cur)
                  if (!next.delete(row.key)) next.add(row.key)
                  return next
                })
              }
            />
          )
        const f = byPath.get(row.path)!
        return (
          <FileRow
            key={f.path}
            path={f.path}
            kind={f.kind}
            depth={row.depth}
            showDir={!dir}
            active={f.path === current}
            title={f.origPath ? `${f.origPath} → ${f.path}` : f.path}
            onSelect={() => onSelect(f.path)}
          />
        )
      })}
    </>
  )
}

function SectionHead(p: {
  title: string
  count: number
  bad?: boolean
  open: boolean
  onToggle(): void
  check?: React.ReactNode
  children?: React.ReactNode
}): React.JSX.Element {
  const { t } = useTranslation('git')
  return (
    <div className="git-row git-area" onClick={p.onToggle}>
      <Chevron open={p.open} />
      {p.check}
      <span className="git-area-title">{p.title}</span>
      <span className={p.bad ? 'side-badge git-bad' : 'git-count'}>
        {p.bad ? p.count : t('changes.fileCount', { count: p.count })}
      </span>
      <span className="side-spacer" />
      {p.children}
    </div>
  )
}

function FolderRow(p: {
  row: Exclude<ListRow, { kind: 'file' }>
  open: boolean
  onToggle(): void
  check?: React.ReactNode
  actions?: React.ReactNode
}): React.JSX.Element {
  const { t } = useTranslation('git')
  const { row } = p
  return (
    <div
      className="tree-row git-row git-change-dir"
      style={{ paddingLeft: 10 + (row.depth + 1) * INDENT }}
      onClick={p.onToggle}
      title={row.key.slice(2) || row.name}
    >
      <Chevron open={p.open} />
      {p.check}
      <span className="git-folder">
        <MenuIcon name={row.kind === 'module' ? 'layers' : 'folder'} />
      </span>
      <span className="git-folder-name">{row.name}</span>
      <span className="git-count">{t('changes.fileCount', { count: row.files.length })}</span>
      <span className="side-spacer" />
      {p.actions && <span className="git-row-actions">{p.actions}</span>}
    </div>
  )
}

function FileRow(p: {
  path: string
  /** git-Kennbuchstabe; `I` = ignoriert. */
  kind: string
  folder?: boolean
  depth: number
  showDir: boolean
  active?: boolean
  title: string
  onSelect?(): void
  onOpen?(): void
  check?: React.ReactNode
  actions?: React.ReactNode
}): React.JSX.Element {
  const { t } = useTranslation('git')
  const { folder } = p
  const { name, dir } = splitPath(p.path)
  const icon = fileIcon(p.path)
  const open = folder ? undefined : p.onOpen
  return (
    <div
      className={`tree-row git-row git-change ${p.kind === 'I' ? 'ignored' : `mark-${p.kind === '!' ? 'D' : p.kind}`} ${p.active ? 'active' : ''}`}
      // Ohne Pfeil: so steht das Häkchen unter dem des Ordners, eine Stufe tiefer.
      style={{ paddingLeft: 28 + (p.depth + 1) * INDENT }}
      onClick={p.onSelect}
      onDoubleClick={open}
      title={p.title}
    >
      {p.check}
      {folder ? (
        <span className="git-folder">
          <MenuIcon name="folder" />
        </span>
      ) : (
        <span className="file-icon" style={{ color: icon.color }}>
          {icon.glyph}
        </span>
      )}
      <span className="tree-name">
        {name}
        {p.showDir && dir && <span className="git-dir"> {dir}</span>}
      </span>
      <span className="git-row-actions">
        {open && (
          <Action title={t('changes.openInEditor')} onClick={open}>
            ↗
          </Action>
        )}
        {p.actions}
      </span>
      {p.kind !== 'I' && <span className="tree-mark">{p.kind === 'U' ? 'N' : p.kind}</span>}
    </div>
  )
}

const Chevron = ({ open }: { open: boolean }): React.JSX.Element => (
  <span className={`chev-icon ${open ? 'open' : ''}`}>›</span>
)

/** Häkchen mit drittem Zustand „teilweise“. */
function Check({
  state,
  label,
  onChange,
}: {
  state: ChangeEntry['checked']
  label: string
  onChange(): void
}): React.JSX.Element {
  const ref = useRef<HTMLInputElement>(null)
  useEffect(() => {
    if (ref.current) ref.current.indeterminate = state === 'mixed'
  }, [state])
  return (
    <input
      ref={ref}
      type="checkbox"
      className="git-check"
      checked={state === 'on'}
      title={label}
      aria-label={label}
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onChange={onChange}
    />
  )
}

function Action({
  title,
  word,
  onClick,
  children,
}: {
  title: string
  word?: boolean
  onClick(): void
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <button
      className={`icon-btn ${word ? 'git-word' : ''}`}
      title={title}
      onClick={(e) => {
        e.stopPropagation()
        onClick()
      }}
    >
      {children}
    </button>
  )
}
