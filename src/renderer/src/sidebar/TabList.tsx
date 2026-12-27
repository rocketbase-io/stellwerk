import { HostChip } from './HostChip'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { TabGroup, TabSection, TabState } from '@shared/types'
import { TabItem, RenameInput } from './TabItem'
import { RunRows } from '../run/RunRows'
import { RemoteRows } from '../remote/RemoteRows'
import { ProjectMark } from '../project/mark'
import { dotState } from '../format'
import { useProjectBar } from '../appearance'
import type { ProjectPlace } from '../project/entries'
import { ProjectBar } from '../project/ProjectBar'

const DRAG_TYPE = 'application/x-stellwerk-tab'
const GROUP_DRAG_TYPE = 'application/x-stellwerk-group'

interface Props {
  tabs: TabState[]
  groups: TabGroup[]
  activeId: string | null
  home: string
  onSelect(id: string): void
  renamingId: string | null
  onRename(id: string | null): void
  renamingGroupId: string | null
  onRenameGroup(id: string | null): void
  renamingSectionId: string | null
  onRenameSection(id: string | null): void
  /** Offene Sicht eines Projekts (Zeiten, Einstellungen, Plugin); ihr Symbol schließt sie wieder. */
  place: { groupId: string; place: ProjectPlace } | null
  onPlace(groupId: string, place: ProjectPlace): void
  /** Offene Vorschau eines Startprofils. */
  runOpen: { groupId: string; profileId: string } | null
  onOpenRun(groupId: string, profileId: string): void
}

const draggedTab = (e: React.DragEvent): string | null => e.dataTransfer.getData(DRAG_TYPE) || null
const isTabDrag = (e: React.DragEvent): boolean => e.dataTransfer.types.includes(DRAG_TYPE)
const isGroupDrag = (e: React.DragEvent): boolean => e.dataTransfer.types.includes(GROUP_DRAG_TYPE)

export function TabList(p: Props): React.JSX.Element {
  const { tabs, groups, activeId } = p
  // Index im Gesamtarray = Kürzel und Position fürs Verschieben (Main hält dieselbe Reihenfolge).
  const indexed = tabs.map((tab, index) => ({ tab, index }))
  const ungrouped = indexed.filter((x) => x.tab.groupId === null)
  const [dropUngrouped, setDropUngrouped] = useState(false)

  const groupCwd = new Map(groups.map((g) => [g.id, g.cwd]))
  const renderTab = ({ tab, index }: { tab: TabState; index: number }): React.JSX.Element => (
    <TabItem
      key={tab.id}
      tab={tab}
      index={index}
      groupCwd={tab.groupId ? groupCwd.get(tab.groupId) : null}
      active={tab.id === activeId}
      home={p.home}
      renaming={p.renamingId === tab.id}
      onSelect={() => p.onSelect(tab.id)}
      onClose={() => window.stellwerk.closeTab(tab.id)}
      onRenameStart={() => p.onRename(tab.id)}
      onRenameEnd={(name) => {
        if (name !== undefined) window.stellwerk.renameTab(tab.id, name)
        p.onRename(null)
      }}
      onDragStart={(e) => {
        e.dataTransfer.setData(DRAG_TYPE, tab.id)
        e.dataTransfer.effectAllowed = 'move'
      }}
      onDrop={(e) => {
        const id = draggedTab(e)
        if (id && id !== tab.id) window.stellwerk.moveTab(id, index, tab.groupId, tab.sectionId)
      }}
    />
  )

  return (
    <>
      <ul
        className={`tab-list ungrouped ${dropUngrouped ? 'drop-target' : ''} ${ungrouped.length ? '' : 'empty'}`}
        onDragOver={(e) => {
          if (!isTabDrag(e)) return
          e.preventDefault()
          setDropUngrouped(true)
        }}
        onDragLeave={() => setDropUngrouped(false)}
        onDrop={(e) => {
          setDropUngrouped(false)
          const id = draggedTab(e)
          if (id) window.stellwerk.moveTab(id, ungrouped.length, null)
        }}
      >
        {ungrouped.map(renderTab)}
      </ul>
      {groups.map((g, gi) => (
        <GroupSection
          key={g.id}
          group={g}
          index={gi}
          tabs={indexed.filter((x) => x.tab.groupId === g.id)}
          activeId={activeId}
          renaming={p.renamingGroupId === g.id}
          onRenameStart={() => p.onRenameGroup(g.id)}
          onRenameEnd={(name) => {
            if (name) window.stellwerk.renameGroup(g.id, name)
            p.onRenameGroup(null)
          }}
          onDropTab={(id, sectionId) => window.stellwerk.moveTab(id, tabs.length, g.id, sectionId)}
          renamingSectionId={p.renamingSectionId}
          onRenameSection={p.onRenameSection}
          place={p.place?.groupId === g.id ? p.place.place : null}
          onPlace={(place) => p.onPlace(g.id, place)}
          runOpenId={p.runOpen?.groupId === g.id ? p.runOpen.profileId : null}
          onOpenRun={(profileId) => p.onOpenRun(g.id, profileId)}
          renderTab={renderTab}
        />
      ))}
    </>
  )
}

interface GroupProps {
  group: TabGroup
  /** Position in der Gruppenliste (für Drag & Drop). */
  index: number
  tabs: { tab: TabState; index: number }[]
  activeId: string | null
  renaming: boolean
  onRenameStart(): void
  onRenameEnd(name: string | null | undefined): void
  /** Tab ans Ende der Gruppe bzw. einer ihrer Untergruppen. */
  onDropTab(id: string, sectionId: string | null): void
  renamingSectionId: string | null
  onRenameSection(id: string | null): void
  place: ProjectPlace | null
  onPlace(place: ProjectPlace): void
  runOpenId: string | null
  onOpenRun(profileId: string): void
  renderTab(x: { tab: TabState; index: number }): React.JSX.Element
}

function GroupSection(p: GroupProps): React.JSX.Element {
  const { t } = useTranslation('shell')
  const { group } = p
  const [dragOver, setDragOver] = useState(false)
  /** Beim Ziehen einer Gruppe: Einfügemarke über oder unter dieser Gruppe. */
  const [dropPos, setDropPos] = useState<'before' | 'after' | null>(null)
  // Eingeklappt: nur den aktiven Tab weiter zeigen, damit man sieht, wo man ist.
  const shown = group.collapsed ? p.tabs.filter((x) => x.tab.id === p.activeId) : p.tabs
  const rootTabs = p.tabs.filter((x) => x.tab.sectionId === null)
  const states = p.tabs.map((x) => dotState(x.tab))
  const asks = states.filter((s) => s === 'question').length
  const busy = states.filter((s) => s === 'busy').length
  const done = states.filter((s) => s === 'done').length

  const barSettings = useProjectBar()
  const { count } = barSettings
  const bar = <ProjectBar group={group} live={busy > 0} open={p.place} onOpen={p.onPlace} />

  const groupDragOver = (e: React.DragEvent): void => {
    e.preventDefault()
    e.dataTransfer.dropEffect = 'move'
    const r = e.currentTarget.getBoundingClientRect()
    setDropPos(e.clientY < r.top + r.height / 2 ? 'before' : 'after')
  }

  return (
    <section
      className={`group ${group.collapsed ? 'collapsed' : ''} ${dropPos ? `drop-${dropPos}` : ''}`}
      data-pc={group.color}
      onDragOver={(e) => {
        if (isGroupDrag(e)) groupDragOver(e)
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDropPos(null)
      }}
      onDrop={(e) => {
        if (!isGroupDrag(e)) return
        e.preventDefault()
        const id = e.dataTransfer.getData(GROUP_DRAG_TYPE)
        const pos = dropPos
        setDropPos(null)
        if (id && id !== group.id) window.stellwerk.moveGroup(id, p.index + (pos === 'after' ? 1 : 0))
      }}
    >
      <div className={`group-head ${p.place ? 'project-open' : ''}`}>
        <div
          className={`group-header ${barSettings.layout} ${dragOver ? 'drop-target' : ''}`}
          title={t('tabList.groupTitle', { cwd: group.cwd })}
          draggable={!p.renaming}
          onDragStart={(e) => {
            e.dataTransfer.setData(GROUP_DRAG_TYPE, group.id)
            e.dataTransfer.effectAllowed = 'move'
          }}
          onClick={() => window.stellwerk.toggleGroup(group.id)}
          onDoubleClick={(e) => {
            e.stopPropagation()
            p.onRenameStart()
          }}
          onContextMenu={(e) => {
            e.preventDefault()
            window.stellwerk.showGroupMenu(group.id)
          }}
          onDragOver={(e) => {
            if (!isTabDrag(e)) return
            e.preventDefault()
            setDragOver(true)
          }}
          onDragLeave={() => setDragOver(false)}
          onDrop={(e) => {
            setDragOver(false)
            const id = draggedTab(e)
            if (id) p.onDropTab(id, null)
          }}
        >
          <Caret open={!group.collapsed} />
          <ProjectMark group={group} size="sm" />
          {p.renaming ? (
            <RenameInput initial={group.name} onDone={p.onRenameEnd} />
          ) : (
            <span className="group-name">{group.name}</span>
          )}
          {group.host && <HostChip host={group.host} />}
          {asks > 0 && (
            <span className="group-stat asks" title={t('tabList.waiting', { count: asks })}>
              <span className="dot dot-question" />
              {asks}
            </span>
          )}
          {busy > 0 && (
            <span className="group-stat busy" title={t('tabList.working', { count: busy })}>
              <span className="dot dot-busy" />
              {busy}
            </span>
          )}
          {group.collapsed && done > 0 && (
            <span className="group-stat done" title={t('tabList.doneUnseen', { count: done })}>
              ✓ {done}
            </span>
          )}
          {count && (
            <span className="count" title={t('tabList.tabs', { count: p.tabs.length })}>
              {p.tabs.length}
            </span>
          )}
          {barSettings.layout !== 'row' && bar}
          <button
            className="group-add"
            title={t('tabList.newTerminalGroup')}
            onClick={(e) => {
              e.stopPropagation()
              void window.stellwerk.createTab({ groupId: group.id })
            }}
            onDoubleClick={(e) => e.stopPropagation()}
          >
            <PlusIcon />
          </button>
        </div>
        {barSettings.layout === 'row' && !group.collapsed && bar}
      </div>
      {group.collapsed ? (
        shown.length > 0 && <ul className="tab-list group-tabs">{shown.map(p.renderTab)}</ul>
      ) : (
        <div className="group-body">
          <RunRows group={group} openId={p.runOpenId} onOpen={p.onOpenRun} />
          <RemoteRows groupId={group.id} />
          {rootTabs.length > 0 && <ul className="tab-list group-tabs">{rootTabs.map(p.renderTab)}</ul>}
          {group.sections.map((sec) => (
            <SectionBlock
              key={sec.id}
              groupId={group.id}
              section={sec}
              tabs={p.tabs.filter((x) => x.tab.sectionId === sec.id)}
              activeId={p.activeId}
              renaming={p.renamingSectionId === sec.id}
              onRenameStart={() => p.onRenameSection(sec.id)}
              onRenameEnd={(name) => {
                if (name) window.stellwerk.renameSection(group.id, sec.id, name)
                p.onRenameSection(null)
              }}
              onDropTab={(id) => p.onDropTab(id, sec.id)}
              renderTab={p.renderTab}
            />
          ))}
          {p.tabs.length === 0 && group.sections.length === 0 && (
            <div className="group-empty">{t('tabList.emptyGroup')}</div>
          )}
        </div>
      )}
    </section>
  )
}

interface SectionProps {
  groupId: string
  section: TabSection
  tabs: { tab: TabState; index: number }[]
  activeId: string | null
  renaming: boolean
  onRenameStart(): void
  onRenameEnd(name: string | null | undefined): void
  onDropTab(id: string): void
  renderTab(x: { tab: TabState; index: number }): React.JSX.Element
}

/** Eigene Untergruppe in einem Projekt: einklappbar, Tabs per Ziehen hinein. */
function SectionBlock(p: SectionProps): React.JSX.Element {
  const { t } = useTranslation('shell')
  const { section } = p
  const { count } = useProjectBar()
  const [dragOver, setDragOver] = useState(false)
  const shown = section.collapsed ? p.tabs.filter((x) => x.tab.id === p.activeId) : p.tabs
  const states = p.tabs.map((x) => dotState(x.tab))
  const asks = states.filter((s) => s === 'question').length
  const busy = states.filter((s) => s === 'busy').length

  const dropProps = {
    onDragOver: (e: React.DragEvent) => {
      if (!isTabDrag(e)) return
      e.preventDefault()
      setDragOver(true)
    },
    onDragLeave: () => setDragOver(false),
    onDrop: (e: React.DragEvent) => {
      setDragOver(false)
      const id = draggedTab(e)
      if (id) p.onDropTab(id)
    },
  }

  return (
    <div className={`subgroup ${section.collapsed ? 'collapsed' : ''}`}>
      <div
        className={`subgroup-header ${dragOver ? 'drop-target' : ''}`}
        title={t('tabList.sectionTitle')}
        onClick={() => window.stellwerk.toggleSection(p.groupId, section.id)}
        onDoubleClick={(e) => {
          e.stopPropagation()
          p.onRenameStart()
        }}
        onContextMenu={(e) => {
          e.preventDefault()
          window.stellwerk.showSectionMenu(p.groupId, section.id)
        }}
        {...dropProps}
      >
        <Caret open={!section.collapsed} />
        {p.renaming ? (
          <RenameInput initial={section.name} onDone={p.onRenameEnd} />
        ) : (
          <span className="group-name">{section.name}</span>
        )}
        {asks > 0 && (
          <span className="group-stat asks" title={t('tabList.waiting', { count: asks })}>
            <span className="dot dot-question" />
            {asks}
          </span>
        )}
        {busy > 0 && (
          <span className="group-stat busy" title={t('tabList.working', { count: busy })}>
            <span className="dot dot-busy" />
            {busy}
          </span>
        )}
        {count && (
          <span className="count" title={t('tabList.tabs', { count: p.tabs.length })}>
            {p.tabs.length}
          </span>
        )}
        <button
          className="group-add"
          title={t('tabList.newTerminalSection')}
          onClick={(e) => {
            e.stopPropagation()
            void window.stellwerk.createTab({ groupId: p.groupId, sectionId: section.id })
          }}
          onDoubleClick={(e) => e.stopPropagation()}
        >
          <PlusIcon />
        </button>
      </div>
      {shown.length > 0 && <ul className="tab-list subgroup-tabs">{shown.map(p.renderTab)}</ul>}
      {!section.collapsed && p.tabs.length === 0 && (
        <div className={`subgroup-empty ${dragOver ? 'drop-target' : ''}`} {...dropProps}>
          {t('tabList.emptySection')}
        </div>
      )}
    </div>
  )
}

/** Auf-/Zuklappen als SVG: Textzeichen (▸ ▾) sitzen je nach Schrift auf anderer Höhe. */
function Caret({ open }: { open: boolean }): React.JSX.Element {
  return (
    <svg className={`group-caret ${open ? 'open' : ''}`} viewBox="0 0 10 10" aria-hidden="true">
      <path d="M3.75 2.25 6.75 5l-3 2.75" />
    </svg>
  )
}

function PlusIcon(): React.JSX.Element {
  return (
    <svg className="group-add-icon" viewBox="0 0 10 10" aria-hidden="true">
      <path d="M5 1.5v7M1.5 5h7" />
    </svg>
  )
}
