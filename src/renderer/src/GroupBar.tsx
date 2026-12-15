import { useState } from 'react'
import type { AppState, TabState } from '@shared/types'
import { groupMessages, hhmm, type GroupMessage } from '@shared/peers'
import { dotState, tabName } from './format'

const STATUS: Record<string, string> = {
  busy: 'arbeitet',
  idle: 'bereit',
  waiting: 'wartet auf dich',
  blocked: 'wartet auf dich',
}

/**
 * Rechter Teil der Kopfzeile: die anderen Claude-Sessions derselben Gruppe (verbunden = sie
 * wissen voneinander und können sich abstimmen) und ihre Nachrichten untereinander (als Ausklapper).
 */
export function GroupBar({ app, home }: { app: AppState; home: string }): React.JSX.Element | null {
  const [open, setOpen] = useState(false)
  const active = app.tabs.find((t) => t.id === app.activeTabId)
  const group = active?.groupId ? app.groups.find((g) => g.id === active.groupId) : null
  if (!active || !group) return null
  const members = app.tabs.filter((t) => t.groupId === group.id)
  const peers = members.filter((t) => t.id !== active.id && t.claude)
  const messages = groupMessages(members)
  if (peers.length === 0 && messages.length === 0) return null

  const agreements = messages.filter((m) => m.agreement)

  return (
    <div className={`group-bar ${open ? 'open' : ''}`}>
      <div className="group-bar-row">
        <span
          className="group-bar-label"
          title={`Claude-Sessions in der Gruppe „${group.name}“ wissen voneinander und können sich abstimmen.`}
        >
          <span className="label-text">Verbundene Sessions</span>
          <span className="label-count">{peers.length}</span>
        </span>

        <div className="group-peers">
          {peers.length === 0 && <span className="peers-none">keine weitere aktiv</span>}
          {peers.map((t) => (
            <PeerChip key={t.id} t={t} active={active} home={home} />
          ))}
        </div>

        {messages.length > 0 && (
          <button
            className={`group-msgs-toggle ${open ? 'open' : ''}`}
            onClick={() => setOpen(!open)}
            title={open ? 'Nachrichten ausblenden' : 'Nachrichten und Absprachen der Sessions anzeigen'}
          >
            <span>Nachrichten</span>
            <span className="label-count">{messages.length}</span>
            {agreements.length > 0 && (
              <span className="agree-count" title="Davon Absprachen">
                ✓ {agreements.length}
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
              <h4>Absprachen</h4>
              {agreements.map((m, i) => (
                <MessageRow key={`a${i}`} m={m} />
              ))}
            </section>
          )}
          <section>
            <h4>Verlauf · neueste zuerst</h4>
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

function PeerChip({ t, active, home }: { t: TabState; active: TabState; home: string }): React.JSX.Element {
  const status = t.claude ? (STATUS[t.claude.status] ?? t.claude.status) : ''
  const branch = t.git?.branch ?? null
  // Echter Konflikt: offene Dateien, die diese und die aktive Session beide geändert haben.
  const shared = active.conflicts
    .filter((c) => c.peerTabIds.includes(t.id))
    .map((c) => relPath(c.file, active.cwd))
  // Branch nur zeigen, wenn er sich vom eigenen unterscheidet – sonst ist er keine Information.
  const otherBranch = branch && branch !== active.git?.branch ? branch : null
  const tip = [
    `${tabName(t, home)} – ${status}`,
    `${t.cwd}${branch ? `  ⎇ ${branch}` : ''}`,
    shared.length > 0
      ? `⚠ Ihr habt beide geändert (noch nicht committet):\n${shared.map((f) => `  ${f}`).join('\n')}`
      : null,
    'Klicken, um zu diesem Tab zu wechseln.',
  ]
    .filter(Boolean)
    .join('\n')

  return (
    <button
      className={`peer-chip ${shared.length > 0 ? 'conflict' : ''}`}
      title={tip}
      onClick={() => window.stellwerk.setActiveTab(t.id)}
    >
      <span className={`dot dot-${dotState(t)}`} />
      <span className="peer-name">{tabName(t, home)}</span>
      <span className="peer-status">{status}</span>
      {otherBranch && <span className="branch">⎇ {otherBranch}</span>}
      {shared.length > 0 && (
        <span className="conflict-mark">
          ⚠ {shared.length === 1 ? shared[0].split('/').pop() : `${shared.length} Dateien`}
        </span>
      )}
    </button>
  )
}

const relPath = (file: string, cwd: string): string =>
  file.startsWith(`${cwd}/`) ? file.slice(cwd.length + 1) : file

const firstLine = (text: string): string => text.split('\n')[0]

function MessageRow({ m }: { m: GroupMessage }): React.JSX.Element {
  const [full, setFull] = useState(false)
  const multi = m.text.includes('\n') || m.text.length > 120
  return (
    <div
      className={`msg ${m.agreement ? 'agreement' : ''} ${multi ? 'expandable' : ''}`}
      onClick={() => multi && setFull(!full)}
      title={multi && !full ? 'Klicken für die ganze Nachricht' : undefined}
    >
      <span className="msg-time">{hhmm(m.at)}</span>
      <span className="msg-route">
        <span className="msg-from">{m.from}</span>
        <span className="msg-arrow">→</span>
        <span className="msg-to">{m.to}</span>
      </span>
      <span className={`msg-text ${full ? 'full' : ''}`}>{full ? m.text : firstLine(m.text)}</span>
    </div>
  )
}
