import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { locale } from '@shared/i18n'
import type { TabState } from '@shared/types'
import { samePath } from '@shared/paths'
import { dotState, formatTokens, isShell, shortPath, tabName, tabShortcut } from '../format'
import { Counts } from '../git/Counts'
import { ToolIcon } from './ToolIcon'
import { WatchBadge } from '../remote/WatchBanner'

interface Props {
  tab: TabState
  index: number
  active: boolean
  home: string
  /** Projektordner der Gruppe (Pfad wird dann nur bei Abweichung gezeigt). */
  groupCwd?: string | null
  renaming: boolean
  onSelect(): void
  onClose(): void
  onRenameStart(): void
  onRenameEnd(name: string | null | undefined): void
  onDragStart(e: React.DragEvent): void
  onDrop(e: React.DragEvent): void
}

export function TabItem(p: Props): React.JSX.Element {
  const { t } = useTranslation('shell')
  const { tab, home } = p
  const name = tabName(tab, home)
  const [dragOver, setDragOver] = useState(false)
  const ref = useRef<HTMLLIElement>(null)
  // Aktiven Tab ins Bild holen (z. B. nach ⌘1–9), wenn die Liste gescrollt ist.
  useEffect(() => {
    if (p.active) ref.current?.scrollIntoView({ block: 'nearest' })
  }, [p.active])

  const tokens = tab.claude?.tokens
  const showProcess = tab.tool === 'none' && !isShell(tab.process)
  // Pfad nur, wenn er etwas sagt: nicht doppelt zum Namen und nicht gleich dem Projektordner der Gruppe.
  const short = shortPath(tab.cwd, home)
  const path = short !== name && !(p.groupCwd && samePath(tab.cwd, p.groupCwd)) ? short : null
  const asks = tab.claude?.status === 'waiting' || tab.claude?.status === 'blocked'

  // Eine Zeile unter dem Namen: Status zuerst (das Wichtigste), dann Branch, dann Tokens.
  const meta: React.JSX.Element[] = []
  if (asks) {
    meta.push(
      <span key="asks" className="asks">
        {tab.claude?.waitingFor === 'permission prompt' ? t('tab.approval') : t('tab.waiting')}
      </span>,
    )
  } else if (tab.unseen === 'done' && tab.claude?.status === 'idle') {
    meta.push(
      <span key="done" className="done-badge">
        {t('tab.done')}
      </span>,
    )
  }
  if (tab.pendingResume && !tab.claude) {
    meta.push(
      <span key="pending" className="pending">
        {t('tab.resuming')}
      </span>,
    )
  }
  if (showProcess) {
    meta.push(
      <span key="proc" className="proc">
        {tab.process}
      </span>,
    )
  }
  if (tab.git?.branch) {
    meta.push(
      <span
        key="branch"
        className="branch"
        title={tab.git.worktree ? t('worktree', { name: tab.git.worktree }) : undefined}
      >
        {tab.git.worktree ? '⑂' : '⎇'} {tab.git.branch}
      </span>,
    )
    if (tab.git.ahead || tab.git.behind)
      meta.push(<Counts key="counts" ahead={tab.git.ahead} behind={tab.git.behind} />)
  }
  if (tokens) {
    meta.push(
      <span
        key="tokens"
        className="tokens"
        title={t('tab.tokens', {
          ctx: tokens.context.toLocaleString(locale()),
          output: tokens.output.toLocaleString(locale()),
          total: tokens.total.toLocaleString(locale()),
        })}
      >
        {formatTokens(tokens.context)}
      </span>,
    )
  }

  return (
    <li
      ref={ref}
      className={`tab ${p.active ? 'active' : ''} ${dragOver ? 'drag-over' : ''}`}
      onMouseDown={(e) => e.button === 0 && p.onSelect()}
      onAuxClick={(e) => e.button === 1 && p.onClose()}
      onDoubleClick={p.onRenameStart}
      onContextMenu={(e) => {
        e.preventDefault()
        window.stellwerk.showTabMenu(tab.id)
      }}
      draggable={!p.renaming}
      onDragStart={p.onDragStart}
      onDragOver={(e) => {
        e.preventDefault()
        setDragOver(true)
      }}
      onDragLeave={() => setDragOver(false)}
      onDrop={(e) => {
        e.stopPropagation()
        setDragOver(false)
        p.onDrop(e)
      }}
      title={tab.cwd}
    >
      <div className="tab-row">
        <span className={`dot dot-${dotState(tab)}`} />
        <ToolIcon tool={tab.tool} />
        {p.renaming ? (
          <RenameInput initial={tab.customName ?? name} onDone={p.onRenameEnd} />
        ) : (
          <span className="tab-name">{name}</span>
        )}
        <span className="tab-key">{tabShortcut(p.index)}</span>
        <button
          className="tab-close"
          title={t('tab.close')}
          onMouseDown={(e) => e.stopPropagation()}
          onClick={p.onClose}
        >
          ×
        </button>
      </div>
      {(path || meta.length > 0) && (
        <div className="tab-meta">
          {path && <span className="path">{path}</span>}
          {meta}
        </div>
      )}
      <WatchBadge tabId={tab.id} />
    </li>
  )
}

export function RenameInput({
  initial,
  onDone,
}: {
  initial: string
  onDone(name: string | null | undefined): void
}): React.JSX.Element {
  const [draft, setDraft] = useState(initial)
  const input = useRef<HTMLInputElement>(null)
  const done = useRef(false)
  const finish = (value: string | null | undefined): void => {
    if (done.current) return
    done.current = true
    // Unverändert = nichts speichern (sonst wird der angezeigte Ordnername festgeschrieben)
    onDone(value === initial ? undefined : value)
  }
  useEffect(() => {
    input.current?.select()
  }, [])
  return (
    <input
      ref={input}
      className="rename"
      value={draft}
      spellCheck={false}
      onChange={(e) => setDraft(e.target.value)}
      onMouseDown={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        if (e.key === 'Enter') finish(draft.trim() || null)
        if (e.key === 'Escape') finish(undefined)
      }}
      onBlur={() => finish(draft.trim() || null)}
    />
  )
}
