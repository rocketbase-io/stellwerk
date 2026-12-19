import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { PROJECT_BAR_LAYOUTS, moveKey, orderKeys, type ProjectBarSettings } from '@shared/projectBar'
import { useProjectBar } from '../appearance'
import { usePlugins } from '../plugins/state'
import { useProjectEntries } from '../project/entries'

/** Symbole am Projekt: welche, in welcher Reihenfolge und wo. Wirkt sofort und für alle Projekte. */
export function ProjectBarDialog({ onDone }: { onDone(): void }): React.JSX.Element {
  const { t } = useTranslation('shell')
  const bar = useProjectBar()
  // Alle Ansichten, auch solche, die nur manche Projekte haben (z. B. Actions nur mit GitHub-Remote).
  const all = useProjectEntries(usePlugins().views.filter((v) => v.scope === 'project'))
  const keys: string[] = all.map((e) => e.key)
  const entries = orderKeys(bar.order, keys).flatMap((k) => all.find((e) => e.key === k) ?? [])
  const [drag, setDrag] = useState<string | null>(null)
  const [drop, setDrop] = useState<{ key: string; side: 'before' | 'after' } | null>(null)
  const save = (patch: Partial<ProjectBarSettings>): void => window.stellwerk.setProjectBar(patch)
  const move = (key: string, target: string, side: 'before' | 'after'): void =>
    save({ order: moveKey(bar.order, keys, key, target, side) })
  const endDrag = (): void => {
    setDrag(null)
    setDrop(null)
  }

  return (
    <>
      <div className="dialog-title">{t('tabList.bar.title')}</div>
      <p className="bar-dialog-hint">{t('tabList.bar.hint')}</p>
      <ul className="bar-dialog-list">
        {entries.map((e, i) => {
          const shown = !bar.hidden.includes(e.key)
          return (
            <li
              key={e.key}
              className={[
                shown ? '' : 'off',
                drag === e.key ? 'dragging' : '',
                drop?.key === e.key && drag !== e.key ? `insert-${drop.side}` : '',
              ].join(' ')}
              draggable
              onDragStart={(ev) => {
                ev.dataTransfer.effectAllowed = 'move'
                ev.dataTransfer.setData('text/plain', e.title)
                setDrag(e.key)
              }}
              onDragEnd={endDrag}
              onDragOver={(ev) => {
                if (!drag) return
                ev.preventDefault()
                const r = ev.currentTarget.getBoundingClientRect()
                const side = ev.clientY < r.top + r.height / 2 ? 'before' : 'after'
                if (drop?.key !== e.key || drop.side !== side) setDrop({ key: e.key, side })
              }}
              onDrop={(ev) => {
                ev.preventDefault()
                if (drag && drop && drag !== drop.key) move(drag, drop.key, drop.side)
                endDrag()
              }}
            >
              <span className="bar-dialog-grip" aria-hidden="true" />
              <label>
                <input
                  type="checkbox"
                  checked={shown}
                  data-autofocus={i === 0 || undefined}
                  onChange={() =>
                    save({ hidden: shown ? [...bar.hidden, e.key] : bar.hidden.filter((k) => k !== e.key) })
                  }
                />
                <span className="bar-dialog-icon">{e.icon}</span>
                <span>{e.title}</span>
              </label>
              <button
                title={t('tabList.bar.up')}
                aria-label={`${e.title}: ${t('tabList.bar.up')}`}
                disabled={i === 0}
                onClick={() => move(e.key, entries[i - 1].key, 'before')}
              >
                <Arrow up />
              </button>
              <button
                title={t('tabList.bar.down')}
                aria-label={`${e.title}: ${t('tabList.bar.down')}`}
                disabled={i === entries.length - 1}
                onClick={() => move(e.key, entries[i + 1].key, 'after')}
              >
                <Arrow />
              </button>
            </li>
          )
        })}
      </ul>
      <div className="bar-dialog-layout" role="radiogroup" aria-label={t('tabList.bar.layout')}>
        <span>{t('tabList.bar.layout')}</span>
        {PROJECT_BAR_LAYOUTS.map((l) => (
          <label key={l}>
            <input
              type="radio"
              name="bar-layout"
              checked={bar.layout === l}
              onChange={() => save({ layout: l })}
            />
            {t(`tabList.bar.${l}`)}
          </label>
        ))}
      </div>
      <label className="bar-dialog-count">
        <input type="checkbox" checked={bar.count} onChange={() => save({ count: !bar.count })} />
        {t('tabList.bar.count')}
      </label>
      <div className="dialog-actions">
        <button
          className="dialog-btn plain apart"
          disabled={!bar.order.length && !bar.hidden.length}
          onClick={() => save({ order: [], hidden: [] })}
        >
          {t('tabList.bar.reset')}
        </button>
        <button className="dialog-btn primary" onClick={onDone}>
          {t('tabList.bar.done')}
        </button>
      </div>
    </>
  )
}

function Arrow({ up }: { up?: boolean }): React.JSX.Element {
  return (
    <svg viewBox="0 0 10 10" width="10" height="10" aria-hidden="true">
      <path d={up ? 'M2 6.5 5 3.5l3 3' : 'M2 3.5l3 3 3-3'} />
    </svg>
  )
}
