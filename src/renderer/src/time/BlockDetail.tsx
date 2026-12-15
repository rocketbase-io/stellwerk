import { useState } from 'react'
import { formatHours, hhmm, unionMs } from '@shared/time'
import type { AppState, TimeBlock } from '@shared/types'
import { KIND_LABEL } from './stats'
import { KIND_COLOR, projectColor } from './useTimeBlocks'

const SOURCE: Record<TimeBlock['source'], string> = {
  auto: 'automatisch erstellt',
  claude: 'von Claude zusammengefasst',
  manual: 'von dir bearbeitet',
}

const dateLabel = (t: number): string =>
  new Date(t).toLocaleDateString('de-DE', { weekday: 'long', day: 'numeric', month: 'long' })

interface Props {
  block: TimeBlock
  app: AppState
  topics: string[]
  onClose(): void
  onSelect(id: string): void
  /** Zurück zur Arbeitsphase, aus der der Block geöffnet wurde. */
  onBack?: () => void
  /** Gesamtübersicht: in die Projekt-Sicht springen. */
  onOpenProject?: (groupId: string) => void
}

/** Seitenpanel zu einem Zeitblock: Texte bearbeiten, Commits, Session öffnen. */
export function BlockDetail(props: Props): React.JSX.Element {
  return props.block.members ? <BundleDetail {...props} /> : <SingleDetail {...props} />
}

/** Gebündelte Arbeitsphase: Überblick und die einzelnen Sessions. */
function BundleDetail({ block: b, app, onClose, onSelect }: Props): React.JSX.Element {
  const group = app.groups.find((g) => g.id === b.groupId)
  const members = b.members ?? []
  return (
    <aside className="time-detail" onKeyDown={(e) => e.key === 'Escape' && onClose()}>
      <header className="td-head">
        <span
          className="td-kind"
          style={{ '--c': projectColor(app.groups, b.groupId) } as React.CSSProperties}
        >
          Arbeitsphase · {members.length} Blöcke
        </span>
        {b.open && <span className="td-live">läuft</span>}
        <button className="td-close" title="Schließen" onClick={onClose}>
          ×
        </button>
      </header>
      <div className="td-bundle-title">{group?.name ?? '–'}</div>
      <div className="td-when">
        <div>{dateLabel(b.start)}</div>
        <div className="td-range">
          {hhmm(b.start)}–{hhmm(b.end)} <span className="td-dur">{formatHours(unionMs(members))}</span>
        </div>
      </div>
      <dl className="td-facts">
        <dt>Claude</dt>
        <dd>
          {formatHours(b.agentMs)} in {new Set(members.map((m) => m.sessionId)).size} Sessions
        </dd>
        {b.commits.length > 0 && (
          <>
            <dt>Commits</dt>
            <dd>{b.commits.length}</dd>
          </>
        )}
      </dl>
      <section className="td-members">
        {members.map((m) => (
          <button key={m.id} className="td-member" onClick={() => onSelect(m.id)}>
            <span
              className="td-member-kind"
              style={{ background: KIND_COLOR[m.kind] }}
              title={KIND_LABEL[m.kind]}
            />
            <span className="td-member-main">
              <span className="td-member-title">{m.title}</span>
              <span className="td-member-meta">
                {hhmm(m.start)}–{hhmm(m.end)} · {formatHours(m.end - m.start)}
                {m.topic && ` · ${m.topic}`}
              </span>
            </span>
          </button>
        ))}
      </section>
    </aside>
  )
}

function SingleDetail({ block: b, app, topics, onClose, onBack, onOpenProject }: Props): React.JSX.Element {
  const [title, setTitle] = useState(b.title)
  const [description, setDescription] = useState(b.description)
  const [topic, setTopic] = useState(b.topic ?? '')

  const group = app.groups.find((g) => g.id === b.groupId)
  const save = (patch: Parameters<typeof window.stellwerk.timeEdit>[1]): void =>
    void window.stellwerk.timeEdit(b.id, patch)

  const openSession = (): void => {
    if (!b.sessionId) return
    const open = app.tabs.find((t) => t.claude?.sessionId === b.sessionId || t.pendingResume === b.sessionId)
    if (open) window.stellwerk.setActiveTab(open.id)
    else
      void window.stellwerk.createTab({ resumeSessionId: b.sessionId, groupId: b.groupId, cwd: group?.cwd })
  }

  return (
    <aside className="time-detail" onKeyDown={(e) => e.key === 'Escape' && onClose()}>
      {onBack && (
        <button className="link td-back" onClick={onBack}>
          ‹ Arbeitsphase
        </button>
      )}
      <header className="td-head">
        <span className="td-kind" style={{ '--c': KIND_COLOR[b.kind] } as React.CSSProperties}>
          {KIND_LABEL[b.kind]}
        </span>
        {b.open && <span className="td-live">läuft</span>}
        <button className="td-close" title="Schließen" onClick={onClose}>
          ×
        </button>
      </header>

      <input
        className="td-title"
        value={title}
        onChange={(e) => setTitle(e.target.value)}
        onBlur={() => title.trim() && title !== b.title && save({ title })}
        onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
      />

      <div className="td-when">
        <div>{dateLabel(b.start)}</div>
        <div className="td-range">
          {hhmm(b.start)}–{hhmm(b.end)} <span className="td-dur">{formatHours(b.end - b.start)}</span>
        </div>
      </div>

      <dl className="td-facts">
        <dt>Projekt</dt>
        <dd>
          <span className="td-dot" style={{ background: projectColor(app.groups, b.groupId) }} />
          {onOpenProject && group ? (
            <button className="link" title="Projekt öffnen" onClick={() => onOpenProject(group.id)}>
              {group.name}
            </button>
          ) : (
            (group?.name ?? '–')
          )}
        </dd>
        <dt>Thema</dt>
        <dd>
          <input
            className="td-topic"
            list="time-topics"
            placeholder="kein Thema"
            value={topic}
            onChange={(e) => setTopic(e.target.value)}
            onBlur={() => topic !== (b.topic ?? '') && save({ topic: topic || null })}
            onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
          />
          <datalist id="time-topics">
            {topics.map((t) => (
              <option key={t} value={t} />
            ))}
          </datalist>
        </dd>
        {b.kind !== 'manual' && (
          <>
            <dt>Claude</dt>
            <dd>
              {formatHours(b.agentMs)} gearbeitet · {b.prompts} {b.prompts === 1 ? 'Prompt' : 'Prompts'}
              {b.files > 0 && ` · ${b.files} ${b.files === 1 ? 'Datei' : 'Dateien'}`}
            </dd>
          </>
        )}
      </dl>

      <textarea
        className="td-desc"
        value={description}
        placeholder="Beschreibung"
        rows={5}
        onChange={(e) => setDescription(e.target.value)}
        onBlur={() => description !== b.description && save({ description })}
      />
      {b.kind !== 'manual' && (
        <div className="td-source">
          <span>{SOURCE[b.source]}</span>
          {b.source !== 'auto' ? (
            <button className="link" onClick={() => save({ reset: true })}>
              neu zusammenfassen
            </button>
          ) : (
            !b.open && <span className="td-pending">Zusammenfassung folgt …</span>
          )}
        </div>
      )}

      {b.commits.length > 0 && (
        <section className="td-commits">
          <h4>Commits</h4>
          {b.commits.map((c) => (
            <div key={c.hash} className="td-commit" title={c.hash}>
              <code>{c.hash.slice(0, 7)}</code>
              <span>{c.subject}</span>
            </div>
          ))}
        </section>
      )}

      <footer className="td-actions">
        {b.sessionId && (
          <button className="btn" onClick={openSession}>
            Session öffnen
          </button>
        )}
        {b.kind === 'manual' && (
          <button
            className="btn danger"
            onClick={() => {
              void window.stellwerk.timeRemoveManual(b.id)
              onClose()
            }}
          >
            Löschen
          </button>
        )}
      </footer>
    </aside>
  )
}

interface DraftProps {
  draft: { start: number; end: number }
  app: AppState
  /** Fest vorgegebene Gruppe (Projekt-Sicht); sonst Auswahl. */
  groupId?: string
  topics: string[]
  onDone(id: string | null): void
}

/** Formular für einen neuen eigenen Eintrag (Meeting, Recherche …). */
export function DraftForm({ draft, app, groupId, topics, onDone }: DraftProps): React.JSX.Element {
  const [gid, setGid] = useState(groupId ?? app.groups[0]?.id ?? '')
  const [title, setTitle] = useState('')
  const [topic, setTopic] = useState('')
  const [description, setDescription] = useState('')

  const submit = async (): Promise<void> => {
    if (!gid) return
    const id = await window.stellwerk.timeAddManual({
      groupId: gid,
      start: draft.start,
      end: draft.end,
      title: title || 'Eigener Eintrag',
      description,
      topic: topic || null,
    })
    onDone(id)
  }

  return (
    <aside className="time-detail" onKeyDown={(e) => e.key === 'Escape' && onDone(null)}>
      <header className="td-head">
        <span className="td-kind" style={{ '--c': KIND_COLOR.manual } as React.CSSProperties}>
          Neuer Eintrag
        </span>
        <button className="td-close" title="Abbrechen" onClick={() => onDone(null)}>
          ×
        </button>
      </header>
      <form
        className="td-form"
        onSubmit={(e) => {
          e.preventDefault()
          void submit()
        }}
      >
        <div className="td-when">
          <div>{dateLabel(draft.start)}</div>
          <div className="td-range">
            {hhmm(draft.start)}–{hhmm(draft.end)}{' '}
            <span className="td-dur">{formatHours(draft.end - draft.start)}</span>
          </div>
        </div>
        <input
          className="td-title"
          autoFocus
          placeholder="Was hast du gemacht?"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
        />
        {!groupId && (
          <label className="td-field">
            <span>Projekt</span>
            <select value={gid} onChange={(e) => setGid(e.target.value)}>
              {app.groups.map((g) => (
                <option key={g.id} value={g.id}>
                  {g.name}
                </option>
              ))}
            </select>
          </label>
        )}
        <label className="td-field">
          <span>Thema</span>
          <input
            list="time-topics-new"
            placeholder="optional"
            value={topic}
            onChange={(e) => setTopic(e.target.value)}
          />
          <datalist id="time-topics-new">
            {topics.map((t) => (
              <option key={t} value={t} />
            ))}
          </datalist>
        </label>
        <textarea
          className="td-desc"
          placeholder="Beschreibung (optional)"
          rows={4}
          value={description}
          onChange={(e) => setDescription(e.target.value)}
        />
        <footer className="td-actions">
          <button type="submit" className="btn primary" disabled={!gid}>
            Eintragen
          </button>
          <button type="button" className="btn" onClick={() => onDone(null)}>
            Abbrechen
          </button>
        </footer>
      </form>
    </aside>
  )
}
