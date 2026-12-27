import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { locale, t } from '@shared/i18n'
import { addDays, dayStart, formatHours, isoWeek, weekStart } from '@shared/time'
import type { AppState, TimeKind } from '@shared/types'
import { showMenu } from '../menu/store'
import { BlockDetail, DraftForm } from './BlockDetail'
import { Report } from './Report'
import { bundle, kindLabel, summarize } from './stats'
import { KIND_COLOR, projectColor, useNow, useTimeBlocks } from './useTimeBlocks'
import { WeekCalendar } from './WeekCalendar'
import './time.css'

export type TimesMode = 'calendar' | 'report'
type Period = 'week' | 'month' | '30d'

const SINGLE_KEY = 'stellwerk.timesSingle'
const PERIODS: Period[] = ['week', 'month', '30d']
const periodLabel = (x: Period): string =>
  t(x === '30d' ? 'time:panel.period.days30' : `time:panel.period.${x}`)

function range(period: Period, anchor: number): { from: number; to: number; prevFrom: number } {
  if (period === 'week') {
    const from = weekStart(anchor)
    return { from, to: addDays(from, 7), prevFrom: addDays(from, -7) }
  }
  if (period === 'month') {
    const d = new Date(anchor)
    const from = new Date(d.getFullYear(), d.getMonth(), 1).getTime()
    return {
      from,
      to: new Date(d.getFullYear(), d.getMonth() + 1, 1).getTime(),
      prevFrom: new Date(d.getFullYear(), d.getMonth() - 1, 1).getTime(),
    }
  }
  const to = addDays(dayStart(anchor), 1)
  return { from: addDays(to, -30), to, prevFrom: addDays(to, -60) }
}

function shift(period: Period, anchor: number, dir: number): number {
  if (period === 'week') return addDays(anchor, 7 * dir)
  if (period === 'month') {
    const d = new Date(anchor)
    return new Date(d.getFullYear(), d.getMonth() + dir, 1).getTime()
  }
  return addDays(anchor, 30 * dir)
}

function rangeLabel(period: Period, from: number, to: number): string {
  const f = (ms: number, o: Intl.DateTimeFormatOptions): string =>
    new Date(ms).toLocaleDateString(locale(), o)
  if (period === 'month') return f(from, { month: 'long', year: 'numeric' })
  const last = addDays(to, -1)
  const span = `${f(from, { day: 'numeric', month: 'short' })} – ${f(last, { day: 'numeric', month: 'short' })}`
  return period === 'week' ? t('time:panel.weekRange', { week: isoWeek(from), span }) : span
}

interface Props {
  app: AppState
  /** Projekt-Sicht: nur diese Gruppe; weggelassen = alle Projekte. */
  groupId?: string
  mode: TimesMode
  /** Gesamtübersicht: in die Projekt-Sicht einer Gruppe springen. */
  onOpenProject?: (groupId: string) => void
}

/** Zeiten als Wochenkalender oder Report, mit Navigation, Detailpanel und eigenen Einträgen. */
export function TimesPanel({ app, groupId, mode, onOpenProject }: Props): React.JSX.Element {
  const [anchor, setAnchor] = useState(() => Date.now())
  const [period, setPeriod] = useState<Period>('week')
  const [selected, setSelectedState] = useState<string | null>(null)
  /** Arbeitsphase, aus der ein einzelner Block geöffnet wurde (für „zurück“). */
  const [parent, setParent] = useState<string | null>(null)
  const setSelected = (id: string | null): void => {
    setSelectedState(id)
    setParent(null)
  }
  const [draft, setDraft] = useState<{ start: number; end: number } | null>(null)
  const [hidden, setHidden] = useState<Set<string>>(new Set())
  const [single, setSingleState] = useState(() => localStorage.getItem(SINGLE_KEY) === '1')
  const setSingle = (v: boolean): void => {
    setSingleState(v)
    localStorage.setItem(SINGLE_KEY, v ? '1' : '0')
  }
  const all = !groupId
  const { t } = useTranslation('time')

  const p: Period = mode === 'calendar' ? 'week' : period
  const r = range(p, anchor)
  const { blocks: loaded } = useTimeBlocks(mode === 'report' ? r.prevFrom : r.from, r.to, groupId)
  const blocks = useMemo(() => loaded.filter((b) => !hidden.has(b.groupId)), [loaded, hidden])
  const current = useMemo(
    () => blocks.filter((b) => b.end > r.from && b.start < r.to),
    [blocks, r.from, r.to],
  )
  const prev = useMemo(
    () => blocks.filter((b) => b.end > r.prevFrom && b.start < r.from),
    [blocks, r.prevFrom, r.from],
  )
  const shown = useMemo(() => (single ? current : bundle(current)), [single, current])
  const sum = useMemo(() => summarize(current, r.from, r.to), [current, r.from, r.to])
  const topics = useMemo(
    () => [...new Set(loaded.map((b) => b.topic).filter((t): t is string => Boolean(t)))].sort(),
    [loaded],
  )
  const block = selected
    ? (loaded.find((b) => b.id === selected) ?? shown.find((b) => b.id === selected) ?? null)
    : null
  const now = useNow()
  const isNow = r.from <= now && now < r.to

  // Projekt-Summen für die Legende der Gesamtübersicht (ohne Filter, damit Ausgeblendetes sichtbar bleibt).
  const perProject = useMemo(() => {
    if (!all) return []
    const inRange = loaded.filter((b) => b.end > r.from && b.start < r.to)
    return app.groups
      .map((g) => ({
        g,
        ms: summarize(
          inRange.filter((b) => b.groupId === g.id),
          r.from,
          r.to,
        ).total,
      }))
      .filter((x) => x.ms > 0)
  }, [all, loaded, app.groups, r.from, r.to])

  const exportTimes = async (): Promise<void> => {
    const format = await showMenu([
      { id: 'csv', label: t('panel.exportCsv') },
      { id: 'json', label: t('panel.exportJson') },
    ])
    if (format !== 'csv' && format !== 'json') return
    await window.stellwerk.timeExport({ from: r.from, to: r.to, groupId, format, skip: [...hidden] })
  }

  const toggleHidden = (id: string): void =>
    setHidden((cur) => {
      const next = new Set(cur)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })

  return (
    <div className="times-panel">
      <div className="times-toolbar">
        <div className="tt-nav">
          <button className="tt-btn" title={t('panel.back')} onClick={() => setAnchor(shift(p, anchor, -1))}>
            ‹
          </button>
          <button className={`tt-btn today ${isNow ? 'on' : ''}`} onClick={() => setAnchor(Date.now())}>
            {t('panel.today')}
          </button>
          <button
            className="tt-btn"
            title={t('panel.forward')}
            onClick={() => setAnchor(shift(p, anchor, 1))}
          >
            ›
          </button>
          <span className="tt-range">{rangeLabel(p, r.from, r.to)}</span>
        </div>
        {mode === 'report' && (
          <div className="seg">
            {PERIODS.map((x) => (
              <button key={x} className={period === x ? 'on' : ''} onClick={() => setPeriod(x)}>
                {periodLabel(x)}
              </button>
            ))}
          </div>
        )}
        {mode === 'calendar' && (
          <div className="seg" title={t('panel.bundleTitle')}>
            <button className={single ? '' : 'on'} onClick={() => setSingle(false)}>
              {t('panel.bundled')}
            </button>
            <button className={single ? 'on' : ''} onClick={() => setSingle(true)}>
              {t('panel.single')}
            </button>
          </div>
        )}
        <button
          className="tt-btn tt-export"
          title={t('panel.exportTitle')}
          disabled={current.length === 0}
          onClick={() => void exportTimes()}
        >
          {t('panel.export')}
        </button>
        {mode === 'calendar' && (
          <div className="tt-sums">
            <span className="tt-sum strong" title={t('panel.totalTitle')}>
              {formatHours(sum.total)}
            </span>
            {(['build', 'plan', 'manual'] as TimeKind[]).map(
              (k) =>
                sum.byKind[k] > 0 && (
                  <span key={k} className="tt-sum">
                    <i
                      style={{ background: all ? 'var(--muted)' : KIND_COLOR[k] }}
                      className={all ? `pat-${k}` : ''}
                    />
                    {kindLabel(k)} {formatHours(sum.byKind[k])}
                  </span>
                ),
            )}
            {sum.agent > 0 && (
              <span className="tt-sum" title={t('panel.agentTitle')}>
                Claude {formatHours(sum.agent)}
              </span>
            )}
          </div>
        )}
      </div>

      {all && perProject.length > 0 && (
        <div className="times-legend">
          {perProject.map(({ g, ms }) => (
            <span key={g.id} className={`tl-chip ${hidden.has(g.id) ? 'off' : ''}`}>
              <button
                className="tl-toggle"
                title={hidden.has(g.id) ? t('panel.show') : t('panel.hide')}
                onClick={() => toggleHidden(g.id)}
              >
                <i style={{ background: projectColor(app.groups, g.id) }} />
                {g.name}
                <b>{formatHours(ms)}</b>
              </button>
              {onOpenProject && (
                <button className="tl-open" title={t('openProject')} onClick={() => onOpenProject(g.id)}>
                  ↗
                </button>
              )}
            </span>
          ))}
          {mode === 'calendar' && (
            <span className="tl-hint">
              <i className="pat-plan" /> {t('panel.hintPlan')} · <i className="pat-manual" />{' '}
              {t('panel.hintManual')}
            </span>
          )}
        </div>
      )}

      <div className={`times-body ${block || draft ? 'with-detail' : ''}`}>
        <div className="times-main">
          {mode === 'calendar' ? (
            <WeekCalendar
              blocks={shown}
              from={r.from}
              groups={app.groups}
              colorBy={all ? 'project' : 'kind'}
              selectedId={selected}
              draft={draft}
              onSelect={(id) => {
                setSelected(id)
                setDraft(null)
              }}
              onDraft={(start, end) => {
                setDraft({ start, end })
                setSelected(null)
              }}
              onMoveManual={(id, start, end) => void window.stellwerk.timeEdit(id, { start, end })}
            />
          ) : (
            <Report
              blocks={current}
              prevBlocks={prev}
              from={r.from}
              to={r.to}
              prevFrom={r.prevFrom}
              groups={app.groups}
              allProjects={all}
              onSelect={setSelected}
            />
          )}
        </div>
        {draft && app.groups.length > 0 && (
          <DraftForm
            key={`${draft.start}-${draft.end}`}
            draft={draft}
            app={app}
            groupId={groupId}
            topics={topics}
            onDone={(id) => {
              setDraft(null)
              setSelected(id)
            }}
          />
        )}
        {block && !draft && (
          <BlockDetail
            key={`${block.id}|${block.title}|${block.description}|${block.topic}`}
            block={block}
            app={app}
            topics={topics}
            onClose={() => setSelected(null)}
            onOpenProject={onOpenProject}
            onSelect={(id) => {
              setParent(block.members ? block.id : null)
              setSelectedState(id)
            }}
            onBack={parent ? () => setSelected(parent) : undefined}
          />
        )}
      </div>
    </div>
  )
}
