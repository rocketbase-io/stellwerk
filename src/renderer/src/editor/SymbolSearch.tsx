import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { openSymbol, searchSymbols, type SymbolHit } from './lsp/session'
import { fileIcon } from './icons'
import { IS_MAC } from '../format'

/** Kurzzeichen je LSP-SymbolKind (Klasse, Methode, Feld …), wie in den Listen von IntelliJ. */
export const KIND: Record<number, string> = {
  5: 'C',
  6: 'm',
  7: 'p',
  8: 'f',
  9: 'c',
  10: 'E',
  11: 'I',
  12: 'ƒ',
  13: 'v',
  14: 'K',
  22: 'e',
  23: 'S',
  26: 'T',
}
/** Klassen, Schnittstellen, Enums zuerst (wie „Go to Class“), dann der Rest. */
const TYPE_KINDS = new Set([5, 10, 11, 23, 26])

/** ⌘O: Klassen und Symbole im ganzen Projekt über die Language Server suchen. */
export function SymbolSearch({ groupId, onClose }: { groupId: string; onClose(): void }): React.JSX.Element {
  const { t } = useTranslation('editor')
  const [query, setQuery] = useState('')
  const [hits, setHits] = useState<SymbolHit[]>([])
  const [loading, setLoading] = useState(false)
  const [sel, setSel] = useState(0)
  const listRef = useRef<HTMLDivElement>(null)

  // Suche verzögert starten; Zustand nur im Rückruf setzen (leere Eingabe räumt `onChange` ab).
  useEffect(() => {
    const q = query.trim()
    if (!q) return
    let stale = false
    const timer = window.setTimeout(() => {
      void searchSymbols(groupId, q).then((r) => {
        if (stale) return
        const lower = q.toLowerCase()
        r.sort(
          (a, b) =>
            Number(TYPE_KINDS.has(b.kind)) - Number(TYPE_KINDS.has(a.kind)) ||
            Number(b.name.toLowerCase().startsWith(lower)) - Number(a.name.toLowerCase().startsWith(lower)) ||
            a.name.length - b.name.length ||
            a.name.localeCompare(b.name),
        )
        setHits(r.slice(0, 80))
        setSel(0)
        setLoading(false)
      })
    }, 150)
    return () => {
      stale = true
      window.clearTimeout(timer)
    }
  }, [query, groupId])

  useEffect(() => {
    listRef.current?.querySelector('.qo-item.sel')?.scrollIntoView({ block: 'nearest' })
  }, [sel])

  const pick = (h: SymbolHit | undefined): void => {
    if (!h) return
    openSymbol(groupId, h)
    onClose()
  }

  return (
    <div className="overlay" onMouseDown={onClose}>
      <div className="quick-open" onMouseDown={(e) => e.stopPropagation()}>
        <input
          autoFocus
          className="qo-input"
          placeholder={t('symbols.placeholder')}
          value={query}
          spellCheck={false}
          onChange={(e) => {
            setQuery(e.target.value)
            setLoading(!!e.target.value.trim())
            if (!e.target.value.trim()) setHits([])
          }}
          onKeyDown={(e) => {
            if (e.key === 'Escape') onClose()
            else if (e.key === 'ArrowDown') {
              e.preventDefault()
              setSel((s) => Math.min(hits.length - 1, s + 1))
            } else if (e.key === 'ArrowUp') {
              e.preventDefault()
              setSel((s) => Math.max(0, s - 1))
            } else if (e.key === 'Enter') pick(hits[sel])
          }}
        />
        <div className="qo-list" ref={listRef}>
          {!query.trim() && <div className="qo-empty">{t('symbols.hint')}</div>}
          {query.trim() && !loading && hits.length === 0 && (
            <div className="qo-empty">{t('symbols.empty')}</div>
          )}
          {hits.map((h, i) => {
            const icon = fileIcon(h.path)
            return (
              <div
                key={`${h.path}:${h.line}:${h.name}:${i}`}
                className={`qo-item ${i === sel ? 'sel' : ''}`}
                onMouseMove={() => setSel(i)}
                onClick={() => pick(h)}
                title={`${h.path}:${h.line}`}
              >
                <span className="sym-kind">{KIND[h.kind] ?? '·'}</span>
                <span className="qo-name">{h.name}</span>
                <span className="qo-dir">{h.container}</span>
                <span className="qo-dir sym-file">
                  <span className="file-icon" style={{ color: icon.color }}>
                    {icon.glyph}
                  </span>{' '}
                  {h.path.slice(h.path.lastIndexOf('/') + 1)}
                </span>
              </div>
            )
          })}
        </div>
        <div className="qo-foot">
          <span>{t('quickOpen.select')}</span>
          <span>{t('quickOpen.open')}</span>
          <span>{t('quickOpen.close')}</span>
          <span className="qo-foot-right">{IS_MAC ? '⌘O' : 'Ctrl+Alt+Shift+N'}</span>
        </div>
      </div>
    </div>
  )
}
