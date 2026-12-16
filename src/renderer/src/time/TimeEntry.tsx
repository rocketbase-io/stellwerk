import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { addDays, formatHours, unionMs, weekStart } from '@shared/time'
import { useTimeBlocks } from './useTimeBlocks'
import { TimeIcon } from './TimeIcon'

/** Eintrag in der Seitenleiste: Gesamt-Zeiterfassung mit der Summe dieser Woche. */
export function TimeEntry({ active, onOpen }: { active: boolean; onOpen(): void }): React.JSX.Element {
  const [from] = useState(() => weekStart(Date.now()))
  const to = addDays(from, 7)
  const { blocks } = useTimeBlocks(from, to)
  const total = useMemo(() => unionMs(blocks, from, to), [blocks, from, to])
  const live = blocks.some((b) => b.open)
  const { t } = useTranslation('time')
  return (
    <button className={`time-entry ${active ? 'active' : ''}`} onClick={onOpen} title={t('entry.title')}>
      <span className="te-icon">
        <TimeIcon size={16} live={live} />
      </span>
      <span className="te-label">{t('entry.label')}</span>
      {live && <span className="te-live" title={t('entry.live')} />}
      <span className="te-total">
        {total > 0 ? t('entry.thisWeek', { hours: formatHours(total) }) : t('entry.thisWeekNone')}
      </span>
    </button>
  )
}
