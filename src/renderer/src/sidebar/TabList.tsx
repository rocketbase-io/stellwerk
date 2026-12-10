import { useState } from 'react'
import type { TabGroup, TabState } from '@shared/types'
import { TabItem, RenameInput } from './TabItem'

const DRAG_TYPE = 'application/x-pitstop-tab'

interface Props {
  tabs: TabState[]
  groups: TabGroup[]
  activeId: string | null
  home: string
  renamingId: string | null
  onRename(id: string | null): void
  renamingGroupId: string | null
  onRenameGroup(id: string | null): void
}

const draggedTab = (e: React.DragEvent): string | null => e.dataTransfer.getData(DRAG_TYPE) || null
const isTabDrag = (e: React.DragEvent): boolean => e.dataTransfer.types.includes(DRAG_TYPE)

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
      onSelect={() => window.pitstop.setActiveTab(tab.id)}
      onClose={() => window.pitstop.closeTab(tab.id)}
      onRenameStart={() => p.onRename(tab.id)}
      onRenameEnd={(name) => {
        if (name !== undefined) window.pitstop.renameTab(tab.id, name)
        p.onRename(null)
      }}
      onDragStart={(e) => {
        e.dataTransfer.setData(DRAG_TYPE, tab.id)
        e.dataTransfer.effectAllowed = 'move'
      }}
      onDrop={(e) => {
        const id = draggedTab(e)
        if (id && id !== tab.id) window.pitstop.moveTab(id, index, tab.groupId)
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
          if (id) window.pitstop.moveTab(id, ungrouped.length, null)
        }}
      >
        {ungrouped.map(renderTab)}
      </ul>
      {groups.map((g) => (
        <GroupSection
          key={g.id}
          group={g}
          tabs={indexed.filter((x) => x.tab.groupId === g.id)}
          activeId={activeId}
          renaming={p.renamingGroupId === g.id}
          onRenameStart={() => p.onRenameGroup(g.id)}
          onRenameEnd={(name) => {
            if (name) window.pitstop.renameGroup(g.id, name)
            p.onRenameGroup(null)
          }}
          onDropTab={(id) => window.pitstop.moveTab(id, tabs.length, g.id)}
          renderTab={renderTab}
        />
      ))}
    </>
  )
}

interface GroupProps {
  group: TabGroup
  tabs: { tab: TabState; index: number }[]
  activeId: string | null
  renaming: boolean
  onRenameStart(): void
  onRenameEnd(name: string | null | undefined): void
  onDropTab(id: string): void
  renderTab(x: { tab: TabState; index: number }): React.JSX.Element
}

function GroupSection(p: GroupProps): React.JSX.Element {
  const { group } = p
  const [dragOver, setDragOver] = useState(false)
  // Eingeklappt: nur den aktiven Tab weiter zeigen, damit man sieht, wo man ist.
  const shown = group.collapsed ? p.tabs.filter((x) => x.tab.id === p.activeId) : p.tabs
  const asks = p.tabs.filter(
    (x) => x.tab.claude?.status === 'waiting' || x.tab.claude?.status === 'blocked',
  ).length
  const busy = p.tabs.filter((x) => x.tab.claude?.status === 'busy').length

  return (
    <section className="group">
      <div
        className={`group-header ${dragOver ? 'drop-target' : ''}`}
        title={group.cwd}
        onClick={() => window.pitstop.toggleGroup(group.id)}
        onDoubleClick={(e) => {
          e.stopPropagation()
          p.onRenameStart()
        }}
        onContextMenu={(e) => {
          e.preventDefault()
          window.pitstop.showGroupMenu(group.id)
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
          if (id) p.onDropTab(id)
        }}
      >
        <span className="group-caret">{group.collapsed ? '▸' : '▾'}</span>
        {p.renaming ? (
          <RenameInput initial={group.name} onDone={p.onRenameEnd} />
        ) : (
          <span className="group-name">{group.name}</span>
        )}
        {busy > 0 && (
          <span className="group-stat busy" title={`${busy} arbeitet`}>
            ● {busy}
          </span>
        )}
        {asks > 0 && (
          <span className="group-stat asks" title={`${asks} wartet auf dich`}>
            ? {asks}
          </span>
        )}
        <span className="count" title={`${p.tabs.length} Tabs`}>
          {p.tabs.length}
        </span>
        <button
          className="group-add"
          title="Neues Terminal in dieser Gruppe"
          onClick={(e) => {
            e.stopPropagation()
            void window.pitstop.createTab({ groupId: group.id })
          }}
          onDoubleClick={(e) => e.stopPropagation()}
        >
          +
        </button>
      </div>
      {shown.length > 0 && <ul className="tab-list group-tabs">{shown.map(p.renderTab)}</ul>}
      {!group.collapsed && p.tabs.length === 0 && (
        <div className="group-empty">leer – + startet ein Terminal</div>
      )}
    </section>
  )
}
