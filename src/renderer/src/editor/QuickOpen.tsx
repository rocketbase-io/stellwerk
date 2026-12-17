import { useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { fuzzyFilter, type FuzzyMatch } from './fuzzy'
import { fileIcon } from './icons'
import { baseName, dirName } from './tree'
import { currentPath, openFile, type GroupEditor } from './state'
import { IS_MAC } from '../format'

/** ⌘P: Datei per Namen öffnen – zentriertes Overlay wie Spotlight. */
export function QuickOpen({ g, onClose }: { g: GroupEditor; onClose(): void }): React.JSX.Element {
  const { t } = useTranslation('editor')
  const [query, setQuery] = useState('')
  const [sel, setSel] = useState(0)
  const listRef = useRef<HTMLDivElement>(null)
  const current = currentPath(g)

  const results: FuzzyMatch[] = useMemo(() => {
    if (!query.trim()) {
      const files = new Set(g.files)
      const recent = g.recent.filter((p) => files.has(p) && p !== current)
      const rest = g.files.filter((p) => !recent.includes(p)).slice(0, 40)
      return [...recent, ...rest].slice(0, 60).map((path) => ({ path, score: 0, hits: [] }))
    }
    return fuzzyFilter(query, g.files)
  }, [query, g.files, g.recent, current])
  const recentCount = query.trim() ? 0 : g.recent.filter((p) => g.files.includes(p) && p !== current).length

  useEffect(() => {
    listRef.current?.querySelector('.qo-item.sel')?.scrollIntoView({ block: 'nearest' })
  }, [sel])

  const pick = (m: FuzzyMatch | undefined, pin: boolean): void => {
    if (!m) return
    openFile(g.groupId, m.path, pin)
    onClose()
  }

  return (
    <div className="overlay" onMouseDown={onClose}>
      <div className="quick-open" onMouseDown={(e) => e.stopPropagation()}>
        <input
          autoFocus
          className="qo-input"
          placeholder={t('quickOpen.placeholder')}
          value={query}
          spellCheck={false}
          onChange={(e) => {
            setQuery(e.target.value)
            setSel(0)
          }}
          onKeyDown={(e) => {
            if (e.key === 'Escape') onClose()
            else if (e.key === 'ArrowDown') {
              e.preventDefault()
              setSel((s) => Math.min(results.length - 1, s + 1))
            } else if (e.key === 'ArrowUp') {
              e.preventDefault()
              setSel((s) => Math.max(0, s - 1))
            } else if (e.key === 'Enter') pick(results[sel], true)
          }}
        />
        <div className="qo-list" ref={listRef}>
          {results.length === 0 && <div className="qo-empty">{t('quickOpen.empty')}</div>}
          {results.map((m, i) => {
            const icon = fileIcon(m.path)
            const nameStart = m.path.lastIndexOf('/') + 1
            return (
              <div key={m.path}>
                {i === 0 && recentCount > 0 && <div className="qo-section">{t('quickOpen.recent')}</div>}
                {i === recentCount && recentCount > 0 && (
                  <div className="qo-section">{t('quickOpen.files')}</div>
                )}
                <div
                  className={`qo-item ${i === sel ? 'sel' : ''}`}
                  onMouseMove={() => setSel(i)}
                  onClick={() => pick(m, true)}
                >
                  <span className="file-icon" style={{ color: icon.color }}>
                    {icon.glyph}
                  </span>
                  <span className="qo-name">{highlight(baseName(m.path), m.hits, nameStart)}</span>
                  <span className="qo-dir">{highlight(dirName(m.path), m.hits, 0)}</span>
                  {g.marks[m.path] && (
                    <span className={`tree-mark mark-${g.marks[m.path]}`}>{g.marks[m.path]}</span>
                  )}
                </div>
              </div>
            )
          })}
        </div>
        <div className="qo-foot">
          <span>{t('quickOpen.select')}</span>
          <span>{t('quickOpen.open')}</span>
          <span>{t('quickOpen.close')}</span>
          <span className="qo-foot-right">{IS_MAC ? '⌘P' : t('keys.ctrlShift', { key: 'P' })}</span>
        </div>
      </div>
    </div>
  )
}

/** Markiert getroffene Zeichen; `offset` = Position des Textes im vollen Pfad. */
function highlight(text: string, hits: number[], offset: number): React.ReactNode {
  if (!hits.length) return text
  const set = new Set(hits)
  const out: React.ReactNode[] = []
  let run = ''
  let on = false
  for (let i = 0; i < text.length; i++) {
    const hit = set.has(offset + i)
    if (hit !== on && run) {
      out.push(on ? <b key={i}>{run}</b> : run)
      run = ''
    }
    on = hit
    run += text[i]
  }
  if (run) out.push(on ? <b key="end">{run}</b> : run)
  return out
}
