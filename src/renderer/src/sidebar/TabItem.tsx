import { useEffect, useRef, useState } from 'react'
import type { TabState } from '@shared/types'
import { dotState, formatTokens, isShell, shortPath, tabName, tabShortcut } from '../format'
import { ToolIcon } from './ToolIcon'

interface Props {
  tab: TabState
  index: number
  active: boolean
  home: string
  renaming: boolean
  onSelect(): void
  onClose(): void
  onRenameStart(): void
  onRenameEnd(name: string | null | undefined): void
  onDragStart(e: React.DragEvent): void
  onDrop(e: React.DragEvent): void
}

export function TabItem(p: Props): React.JSX.Element {
  const { tab, home } = p
  const name = tabName(tab, home)
  const [dragOver, setDragOver] = useState(false)

  const tokens = tab.claude?.tokens
  const showProcess = tab.tool === 'none' && !isShell(tab.process)

  return (
    <li
      className={`tab ${p.active ? 'active' : ''} ${dragOver ? 'drag-over' : ''}`}
      onMouseDown={(e) => e.button === 0 && p.onSelect()}
      onAuxClick={(e) => e.button === 1 && p.onClose()}
      onDoubleClick={p.onRenameStart}
      onContextMenu={(e) => {
        e.preventDefault()
        window.pitstop.showTabMenu(tab.id)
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
          title="Tab schließen"
          onMouseDown={(e) => e.stopPropagation()}
          onClick={p.onClose}
        >
          ×
        </button>
      </div>
      {(shortPath(tab.cwd, home) !== name || showProcess) && (
        <div className="tab-meta">
          {shortPath(tab.cwd, home) !== name && <span className="path">{shortPath(tab.cwd, home)}</span>}
          {showProcess && <span className="proc">{tab.process}</span>}
        </div>
      )}
      {(tab.git || tokens || tab.pendingResume || tab.claude) && (
        <div className="tab-meta">
          {tab.git?.branch && <span className="branch">⎇ {tab.git.branch}</span>}
          {tab.git?.worktree && <span className="worktree">⑂ {tab.git.worktree}</span>}
          {tab.pendingResume && !tab.claude && <span className="pending">setzt fort…</span>}
          {(tab.claude?.status === 'waiting' || tab.claude?.status === 'blocked') && (
            <span className="asks">
              {tab.claude.waitingFor === 'permission prompt' ? '? Freigabe' : '? wartet'}
            </span>
          )}
          {tab.unseen === 'done' && tab.claude?.status === 'idle' && (
            <span className="done-badge">✓ fertig</span>
          )}
          {tokens && (
            <span
              className="tokens"
              title={`Kontext ${tokens.context.toLocaleString('de-DE')} · Output ${tokens.output.toLocaleString('de-DE')} · gesamt ${tokens.total.toLocaleString('de-DE')} Tokens`}
            >
              {formatTokens(tokens.context)} ctx · {formatTokens(tokens.output)} out
            </span>
          )}
        </div>
      )}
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
