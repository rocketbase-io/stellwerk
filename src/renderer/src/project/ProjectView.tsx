import { useState } from 'react'
import type { AppState, TabGroup } from '@shared/types'
import { shortPath } from '../format'
import { TimesPanel, type TimesMode } from '../time/TimesPanel'

type Tab = TimesMode | 'settings'
const TAB_KEY = 'stellwerk.projectTab'

const TABS: { id: Tab; label: string }[] = [
  { id: 'calendar', label: 'Zeiten' },
  { id: 'report', label: 'Report' },
  { id: 'settings', label: 'Einstellungen' },
]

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
  const [tab, setTabState] = useState<Tab>(() => (localStorage.getItem(TAB_KEY) as Tab | null) ?? 'calendar')
  const setTab = (t: Tab): void => {
    setTabState(t)
    localStorage.setItem(TAB_KEY, t)
  }
  return (
    <div className={`project-view ${visible ? '' : 'away'}`}>
      <SubTabs tabs={TABS} value={tab} onChange={setTab} title={group.name} />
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
  const [tab, setTab] = useState<TimesMode>('calendar')
  return (
    <div className={`project-view ${visible ? '' : 'away'}`}>
      <SubTabs<TimesMode>
        tabs={[
          { id: 'calendar', label: 'Kalender' },
          { id: 'report', label: 'Report' },
        ]}
        value={tab}
        onChange={setTab}
        title="Alle Projekte"
      />
      <TimesPanel app={app} mode={tab} onOpenProject={onOpenProject} />
    </div>
  )
}

function SubTabs<T extends string>({
  tabs,
  value,
  onChange,
  title,
}: {
  tabs: { id: T; label: string }[]
  value: T
  onChange(t: T): void
  title: string
}): React.JSX.Element {
  return (
    <nav className="sub-tabs">
      <span className="sub-title">{title}</span>
      {tabs.map((t) => (
        <button key={t.id} className={value === t.id ? 'on' : ''} onClick={() => onChange(t.id)}>
          {t.label}
        </button>
      ))}
    </nav>
  )
}

function ProjectSettings({ group, home }: { group: TabGroup; home: string }): React.JSX.Element {
  const [name, setName] = useState(group.name)
  const [description, setDescription] = useState(group.description)
  const [saved, setSaved] = useState(false)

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
        <h2>Projekt</h2>
        <label className="field">
          <span>Name</span>
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder={group.name} />
          <small>So heißt die Gruppe links in der Seitenleiste und in der Zeiterfassung.</small>
        </label>
        <label className="field">
          <span>Beschreibung</span>
          <textarea
            rows={5}
            value={description}
            placeholder="Worum geht es in diesem Projekt? Hilft auch Claude beim Zusammenfassen der Zeiten."
            onChange={(e) => setDescription(e.target.value)}
          />
        </label>
        <div className="field">
          <span>Ordner</span>
          <code className="settings-path" title={group.cwd}>
            {shortPath(group.cwd, home)}
          </code>
          <small>Ändern über Rechtsklick auf die Gruppe → „Projektordner ändern…“.</small>
        </div>
        <div className="settings-actions">
          <button type="submit" className="btn primary" disabled={!dirty || !name.trim()}>
            Speichern
          </button>
          {saved && <span className="saved">gespeichert ✓</span>}
        </div>
      </form>
    </div>
  )
}
