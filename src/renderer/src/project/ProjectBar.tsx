import { useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import type { MenuItem } from '@shared/menu'
import {
  PROJECT_BAR_LAYOUTS,
  fitCount,
  moveKey,
  orderKeys,
  type ProjectBarSettings,
} from '@shared/projectBar'
import type { TabGroup } from '@shared/types'
import { useProjectBar } from '../appearance'
import { customizeProjectBar } from '../dialogs/store'
import { MenuIcon } from '../menu/icons'
import { showMenu } from '../menu/store'
import { projectViews, usePlugins } from '../plugins/state'
import { useProjectEntries, type ProjectPlace } from './entries'

const DRAG_TYPE = 'application/x-stellwerk-project-entry'
/** Breite eines Symbols samt Abstand, wie in `.project-bar-item` (theme.css). */
const ITEM = { row: 28, inline: 24, menu: 24 } as const

/**
 * Zeiten, Report, Ansichten der Plugins und Einstellungen eines Projekts als Symbole – in eigener Zeile, hinter dem
 * Titel oder nur als „⋯“ (`ProjectBarSettings`). Bricht nie um: was nicht passt, steht im Menü hinter „⋯“.
 * Auswahl, Reihenfolge und Anordnung im Dialog „Symbole anpassen“ (Rechtsklick), Reihenfolge auch per Ziehen; gilt
 * für alle Projekte.
 */
export function ProjectBar({
  group,
  live,
  open,
  onOpen,
}: {
  group: TabGroup
  /** Im Projekt arbeitet gerade eine Session (die Uhr läuft). */
  live: boolean
  open: ProjectPlace | null
  onOpen(place: ProjectPlace): void
}): React.JSX.Element {
  const { t } = useTranslation('shell')
  const plugins = usePlugins()
  const bar = useProjectBar()
  const ref = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(0)
  const [drop, setDrop] = useState<{ key: string; side: 'before' | 'after' } | null>(null)
  // Eigener Tooltip statt `title`: Die Symbole tragen keinen Text, der Name muss ohne lange Wartezeit kommen. Er hängt
  // am body, damit die Seitenleiste ihn nicht abschneidet.
  const [tip, setTip] = useState<{ text: string; x: number; y: number } | null>(null)

  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const measure = (): void => setWidth(el.clientWidth)
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  const all = useProjectEntries(projectViews(plugins, group.id), live)
  const keys = all.map((e) => e.key)
  const entries = orderKeys(bar.order, keys)
    .filter((k) => !bar.hidden.includes(k))
    .flatMap((k) => all.find((e) => e.key === k) ?? [])
  const fit = bar.layout === 'menu' ? 0 : fitCount(entries.length, width, ITEM[bar.layout])
  const rest = entries.slice(fit)

  const save = (patch: Partial<ProjectBarSettings>): void => window.stellwerk.setProjectBar(patch)
  const showTip = (el: HTMLElement, text: string): void => {
    const r = el.getBoundingClientRect()
    setTip({ text, x: r.left, y: r.bottom + 4 })
  }
  const tipProps = (text: string): React.ButtonHTMLAttributes<HTMLButtonElement> => ({
    'aria-label': text,
    onMouseEnter: (e) => showTip(e.currentTarget, text),
    onMouseLeave: () => setTip(null),
    onFocus: (e) => e.currentTarget.matches(':focus-visible') && showTip(e.currentTarget, text),
    onBlur: () => setTip(null),
  })

  const openRest = async (): Promise<void> => {
    setTip(null)
    const id = await showMenu([
      ...rest.map((e) => ({
        id: e.key,
        label: e.title,
        icon: e.menuIcon,
        checked: open === e.key || undefined,
      })),
      { separator: true },
      { id: 'customize', label: t('tabList.bar.customize') },
    ])
    if (id === 'customize') return void customizeProjectBar()
    const entry = rest.find((e) => e.key === id)
    if (entry) onOpen(entry.key)
  }

  /** Rechtsklick: Eintrag verschieben oder ausblenden, Anordnung und Zähler wählen. */
  const openSettings = async (key: ProjectPlace | null): Promise<void> => {
    setTip(null)
    const i = entries.findIndex((e) => e.key === key)
    const move: MenuItem[] =
      i < 0
        ? []
        : [
            { id: 'left', label: t('tabList.bar.left'), enabled: i > 0 },
            { id: 'right', label: t('tabList.bar.right'), enabled: i < entries.length - 1 },
            { id: 'hide', label: t('tabList.bar.hide') },
            { separator: true },
          ]
    const id = await showMenu([
      { id: 'customize', label: t('tabList.bar.customize'), icon: 'sliders' },
      { separator: true },
      ...move,
      ...PROJECT_BAR_LAYOUTS.map((l) => ({
        id: l,
        label: t(`tabList.bar.${l}`),
        checked: bar.layout === l,
      })),
      { separator: true },
      { id: 'count', label: t('tabList.bar.count'), checked: bar.count },
    ])
    const layout = PROJECT_BAR_LAYOUTS.find((l) => l === id)
    if (layout) save({ layout })
    else if (id === 'count') save({ count: !bar.count })
    else if (id === 'customize') void customizeProjectBar()
    else if (key && id === 'hide') save({ hidden: [...bar.hidden, key] })
    else if (key && id === 'left')
      save({ order: moveKey(bar.order, keys, key, entries[i - 1].key, 'before') })
    else if (key && id === 'right')
      save({ order: moveKey(bar.order, keys, key, entries[i + 1].key, 'after') })
  }
  const contextMenu = (key: ProjectPlace | null) => (e: React.MouseEvent) => {
    e.preventDefault()
    e.stopPropagation()
    void openSettings(key)
  }

  return (
    <div
      ref={ref}
      className={`project-bar ${bar.layout} ${entries.length ? '' : 'empty'}`}
      role="group"
      aria-label={group.name}
      // Leer: sonst zeigte sich über den Symbolen der Hinweis des Projektkopfs.
      title=""
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onContextMenu={contextMenu(null)}
    >
      {entries.slice(0, fit).map((e) => (
        <button
          key={e.key}
          className={[
            'project-bar-item',
            open === e.key ? 'on' : '',
            drop?.key === e.key ? `insert-${drop.side}` : '',
          ].join(' ')}
          aria-pressed={open === e.key}
          {...tipProps(e.title)}
          onClick={() => {
            setTip(null)
            onOpen(e.key)
          }}
          onContextMenu={contextMenu(e.key)}
          draggable
          onDragStart={(ev) => {
            // Der Projektkopf ist selbst ziehbar.
            ev.stopPropagation()
            setTip(null)
            ev.dataTransfer.setData(DRAG_TYPE, e.key)
            ev.dataTransfer.effectAllowed = 'move'
          }}
          onDragOver={(ev) => {
            if (!ev.dataTransfer.types.includes(DRAG_TYPE)) return
            ev.preventDefault()
            const r = ev.currentTarget.getBoundingClientRect()
            const side = ev.clientX < r.left + r.width / 2 ? 'before' : 'after'
            if (drop?.key !== e.key || drop.side !== side) setDrop({ key: e.key, side })
          }}
          onDragLeave={() => setDrop(null)}
          onDrop={(ev) => {
            const key = ev.dataTransfer.getData(DRAG_TYPE)
            const side = drop?.side ?? 'before'
            setDrop(null)
            if (!key) return
            ev.preventDefault()
            ev.stopPropagation()
            if (key !== e.key) save({ order: moveKey(bar.order, keys, key, e.key, side) })
          }}
        >
          {e.icon}
        </button>
      ))}
      {rest.length > 0 && (
        <button
          className={`project-bar-item project-bar-more ${rest.some((e) => e.key === open) ? 'on' : ''}`}
          aria-haspopup="menu"
          {...tipProps(fit > 0 ? t('tabList.bar.more') : t('tabList.projectMore'))}
          onClick={() => void openRest()}
        >
          <MenuIcon name="more" />
        </button>
      )}
      {tip &&
        createPortal(
          <div className="bar-tip" role="tooltip" style={{ left: tip.x, top: tip.y }}>
            {tip.text}
          </div>,
          document.body,
        )}
    </div>
  )
}
