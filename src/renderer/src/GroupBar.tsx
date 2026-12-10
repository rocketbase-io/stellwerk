import { useState } from 'react'
import type { AppState, TabState } from '@shared/types'
import { groupMessages, hhmm, type GroupMessage } from '@shared/peers'
import { dotState, tabName } from './format'

const STATUS: Record<string, string> = {
  busy: 'arbeitet',
  idle: 'bereit',
  waiting: 'wartet',
  blocked: 'wartet',
}

function statusLabel(t: TabState): string {
  if (t.claude) return STATUS[t.claude.status] ?? t.claude.status
  return t.tool !== 'none' ? t.tool : 'Shell'
}

/** Kopfzeile über dem Terminal: andere Tabs der Gruppe und was ihre Claude-Sessions miteinander absprechen. */
export function GroupBar({ app, home }: { app: AppState; home: string }): React.JSX.Element | null {
  const [open, setOpen] = useState(false)
  const active = app.tabs.find((t) => t.id === app.activeTabId)
  const group = active?.groupId ? app.groups.find((g) => g.id === active.groupId) : null
  if (!active || !group) return null
  const members = app.tabs.filter((t) => t.groupId === group.id)
  const others = members.filter((t) => t.id !== active.id)
  if (others.length === 0) return null

  const messages = groupMessages(members)
  const agreements = messages.filter((m) => m.agreement)
  const last = messages.at(-1)

  return (
    <div className={`group-bar ${open ? 'open' : ''}`}>
      <div className="group-bar-row">
        <span className="group-bar-name" title={group.cwd}>
          {group.name}
        </span>
        <div className="group-peers">
          {others.map((t) => {
            const sameDir = Boolean(active.claude && t.claude && t.cwd === active.cwd)
            return (
              <button
                key={t.id}
                className="peer-chip"
                title={`${t.cwd}${t.git?.branch ? `  ⎇ ${t.git.branch}` : ''}`}
                onClick={() => window.pitstop.setActiveTab(t.id)}
              >
                <span className={`dot dot-${dotState(t)}`} />
                <span className="peer-name">{tabName(t, home)}</span>
                <span className="peer-status">{statusLabel(t)}</span>
                {t.git?.branch && <span className="branch">⎇ {t.git.branch}</span>}
                {sameDir && (
                  <span className="same-dir" title="Arbeitet im selben Ordner wie dieser Tab">
                    gleicher Ordner
                  </span>
                )}
              </button>
            )
          })}
        </div>
        {messages.length > 0 && (
          <button
            className="group-msgs-toggle"
            onClick={() => setOpen(!open)}
            title="Absprachen und Nachrichten"
          >
            {agreements.length > 0 && <span className="agree-count">✓ {agreements.length}</span>}
            <span>✉ {messages.length}</span>
            {!open && last && (
              <span className="last-msg">
                {last.from}: {firstLine(last.text)}
              </span>
            )}
            <span className="chev">{open ? '▴' : '▾'}</span>
          </button>
        )}
      </div>
      {open && (
        <div className="group-msgs">
          {agreements.length > 0 && (
            <section>
              <h4>Vereinbart</h4>
              {agreements.map((m, i) => (
                <MessageRow key={`a${i}`} m={m} />
              ))}
            </section>
          )}
          <section>
            <h4>Nachrichten</h4>
            {messages
              .slice(-30)
              .reverse()
              .map((m, i) => (
                <MessageRow key={`m${i}`} m={m} />
              ))}
          </section>
        </div>
      )}
    </div>
  )
}

const firstLine = (text: string): string => text.split('\n')[0]

function MessageRow({ m }: { m: GroupMessage }): React.JSX.Element {
  const [full, setFull] = useState(false)
  return (
    <div className={`msg ${m.agreement ? 'agreement' : ''}`} onClick={() => setFull(!full)}>
      <span className="msg-time">{hhmm(m.at)}</span>
      <span className="msg-route">
        {m.from} → {m.to}
      </span>
      <span className={`msg-text ${full ? 'full' : ''}`}>{full ? m.text : firstLine(m.text)}</span>
    </div>
  )
}
