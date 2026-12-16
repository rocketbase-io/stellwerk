import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { locale } from '@shared/i18n'
import { dayStart, formatHours, hhmm, HOUR } from '@shared/time'
import type { TabGroup, TimeBlock, TimeKind } from '@shared/types'
import {
  dailyBars,
  dayOfMonth,
  delta,
  heatmap,
  kindLabel,
  summarize,
  topicRows,
  weekdayShort,
  type TopicRow,
} from './stats'
import { KIND_COLOR, projectColor, useNow } from './useTimeBlocks'

const KINDS: TimeKind[] = ['plan', 'build', 'manual']

interface Props {
  blocks: TimeBlock[]
  prevBlocks: TimeBlock[]
  from: number
  to: number
  prevFrom: number
  groups: TabGroup[]
  /** true = Gesamtübersicht (Verlauf nach Projekten). */
  allProjects: boolean
  onSelect(id: string): void
}

export function Report(p: Props): React.JSX.Element {
  const cur = useMemo(() => summarize(p.blocks, p.from, p.to), [p.blocks, p.from, p.to])
  const prev = useMemo(() => summarize(p.prevBlocks, p.prevFrom, p.from), [p.prevBlocks, p.prevFrom, p.from])
  const empty = cur.blocks === 0
  const { t } = useTranslation('time')

  if (empty)
    return (
      <div className="report">
        <div className="report-empty">
          <div className="report-empty-title">{t('report.emptyTitle')}</div>
          <div>{t('report.emptyText')}</div>
        </div>
      </div>
    )

  return (
    <div className="report">
      <Kpis cur={cur} prev={prev} />
      <div className="report-grid">
        <section className="card span-2">
          <Trend {...p} />
        </section>
        <section className="card">
          <Topics {...p} />
        </section>
        <section className="card">
          <Rhythm {...p} focus={cur.focus} />
        </section>
        <section className="card span-2">
          <BlockList {...p} />
        </section>
      </div>
    </div>
  )
}

// ---------- Kennzahlen ----------

function Delta({
  cur,
  prev,
  invert,
}: {
  cur: number
  prev: number
  invert?: boolean
}): React.JSX.Element | null {
  const { t } = useTranslation('time')
  const d = delta(cur, prev)
  if (d === null) return <span className="kpi-delta none">{t('report.noComparison')}</span>
  const up = d > 0
  return (
    <span
      className={`kpi-delta ${d === 0 ? 'flat' : up !== !!invert ? 'up' : 'down'}`}
      title={t('report.vsPrevious')}
    >
      {d === 0 ? '±0' : `${up ? '↑' : '↓'} ${Math.abs(d)} %`}
    </span>
  )
}

function Kpis({
  cur,
  prev,
}: {
  cur: ReturnType<typeof summarize>
  prev: ReturnType<typeof summarize>
}): React.JSX.Element {
  const { t } = useTranslation('time')
  const kindSum = KINDS.reduce((s, k) => s + cur.byKind[k], 0) || 1
  return (
    <div className="kpis">
      <div className="kpi hero">
        <span className="kpi-label">{t('report.yourTime')}</span>
        <span className="kpi-value">{formatHours(cur.total)}</span>
        <Delta cur={cur.total} prev={prev.total} />
      </div>
      <div className="kpi">
        <span className="kpi-label">{t('report.claudeWorked')}</span>
        <span className="kpi-value">{formatHours(cur.agent)}</span>
        <span className="kpi-sub">
          {cur.leverage !== null ? (
            <span title={t('report.leverageTitle')}>
              {t('report.leverage')} <b>×{cur.leverage.toFixed(1)}</b>
            </span>
          ) : (
            '–'
          )}
        </span>
      </div>
      <div className="kpi wide">
        <span className="kpi-label">{t('report.split')}</span>
        <div className="split-bar">
          {KINDS.filter((k) => cur.byKind[k] > 0).map((k) => (
            <span
              key={k}
              style={{ flexGrow: cur.byKind[k] / kindSum, background: KIND_COLOR[k] }}
              title={`${kindLabel(k)}: ${formatHours(cur.byKind[k])}`}
            />
          ))}
        </div>
        <div className="split-legend">
          {KINDS.map((k) => (
            <span key={k} className={cur.byKind[k] ? '' : 'none'}>
              <i style={{ background: KIND_COLOR[k] }} />
              {kindLabel(k)} <b>{formatHours(cur.byKind[k])}</b>
            </span>
          ))}
        </div>
      </div>
      <div className="kpi">
        <span className="kpi-label">{t('report.commits')}</span>
        <span className="kpi-value">{cur.commits}</span>
        <Delta cur={cur.commits} prev={prev.commits} />
      </div>
      <div className="kpi">
        <span className="kpi-label">{t('report.topics')}</span>
        <span className="kpi-value">{cur.topics}</span>
        <span className="kpi-sub">{t('report.blocks', { count: cur.blocks })}</span>
      </div>
    </div>
  )
}

// ---------- Verlauf ----------

function Trend(p: Props): React.JSX.Element {
  const { t } = useTranslation('time')
  const [hover, setHover] = useState<number | null>(null)
  const bars = useMemo(
    () => dailyBars(p.blocks, p.from, p.to, p.allProjects ? (b) => b.groupId : (b) => b.kind),
    [p.blocks, p.from, p.to, p.allProjects],
  )
  const keys: { key: string; label: string; color: string }[] = p.allProjects
    ? p.groups
        .filter((g) => bars.some((b) => b.parts[g.id]))
        .map((g) => ({ key: g.id, label: g.name, color: projectColor(p.groups, g.id) }))
    : KINDS.filter((k) => bars.some((b) => b.parts[k])).map((k) => ({
        key: k,
        label: kindLabel(k),
        color: KIND_COLOR[k],
      }))
  const maxMs = Math.max(HOUR, ...bars.map((b) => Object.values(b.parts).reduce((s, v) => s + v, 0)))
  const step = maxMs > 8 * HOUR ? 2 : 1
  const ticks = Array.from({ length: Math.floor(maxMs / HOUR / step) + 1 }, (_, i) => i * step)
  const many = bars.length > 10
  const today = dayStart(useNow())

  return (
    <>
      <div className="card-head">
        <h3>{t('report.trend')}</h3>
        {keys.length > 1 && (
          <div className="legend">
            {keys.map((k) => (
              <span key={k.key}>
                <i style={{ background: k.color }} />
                {k.label}
              </span>
            ))}
          </div>
        )}
      </div>
      <div className="trend">
        <div className="trend-axis">
          {ticks.map((x) => (
            <span key={x} style={{ bottom: `${((x * HOUR) / maxMs) * 100}%` }}>
              {x} h
            </span>
          ))}
        </div>
        <div className="trend-plot">
          {ticks.map((x) => (
            <div key={x} className="trend-grid" style={{ bottom: `${((x * HOUR) / maxMs) * 100}%` }} />
          ))}
          {bars.map((b, i) => (
            <div
              key={b.day}
              className={`trend-col ${hover === i ? 'hover' : ''}`}
              onMouseEnter={() => setHover(i)}
              onMouseLeave={() => setHover(null)}
            >
              <div className="trend-stack">
                {keys
                  .filter((k) => b.parts[k.key])
                  .map((k) => (
                    <span
                      key={k.key}
                      style={{ height: `${(b.parts[k.key] / maxMs) * 100}%`, background: k.color }}
                    />
                  ))}
              </div>
              <span className={`trend-label ${b.day === today ? 'today' : ''}`}>
                {many
                  ? new Date(b.day).getDate()
                  : `${weekdayShort((new Date(b.day).getDay() + 6) % 7)} ${dayOfMonth(b.day)}`}
              </span>
              {hover === i && b.total > 0 && (
                <div className="tip">
                  <div className="tip-head">
                    {new Date(b.day).toLocaleDateString(locale(), {
                      weekday: 'short',
                      day: 'numeric',
                      month: 'short',
                    })}
                    <b>{formatHours(b.total)}</b>
                  </div>
                  {keys
                    .filter((k) => b.parts[k.key])
                    .map((k) => (
                      <div key={k.key} className="tip-row">
                        <i style={{ background: k.color }} />
                        <span>{k.label}</span>
                        <b>{formatHours(b.parts[k.key])}</b>
                      </div>
                    ))}
                </div>
              )}
            </div>
          ))}
        </div>
      </div>
    </>
  )
}

// ---------- Themen ----------

function Topics(p: Props): React.JSX.Element {
  const rows = useMemo(() => topicRows(p.blocks, p.from, p.to), [p.blocks, p.from, p.to])
  const [open, setOpen] = useState<string | null | undefined>(undefined)
  const max = Math.max(1, ...rows.map((r) => r.ms))
  const { t } = useTranslation('time')
  return (
    <>
      <div className="card-head">
        <h3>{t('report.topics')}</h3>
        <span className="card-sub">{t('report.topicsSub')}</span>
      </div>
      <div className="topics">
        {rows.slice(0, 12).map((r) => (
          <TopicLine
            key={r.topic ?? '∅'}
            r={r}
            max={max}
            open={open === r.topic}
            onToggle={() => setOpen(open === r.topic ? undefined : r.topic)}
            {...p}
          />
        ))}
      </div>
    </>
  )
}

function TopicLine({
  r,
  max,
  open,
  onToggle,
  blocks,
  groups,
  allProjects,
  onSelect,
}: Props & { r: TopicRow; max: number; open: boolean; onToggle(): void }): React.JSX.Element {
  const kindSum = KINDS.reduce((s, k) => s + r.kinds[k], 0) || 1
  const items = open ? blocks.filter((b) => b.topic === r.topic) : []
  const { t } = useTranslation('time')
  return (
    <div className={`topic ${open ? 'open' : ''}`}>
      <button className="topic-row" onClick={onToggle}>
        <span className={`topic-name ${r.topic ? '' : 'none'}`}>
          {allProjects &&
            r.groupIds.map((g) => (
              <i key={g} className="td-dot" style={{ background: projectColor(groups, g) }} />
            ))}
          {r.topic ?? t('report.noTopic')}
        </span>
        <span className="topic-val">{formatHours(r.ms)}</span>
        <span className="topic-bar" style={{ width: `${(r.ms / max) * 100}%` }}>
          {KINDS.filter((k) => r.kinds[k]).map((k) => (
            <span key={k} style={{ flexGrow: r.kinds[k] / kindSum, background: KIND_COLOR[k] }} />
          ))}
        </span>
        <span className="topic-meta">
          {t('report.blocks', { count: r.blocks })}
          {r.commits > 0 && ` · ${t('report.topicCommits', { count: r.commits })}`}
        </span>
      </button>
      {open && (
        <div className="topic-items">
          {items.map((b) => (
            <button key={b.id} className="topic-item" onClick={() => onSelect(b.id)}>
              <span>
                {new Date(b.start).toLocaleDateString(locale(), { day: 'numeric', month: 'numeric' })}
              </span>
              <span className="ti-title">{b.title}</span>
              <span>{formatHours(b.end - b.start)}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

// ---------- Rhythmus ----------

function Rhythm(p: Props & { focus: number }): React.JSX.Element {
  const grid = useMemo(() => heatmap(p.blocks, p.from, p.to), [p.blocks, p.from, p.to])
  let first = 24
  let last = 0
  grid.forEach((row) =>
    row.forEach((v, h) => {
      if (v > 0) {
        first = Math.min(first, h)
        last = Math.max(last, h)
      }
    }),
  )
  first = Math.min(first, 8)
  last = Math.max(last, 18)
  const hours = Array.from({ length: last - first + 1 }, (_, i) => first + i)
  const max = Math.max(1, ...grid.flat())
  const { t } = useTranslation('time')
  return (
    <>
      <div className="card-head">
        <h3>{t('report.rhythm')}</h3>
        <span className="card-sub" title={t('report.focusTitle')}>
          {t('report.focus')} <b>{Math.round(p.focus * 100)} %</b>
        </span>
      </div>
      <div className="heat" style={{ gridTemplateColumns: `24px repeat(${hours.length}, 1fr)` }}>
        {grid.map((row, d) => (
          <div key={d} className="heat-row">
            <span className="heat-day">{weekdayShort(d)}</span>
            {hours.map((h) => {
              const v = row[h]
              return (
                <span
                  key={h}
                  className="heat-cell"
                  style={{
                    opacity: v ? 0.18 + 0.82 * (v / max) : 1,
                    background: v ? KIND_COLOR.plan : undefined,
                  }}
                  title={t('report.heatCell', {
                    day: weekdayShort(d),
                    from: h,
                    to: h + 1,
                    min: Math.round(v),
                  })}
                />
              )
            })}
          </div>
        ))}
        <div className="heat-row">
          <span />
          {hours.map((h) => (
            <span key={h} className="heat-hour">
              {h % 3 === 0 ? h : ''}
            </span>
          ))}
        </div>
      </div>
    </>
  )
}

// ---------- Liste ----------

function BlockList(p: Props): React.JSX.Element {
  const { t } = useTranslation('time')
  const byDay = new Map<number, TimeBlock[]>()
  for (const b of [...p.blocks].sort((a, b) => b.start - a.start)) {
    if (b.end <= p.from || b.start >= p.to) continue
    const d = dayStart(b.start)
    byDay.set(d, [...(byDay.get(d) ?? []), b])
  }
  return (
    <>
      <div className="card-head">
        <h3>{t('report.list')}</h3>
      </div>
      <div className="blist">
        {[...byDay.entries()].map(([d, list]) => (
          <div key={d} className="blist-day">
            <div className="blist-date">
              {new Date(d).toLocaleDateString(locale(), { weekday: 'long', day: 'numeric', month: 'long' })}
            </div>
            {list.map((b) => (
              <button key={b.id} className="blist-item" onClick={() => p.onSelect(b.id)}>
                <span className="bl-time">
                  {hhmm(b.start)}–{hhmm(b.end)}
                </span>
                <span
                  className="bl-kind"
                  style={{ background: KIND_COLOR[b.kind] }}
                  title={kindLabel(b.kind)}
                />
                <span className="bl-main">
                  <span className="bl-title">{b.title}</span>
                  <span className="bl-desc">{b.description.split('\n')[0]}</span>
                </span>
                {p.allProjects && (
                  <span className="bl-project">
                    <i className="td-dot" style={{ background: projectColor(p.groups, b.groupId) }} />
                    {p.groups.find((g) => g.id === b.groupId)?.name}
                  </span>
                )}
                {b.topic && <span className="cal-topic">{b.topic}</span>}
                <span className="bl-dur">{formatHours(b.end - b.start)}</span>
              </button>
            ))}
          </div>
        ))}
      </div>
    </>
  )
}
