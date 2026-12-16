import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { AppState, TabState } from '@shared/types'
import { groupMessages, hhmm, type GroupMessage } from '@shared/peers'
import { dotState, tabName } from './format'

/** Claude-Status → Schlüssel unter `groupBar.status`. */
const STATUS = { busy: 'busy', idle: 'idle', waiting: 'waiting', blocked: 'waiting' } as const
const statusKey = (s: string): (typeof STATUS)[keyof typeof STATUS] | null =>
  s in STATUS ? STATUS[s as keyof typeof STATUS] : null

/**
 * Rechter Teil der Kopfzeile: die anderen Claude-Sessions derselben Gruppe (verbunden = sie
 * wissen voneinander und können sich abstimmen) und ihre Nachrichten untereinander (als Ausklapper).
 * Bewusst knapp: je Session nur der Statuspunkt, Name/Status/Branch stehen im Tooltip. Text bekommt ein
 * Punkt erst bei einem Konflikt – das ist die einzige Angabe hier, die Aufmerksamkeit braucht.
 */
export function GroupBar({ app, home }: { app: AppState; home: string }): React.JSX.Element | null {
  const { t } = useTranslation('shell')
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
        {peers.length > 0 && (
          <div
            className="group-peers"
            role="group"
            aria-label={t('groupBar.connected')}
            title={t('groupBar.labelTitle', { name: group.name })}
          >
            {peers.map((t) => (
              <PeerChip key={t.id} t={t} active={active} home={home} />
            ))}
          </div>
        )}

        {messages.length > 0 && (
          <button
            className={`group-msgs-toggle ${open ? 'open' : ''}`}
            onClick={() => setOpen(!open)}
            title={open ? t('groupBar.hideMessages') : t('groupBar.showMessages')}
            aria-label={t('groupBar.messages')}
            aria-expanded={open}
          >
            <MessagesIcon />
            <span>{messages.length}</span>
            {agreements.length > 0 && (
              <span className="agree-count" title={t('groupBar.agreementsOf')}>
                ✓ {agreements.length}
              </span>
            )}
          </button>
        )}
      </div>

      {open && (
        <div className="group-msgs">
          {agreements.length > 0 && (
            <section>
              <h4>{t('groupBar.agreements')}</h4>
              {agreements.map((m, i) => (
                <MessageRow key={`a${i}`} m={m} />
              ))}
            </section>
          )}
          <section>
            <h4>{t('groupBar.history')}</h4>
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
  const { t: tr } = useTranslation('shell')
  const key = t.claude ? statusKey(t.claude.status) : null
  const status = t.claude ? (key ? tr(`groupBar.status.${key}`) : t.claude.status) : ''
  const branch = t.git?.branch ?? null
  // Echter Konflikt: offene Dateien, die diese und die aktive Session beide geändert haben.
  const shared = active.conflicts
    .filter((c) => c.peerTabIds.includes(t.id))
    .map((c) => relPath(c.file, active.cwd))
  const tip = [
    `${tabName(t, home)} – ${status}`,
    `${t.cwd}${branch ? `  ⎇ ${branch}` : ''}`,
    shared.length > 0 ? `${tr('groupBar.bothChanged')}\n${shared.map((f) => `  ${f}`).join('\n')}` : null,
    tr('groupBar.switchTo'),
  ]
    .filter(Boolean)
    .join('\n')

  return (
    <button
      className={`peer-chip ${shared.length > 0 ? 'conflict' : ''}`}
      title={tip}
      aria-label={`${tabName(t, home)} – ${status}`}
      onClick={() => window.stellwerk.setActiveTab(t.id)}
    >
      <span className={`dot dot-${dotState(t)}`} />
      {shared.length > 0 && (
        <span className="conflict-mark">
          ⚠{' '}
          {shared.length === 1 ? shared[0].split('/').pop() : tr('groupBar.files', { count: shared.length })}
        </span>
      )}
    </button>
  )
}

/** Sprechblase für den Nachrichten-Knopf. */
function MessagesIcon(): React.JSX.Element {
  return (
    <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" aria-hidden="true">
      <path
        d="M2.5 3.5h11v7.5H7.2L4.3 13.5V11H2.5z"
        strokeWidth="1.3"
        strokeLinejoin="round"
        strokeLinecap="round"
      />
    </svg>
  )
}

const relPath = (file: string, cwd: string): string =>
  file.startsWith(`${cwd}/`) ? file.slice(cwd.length + 1) : file

const firstLine = (text: string): string => text.split('\n')[0]

function MessageRow({ m }: { m: GroupMessage }): React.JSX.Element {
  const { t } = useTranslation('shell')
  const [full, setFull] = useState(false)
  const multi = m.text.includes('\n') || m.text.length > 120
  return (
    <div
      className={`msg ${m.agreement ? 'agreement' : ''} ${multi ? 'expandable' : ''}`}
      onClick={() => multi && setFull(!full)}
      title={multi && !full ? t('groupBar.expand') : undefined}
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
