import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { ListItem, ViewModel } from '@shared/plugin-api'
import type { PluginViewInfo } from '@shared/plugins'
import { relativeTime } from '../format'
import { errorText, STATUS_DOT } from './state'
import { showMenu } from '../menu/store'

interface UiState {
  expanded: string[]
  filters: Record<string, string>
  model: ViewModel | null
}
/** Aufgeklapptes und Filter je Ansicht und Gruppe – bleibt beim Wechsel der Sicht erhalten. */
const saved = new Map<string, UiState>()

/** Listen-Ansicht eines Plugins: das Plugin liefert Daten, gezeichnet wird hier. */
export function ListView({
  view,
  groupId,
}: {
  view: PluginViewInfo
  groupId: string | null
}): React.JSX.Element {
  const { t } = useTranslation('plugins')
  const id = `${view.key}@${groupId ?? ''}`
  const [ui, setUi] = useState<UiState>(() => saved.get(id) ?? { expanded: [], filters: {}, model: null })
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const uiRef = useRef(ui)
  const seq = useRef(0)
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const loadRef = useRef<() => Promise<void>>(undefined)

  const update = useCallback(
    (patch: Partial<UiState>) => {
      uiRef.current = { ...uiRef.current, ...patch }
      saved.set(id, uiRef.current)
      setUi(uiRef.current)
    },
    [id],
  )

  const load = useCallback(async () => {
    clearTimeout(timer.current)
    const n = ++seq.current
    const { expanded, filters } = uiRef.current
    setLoading(true)
    let next = 30_000
    try {
      const model = await window.stellwerk.pluginViewLoad(view.key, { groupId, expanded, filters })
      if (n !== seq.current) return
      update({ model })
      setError(null)
      next = model.refreshMs ?? 0
    } catch (e) {
      if (n !== seq.current) return
      setError(errorText(e))
    }
    setLoading(false)
    // Im Hintergrund nicht weiterfragen; beim Zurückkehren lädt der Effekt unten neu.
    if (next && !document.hidden) timer.current = setTimeout(() => void loadRef.current?.(), next)
  }, [view.key, groupId, update])

  useEffect(() => {
    loadRef.current = load
    // eslint-disable-next-line react-hooks/set-state-in-effect -- lädt Daten beim Öffnen
    void load()
    const onVisible = (): void => {
      if (!document.hidden) void load()
    }
    document.addEventListener('visibilitychange', onVisible)
    const off = window.stellwerk.onPluginViewRefresh((key) => key === view.key && void load())
    return () => {
      seq.current += 1
      clearTimeout(timer.current)
      document.removeEventListener('visibilitychange', onVisible)
      off()
    }
  }, [load, view.key])

  const toggle = (item: ListItem): void => {
    const open = ui.expanded.includes(item.id)
    update({ expanded: open ? ui.expanded.filter((x) => x !== item.id) : [...ui.expanded, item.id] })
    if (!open) void load()
  }

  const run = async (item: ListItem, actionId: string): Promise<void> => {
    setBusy(item.id)
    try {
      await window.stellwerk.pluginViewAction(view.key, { groupId, itemId: item.id, actionId })
      await load()
    } catch (e) {
      setError(errorText(e))
    } finally {
      setBusy(null)
    }
  }

  const menu = async (item: ListItem): Promise<void> => {
    const items = [
      ...(item.actions ?? []).map((a) => ({ id: `a:${a.id}`, label: a.label })),
      ...(item.url && item.actions?.length ? [{ separator: true as const }] : []),
      ...(item.url ? [{ id: 'link', label: t('view.openLink'), icon: 'external' as const }] : []),
    ]
    if (!items.length) return
    const choice = await showMenu(items)
    if (choice === 'link') window.stellwerk.openExternal(item.url!)
    else if (choice) void run(item, choice.slice(2))
  }

  const row = (item: ListItem, depth: number): React.JSX.Element => {
    const open = ui.expanded.includes(item.id)
    const primary = item.actions?.filter((a) => a.primary) ?? []
    return (
      <div key={item.id} role="treeitem" aria-expanded={item.expandable ? open : undefined}>
        <div
          className={`pl-row ${busy === item.id ? 'busy' : ''}`}
          style={{ paddingLeft: 14 + depth * 22 }}
          tabIndex={0}
          onClick={() => item.expandable && toggle(item)}
          onDoubleClick={() => !item.expandable && item.url && window.stellwerk.openExternal(item.url)}
          onContextMenu={(e) => {
            e.preventDefault()
            void menu(item)
          }}
          onKeyDown={(e) => {
            if (e.target !== e.currentTarget) return
            if (item.expandable && (e.key === 'Enter' || e.key === ' ')) {
              e.preventDefault()
              toggle(item)
            }
          }}
        >
          <span className={`pl-chevron ${item.expandable ? '' : 'none'} ${open ? 'open' : ''}`}>›</span>
          {item.status && <span className={`dot ${STATUS_DOT[item.status]}`} />}
          <span className="pl-text">
            <span className="pl-title">{item.title}</span>
            {item.subtitle && <span className="pl-sub">{item.subtitle}</span>}
          </span>
          {primary.map((a) => (
            <button
              key={a.id}
              className="pill-btn"
              disabled={busy !== null}
              onClick={(e) => {
                e.stopPropagation()
                void run(item, a.id)
              }}
            >
              {a.label}
            </button>
          ))}
          {item.badge && <span className="pl-badge">{item.badge}</span>}
          {item.time !== undefined && (
            <span className="pl-time" title={new Date(item.time).toLocaleString()}>
              {relativeTime(item.time)}
            </span>
          )}
          {(item.actions?.length || item.url) && (
            <button
              className="icon-btn pl-more"
              title={t('view.actions')}
              onClick={(e) => {
                e.stopPropagation()
                void menu(item)
              }}
            >
              ⋯
            </button>
          )}
        </div>
        {open && item.children?.map((c) => row(c, depth + 1))}
      </div>
    )
  }

  const { model } = ui
  const count = model?.sections.reduce((n, s) => n + s.items.length, 0) ?? 0
  const message = error ? { kind: 'error' as const, text: error, hint: undefined } : model?.message
  return (
    <div className="plugin-view">
      <div className="pl-bar">
        {model?.filters?.map((f) => (
          <label key={f.id} className="pl-filter">
            <span>{f.label}</span>
            <select
              value={f.value}
              onChange={(e) => {
                update({ filters: { ...ui.filters, [f.id]: e.target.value } })
                void load()
              }}
            >
              {f.options.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </select>
          </label>
        ))}
        <span className="side-spacer" />
        <button
          className={`icon-btn ${loading ? 'pl-loading' : ''}`}
          title={t('view.reload')}
          onClick={() => void load()}
        >
          ↻
        </button>
      </div>
      {message && (
        <div className={`pl-message ${message.kind}`} role={message.kind === 'error' ? 'alert' : undefined}>
          <div>{message.text}</div>
          {message.hint && <div className="pl-hint">{message.hint}</div>}
        </div>
      )}
      <div className="pl-list" role="tree">
        {model?.sections.map((s) => (
          <section key={s.id}>
            {s.title && <h3 className="pl-section">{s.title}</h3>}
            {s.items.map((i) => row(i, 0))}
          </section>
        ))}
        {!count && !message && (
          <div className="pl-empty">{loading || !model ? t('view.loading') : t('view.empty')}</div>
        )}
      </div>
    </div>
  )
}
