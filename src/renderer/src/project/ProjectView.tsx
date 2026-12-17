import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import type { AppState, TabGroup } from '@shared/types'
import { PROJECT_COLORS, autoInitials, cleanInitials, cleanLogoPath, lastEmoji } from '@shared/project'
import { useHeaderSlot } from '../ContentHeader'
import { shortPath } from '../format'
import { ProjectMark, logoChecked, refreshLogo, useProjectLogo } from './mark'
import { RunSettings } from '../run/RunSettings'
import '../run/run.css'
import { pickImage } from '../dialogs/store'
import { TimesPanel, type TimesMode } from '../time/TimesPanel'

type Tab = TimesMode | 'settings'
const TAB_KEY = 'stellwerk.projectTab'

const TABS: Tab[] = ['calendar', 'report', 'settings']

/**
 * Hauptfenster-Sicht eines Projekts (Gruppe): Zeiten, Report, Einstellungen. Ob die Einstellungen offen sind, weiß
 * `App.tsx` (eigener Menüpunkt); gemerkt wird nur Zeiten oder Report.
 */
export function ProjectView({
  app,
  group,
  home,
  visible,
  settings,
  onSettings,
}: {
  app: AppState
  group: TabGroup
  home: string
  visible: boolean
  settings: boolean
  onSettings(open: boolean): void
}): React.JSX.Element {
  const { t } = useTranslation('time')
  const [mode, setMode] = useState<TimesMode>(() =>
    localStorage.getItem(TAB_KEY) === 'report' ? 'report' : 'calendar',
  )
  const setTab = (t: Tab): void => {
    onSettings(t === 'settings')
    if (t === 'settings') return
    setMode(t)
    localStorage.setItem(TAB_KEY, t)
  }
  return (
    <div className={`project-view ${visible ? '' : 'away'}`}>
      <SubTabs
        tabs={TABS.map((id) => ({ id, label: t(`project.tabs.${id}`) }))}
        value={settings ? 'settings' : mode}
        onChange={setTab}
      />
      {settings ? (
        <ProjectSettings
          key={[
            group.id,
            group.name,
            group.description,
            group.color,
            group.mark,
            group.emoji,
            group.initials,
            group.logo,
            JSON.stringify(group.runs),
          ].join('|')}
          group={group}
          home={home}
        />
      ) : (
        <TimesPanel key={group.id} app={app} groupId={group.id} mode={mode} />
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
  const [color, setColor] = useState(group.color)
  const [mark, setMark] = useState(group.mark)
  const [emoji, setEmoji] = useState(group.emoji)
  const [initials, setInitials] = useState(group.initials)
  const [logo, setLogo] = useState(group.logo)
  const [runs, setRuns] = useState(group.runs)
  const [saved, setSaved] = useState(false)
  const { t } = useTranslation('time')
  // Was als Logo gefunden würde – auch wenn ein anderes Symbol gewählt ist. Ist die angegebene Datei nicht lesbar,
  // liefert Main das automatisch gefundene; `path` verrät, welches es ist.
  const wanted: TabGroup = { ...group, mark: 'logo', logo: cleanLogoPath(logo) }
  const found = useProjectLogo(wanted)
  const logoInvalid = !!wanted.logo && logoChecked(wanted) && found?.path !== wanted.logo
  useEffect(() => {
    void refreshLogo(group, true)
    // Nur beim Öffnen der Einstellungen neu suchen.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [group.id, group.cwd])

  const draft = { name: name.trim() || group.name, color, emoji, initials, logo: wanted.logo }
  const dirty =
    name.trim() !== group.name ||
    description !== group.description ||
    color !== group.color ||
    mark !== group.mark ||
    emoji !== group.emoji ||
    initials !== group.initials ||
    wanted.logo !== group.logo ||
    JSON.stringify(runs) !== JSON.stringify(group.runs)
  const save = (): void => {
    if (!name.trim()) return
    window.stellwerk.updateGroup(group.id, {
      name: name.trim(),
      description,
      color,
      mark,
      emoji,
      initials,
      logo: wanted.logo,
      runs,
    })
    setSaved(true)
    setTimeout(() => setSaved(false), 1500)
  }
  const chooseLogo = async (): Promise<void> => {
    const path = await pickImage(group.id)
    if (!path) return
    setLogo(path)
    setMark('logo')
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
          <span>{t('project.color')}</span>
          <div className="pc-swatches" role="radiogroup" aria-label={t('project.color')}>
            {PROJECT_COLORS.map((c) => (
              <button
                key={c.id}
                type="button"
                role="radio"
                aria-checked={color === c.id}
                className={`pc-swatch ${color === c.id ? 'on' : ''}`}
                data-pc={c.id}
                title={t(`project.colors.${c.id as 'violet'}`)}
                onClick={() => setColor(c.id)}
              />
            ))}
          </div>
          <small>{t('project.colorHint')}</small>
        </div>
        <div className="field">
          <span>{t('project.mark')}</span>
          <div className="pmark-edit">
            <ProjectMark group={group} size="lg" preview={{ ...draft, mark }} />
            <div className="pmark-choices" role="radiogroup" aria-label={t('project.mark')}>
              <label className={`pmark-choice ${mark === 'logo' ? 'on' : ''} ${found ? '' : 'disabled'}`}>
                <input
                  type="radio"
                  name="pmark"
                  checked={mark === 'logo'}
                  disabled={!found}
                  onChange={() => setMark('logo')}
                />
                <ProjectMark
                  group={group}
                  size="md"
                  preview={{ ...draft, mark: found ? 'logo' : 'initials' }}
                />
                <span className="pmark-choice-label">{t('project.markLogo')}</span>
                <small title={found?.path}>{found ? found.path : t('project.logoMissing')}</small>
              </label>
              <label className={`pmark-choice ${mark === 'emoji' ? 'on' : ''}`}>
                <input
                  type="radio"
                  name="pmark"
                  checked={mark === 'emoji'}
                  onChange={() => setMark('emoji')}
                />
                <ProjectMark group={group} size="md" preview={{ ...draft, mark: 'emoji' }} />
                <span className="pmark-choice-label">{t('project.emoji')}</span>
                <input
                  className="pmark-choice-input"
                  value={emoji}
                  aria-label={t('project.emoji')}
                  onFocus={() => setMark('emoji')}
                  onChange={(e) => {
                    setEmoji(lastEmoji(e.target.value))
                    setMark('emoji')
                  }}
                />
              </label>
              <label className={`pmark-choice ${mark === 'initials' ? 'on' : ''}`}>
                <input
                  type="radio"
                  name="pmark"
                  checked={mark === 'initials'}
                  onChange={() => setMark('initials')}
                />
                <ProjectMark group={group} size="md" preview={{ ...draft, mark: 'initials' }} />
                <span className="pmark-choice-label">{t('project.initials')}</span>
                <input
                  className="pmark-choice-input"
                  value={initials}
                  aria-label={t('project.initials')}
                  placeholder={autoInitials(draft.name)}
                  onFocus={() => setMark('initials')}
                  onChange={(e) => {
                    setInitials(cleanInitials(e.target.value))
                    setMark('initials')
                  }}
                />
              </label>
            </div>
          </div>
          <small>{t('project.markHint')}</small>
        </div>
        <div className="field">
          <span>{t('project.logoFile')}</span>
          <div className="logo-file">
            <input
              value={logo}
              aria-label={t('project.logoFile')}
              aria-invalid={logoInvalid}
              placeholder={(!wanted.logo && found?.path) || t('project.logoPlaceholder')}
              spellCheck={false}
              onChange={(e) => {
                setLogo(e.target.value)
                if (e.target.value.trim()) setMark('logo')
              }}
            />
            <button type="button" className="pill-btn" onClick={() => void chooseLogo()}>
              {t('project.logoChoose')}
            </button>
          </div>
          <small className={logoInvalid ? 'invalid' : ''}>
            {logoInvalid ? t('project.logoInvalid') : t('project.logoHint')}
          </small>
        </div>
        <div className="field">
          <span>{t('project.folder')}</span>
          <code className="settings-path" title={group.cwd}>
            {shortPath(group.cwd, home)}
          </code>
          <small>{t('project.folderHint')}</small>
        </div>
        <RunSettings groupId={group.id} value={runs} onChange={setRuns} />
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
