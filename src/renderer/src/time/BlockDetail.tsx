import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { locale, t as tr } from '@shared/i18n'
import { formatHours, hhmm, unionMs } from '@shared/time'
import type { AppState, TimeBlock } from '@shared/types'
import { kindLabel } from './stats'
import { KIND_COLOR, projectColor } from './useTimeBlocks'

const dateLabel = (t: number): string =>
  new Date(t).toLocaleDateString(locale(), { weekday: 'long', day: 'numeric', month: 'long' })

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
  const { t } = useTranslation('time')
  const group = app.groups.find((g) => g.id === b.groupId)
  const members = b.members ?? []
  return (
    <aside className="time-detail" onKeyDown={(e) => e.key === 'Escape' && onClose()}>
      <header className="td-head">
        <span
          className="td-kind"
          style={{ '--c': projectColor(app.groups, b.groupId) } as React.CSSProperties}
        >
          {t('detail.bundleKind', { count: members.length })}
        </span>
        {b.open && <span className="td-live">{t('detail.running')}</span>}
        <button className="td-close" title={t('detail.close')} onClick={onClose}>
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
          {t('detail.agentSessions', {
            hours: formatHours(b.agentMs),
            count: new Set(members.map((m) => m.sessionId)).size,
          })}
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
              title={kindLabel(m.kind)}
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
  const { t } = useTranslation('time')
  const [title, setTitle] = useState(b.title)
  const [description, setDescription] = useState(b.description)
  const [topic, setTopic] = useState(b.topic ?? '')

  const group = app.groups.find((g) => g.id === b.groupId)
  const save = (patch: Parameters<typeof window.stellwerk.timeEdit>[1]): void =>
    void window.stellwerk.timeEdit(b.id, patch)

  const openTab = b.sessionId
    ? app.tabs.find((t) => t.claude?.sessionId === b.sessionId || t.pendingResume === b.sessionId)
    : undefined
  /** Das Transcript liegt hier nicht (aufgeräumt oder auf einem anderen Gerät): fortsetzen ginge ins Leere. */
  const gone = Boolean(b.sessionId) && !b.transcript && !openTab
  const openSession = (): void => {
    if (!b.sessionId) return
    const open = openTab
    if (open) window.stellwerk.setActiveTab(open.id)
    else
      void window.stellwerk.createTab({ resumeSessionId: b.sessionId, groupId: b.groupId, cwd: group?.cwd })
  }

  return (
    <aside className="time-detail" onKeyDown={(e) => e.key === 'Escape' && onClose()}>
      {onBack && (
        <button className="link td-back" onClick={onBack}>
          {t('detail.back')}
        </button>
      )}
      <header className="td-head">
        <span className="td-kind" style={{ '--c': KIND_COLOR[b.kind] } as React.CSSProperties}>
          {kindLabel(b.kind)}
        </span>
        {b.open && <span className="td-live">{t('detail.running')}</span>}
        <button className="td-close" title={t('detail.close')} onClick={onClose}>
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
        <dt>{t('detail.project')}</dt>
        <dd>
          <span className="td-dot" style={{ background: projectColor(app.groups, b.groupId) }} />
          {onOpenProject && group ? (
            <button className="link" title={t('openProject')} onClick={() => onOpenProject(group.id)}>
              {group.name}
            </button>
          ) : (
            (group?.name ?? '–')
          )}
        </dd>
        <dt>{t('detail.topic')}</dt>
        <dd>
          <input
            className="td-topic"
            list="time-topics"
            placeholder={t('detail.noTopic')}
            value={topic}
            onChange={(e) => setTopic(e.target.value)}
            onBlur={() => topic !== (b.topic ?? '') && save({ topic: topic || null })}
            onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
          />
          <datalist id="time-topics">
            {topics.map((x) => (
              <option key={x} value={x} />
            ))}
          </datalist>
        </dd>
        {b.device && (
          <>
            <dt>{t('detail.device')}</dt>
            <dd>{b.device}</dd>
          </>
        )}
        {b.kind !== 'manual' && (
          <>
            <dt>Claude</dt>
            <dd>
              {t('detail.worked', { hours: formatHours(b.agentMs) })} ·{' '}
              {t('detail.prompts', { count: b.prompts })}
              {b.files > 0 && ` · ${t('detail.files', { count: b.files })}`}
            </dd>
          </>
        )}
      </dl>

      <textarea
        className="td-desc"
        value={description}
        placeholder={t('detail.description')}
        rows={5}
        onChange={(e) => setDescription(e.target.value)}
        onBlur={() => description !== b.description && save({ description })}
      />
      {b.kind !== 'manual' && (
        <div className="td-source">
          <span>{t(`source.${b.source}`)}</span>
          {b.device ? null : b.source !== 'auto' ? (
            <button className="link" onClick={() => save({ reset: true })}>
              {t('detail.resummarize')}
            </button>
          ) : (
            !b.open && <span className="td-pending">{t('detail.pending')}</span>
          )}
        </div>
      )}

      {b.commits.length > 0 && (
        <section className="td-commits">
          <h4>{t('detail.commits')}</h4>
          {b.commits.map((c) => (
            <div key={c.hash} className="td-commit" title={c.hash}>
              <code>{c.hash.slice(0, 7)}</code>
              <span>{c.subject}</span>
            </div>
          ))}
        </section>
      )}

      {gone && (
        <p className="td-note">
          {b.device
            ? t('detail.otherDevice', { device: b.device })
            : t('detail.noTranscript', { menu: tr('app:menu.keepTranscripts') })}
        </p>
      )}
      <footer className="td-actions">
        {b.sessionId && (
          <button className="btn" disabled={gone} onClick={openSession}>
            {t('detail.openSession')}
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
            {t('detail.delete')}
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
  const { t } = useTranslation('time')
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
      title: title || t('manual.defaultTitle'),
      description,
      topic: topic || null,
    })
    onDone(id)
  }

  return (
    <aside className="time-detail" onKeyDown={(e) => e.key === 'Escape' && onDone(null)}>
      <header className="td-head">
        <span className="td-kind" style={{ '--c': KIND_COLOR.manual } as React.CSSProperties}>
          {t('draft.title')}
        </span>
        <button className="td-close" title={t('draft.cancel')} onClick={() => onDone(null)}>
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
          placeholder={t('draft.placeholder')}
          value={title}
          onChange={(e) => setTitle(e.target.value)}
        />
        {!groupId && (
          <label className="td-field">
            <span>{t('draft.project')}</span>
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
          <span>{t('draft.topic')}</span>
          <input
            list="time-topics-new"
            placeholder={t('draft.optional')}
            value={topic}
            onChange={(e) => setTopic(e.target.value)}
          />
          <datalist id="time-topics-new">
            {topics.map((x) => (
              <option key={x} value={x} />
            ))}
          </datalist>
        </label>
        <textarea
          className="td-desc"
          placeholder={t('draft.description')}
          rows={4}
          value={description}
          onChange={(e) => setDescription(e.target.value)}
        />
        <footer className="td-actions">
          <button type="submit" className="btn primary" disabled={!gid}>
            {t('draft.submit')}
          </button>
          <button type="button" className="btn" onClick={() => onDone(null)}>
            {t('draft.cancel')}
          </button>
        </footer>
      </form>
    </aside>
  )
}
