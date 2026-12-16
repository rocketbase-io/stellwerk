import { useState } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import type { AppState, TabGroup } from '@shared/types'
import { useHeaderSlot } from '../ContentHeader'
import { shortPath } from '../format'
import { TimesPanel, type TimesMode } from '../time/TimesPanel'

type Tab = TimesMode | 'settings'
const TAB_KEY = 'stellwerk.projectTab'

const TABS: Tab[] = ['calendar', 'report', 'settings']

/** Hauptfenster-Sicht eines Projekts (Gruppe): Zeiten, Report, Einstellungen. */
export function ProjectView({
  app,
  group,
  home,
  visible,
}: {
  app: AppState
  group: TabGroup
  home: string
  visible: boolean
}): React.JSX.Element {
  const { t } = useTranslation('time')
  const [tab, setTabState] = useState<Tab>(() => (localStorage.getItem(TAB_KEY) as Tab | null) ?? 'calendar')
  const setTab = (t: Tab): void => {
    setTabState(t)
    localStorage.setItem(TAB_KEY, t)
  }
  return (
    <div className={`project-view ${visible ? '' : 'away'}`}>
      <SubTabs
        tabs={TABS.map((id) => ({ id, label: t(`project.tabs.${id}`) }))}
        value={tab}
        onChange={setTab}
      />
      {tab === 'settings' ? (
        <ProjectSettings key={`${group.id}|${group.name}|${group.description}`} group={group} home={home} />
      ) : (
        <TimesPanel key={group.id} app={app} groupId={group.id} mode={tab} />
      )}
    </div>
  )
}

/** Gesamtübersicht über alle Projekte (aus der Seitenleiste). */
export function AllTimesView({
  app,
  visible,
  onOpenProject,
}: {
  app: AppState
  visible: boolean
  onOpenProject(groupId: string): void
}): React.JSX.Element {
  const { t } = useTranslation('time')
  const [tab, setTab] = useState<TimesMode>('calendar')
  return (
    <div className={`project-view ${visible ? '' : 'away'}`}>
      <SubTabs<TimesMode>
        tabs={[
          { id: 'calendar', label: t('project.tabs.calendarAll') },
          { id: 'report', label: t('project.tabs.report') },
        ]}
        value={tab}
        onChange={setTab}
      />
      <TimesPanel app={app} mode={tab} onOpenProject={onOpenProject} />
    </div>
  )
}

/**
 * Unterreiter einer Sicht ohne eigenen Reiter. Sie stehen in der Kopfzeile neben „Zurück“ und dem Titel
 * (`useHeaderSlot` in ContentHeader) – eine eigene Zeile darunter würde den Titel nur wiederholen.
 */
function SubTabs<T extends string>({
  tabs,
  value,
  onChange,
}: {
  tabs: { id: T; label: string }[]
  value: T
  onChange(t: T): void
}): React.JSX.Element | null {
  const slot = useHeaderSlot()
  if (!slot) return null
  return createPortal(
    <nav className="sub-tabs">
      {tabs.map((x) => (
        <button key={x.id} className={value === x.id ? 'on' : ''} onClick={() => onChange(x.id)}>
          {x.label}
        </button>
      ))}
    </nav>,
    slot,
  )
}

function ProjectSettings({ group, home }: { group: TabGroup; home: string }): React.JSX.Element {
  const [name, setName] = useState(group.name)
  const [description, setDescription] = useState(group.description)
  const [saved, setSaved] = useState(false)
  const { t } = useTranslation('time')

  const dirty = name.trim() !== group.name || description !== group.description
  const save = (): void => {
    if (!name.trim()) return
    window.stellwerk.updateGroup(group.id, { name: name.trim(), description })
    setSaved(true)
    setTimeout(() => setSaved(false), 1500)
  }

  return (
    <div className="settings">
      <form
        className="settings-card"
        onSubmit={(e) => {
          e.preventDefault()
          save()
        }}
      >
        <h2>{t('project.heading')}</h2>
        <label className="field">
          <span>{t('project.name')}</span>
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder={group.name} />
          <small>{t('project.nameHint')}</small>
        </label>
        <label className="field">
          <span>{t('project.description')}</span>
          <textarea
            rows={5}
            value={description}
            placeholder={t('project.descriptionPlaceholder')}
            onChange={(e) => setDescription(e.target.value)}
          />
        </label>
        <div className="field">
          <span>{t('project.folder')}</span>
          <code className="settings-path" title={group.cwd}>
            {shortPath(group.cwd, home)}
          </code>
          <small>{t('project.folderHint')}</small>
        </div>
        <div className="settings-actions">
          <button type="submit" className="btn primary" disabled={!dirty || !name.trim()}>
            {t('project.save')}
          </button>
          {saved && <span className="saved">{t('project.saved')}</span>}
        </div>
      </form>
    </div>
  )
}
