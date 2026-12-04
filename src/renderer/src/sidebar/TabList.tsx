import type { TabState } from '@shared/types'
import { TabItem } from './TabItem'

interface Props {
  tabs: TabState[]
  activeId: string | null
  home: string
  renamingId: string | null
  onRename(id: string | null): void
}

export function TabList({ tabs, activeId, home, renamingId, onRename }: Props): React.JSX.Element {
  return (
    <ul className="tab-list">
      {tabs.map((tab, i) => (
        <TabItem
          key={tab.id}
          tab={tab}
          index={i}
          active={tab.id === activeId}
          home={home}
          renaming={renamingId === tab.id}
          onSelect={() => window.pitstop.setActiveTab(tab.id)}
          onClose={() => window.pitstop.closeTab(tab.id)}
          onRenameStart={() => onRename(tab.id)}
          onRenameEnd={(name) => {
            if (name !== undefined) window.pitstop.renameTab(tab.id, name)
            onRename(null)
          }}
          onDragStart={(e) => {
            e.dataTransfer.setData('application/x-pitstop-tab', tab.id)
            e.dataTransfer.effectAllowed = 'move'
          }}
          onDrop={(e) => {
            const id = e.dataTransfer.getData('application/x-pitstop-tab')
            if (id && id !== tab.id) window.pitstop.moveTab(id, i)
          }}
        />
      ))}
    </ul>
  )
}
