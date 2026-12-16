import { useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { t as tr } from '@shared/i18n'
import { fuzzyMatch } from './fuzzy'
import { monaco } from './monaco'

export interface PaletteItem {
  id: string
  label: string
  /** Kürzel zur Anzeige. */
  keys?: string
  /** Kleiner Zusatz rechts (z. B. „Editor“). */
  hint?: string
  run(): void
}

interface Props {
  title?: string
  placeholder: string
  items: PaletteItem[]
  onClose(): void
  /** Eingabe mit `:` → Zeile, `@` → Symbol (nur in der Befehlspalette). */
  editor?: monaco.editor.ICodeEditor | null
}

/** Befehlspalette (⌘⇧P) und andere Auswahllisten (Sprache, Einrückung) – Overlay wie ⌘P. */
export function CommandPalette({ title, placeholder, items, onClose, editor }: Props): React.JSX.Element {
  const { t } = useTranslation('editor')
  const [query, setQuery] = useState('')
  const [sel, setSel] = useState(0)
  const listRef = useRef<HTMLDivElement>(null)

  const results = useMemo(() => {
    const q = query.trim()
    if (!q) return items.map((item) => ({ item, hits: [] as number[] }))
    return items
      .map((item) => {
        const m = fuzzyMatch(q, item.label)
        return m ? { item, hits: m.hits, score: m.score } : null
      })
      .filter((x): x is { item: PaletteItem; hits: number[]; score: number } => x !== null)
      .sort((a, b) => b.score - a.score)
  }, [items, query])

  useEffect(() => {
    listRef.current?.querySelector('.qo-item.sel')?.scrollIntoView({ block: 'nearest' })
  }, [sel])

  const pick = (item: PaletteItem | undefined): void => {
    if (!item) return
    onClose()
    // Nach dem Schließen ausführen – Befehle fokussieren oft den Editor.
    requestAnimationFrame(() => item.run())
  }

  const special = (value: string): boolean => {
    if (!editor) return false
    if (value.startsWith(':')) {
      onClose()
      requestAnimationFrame(() => {
        editor.focus()
        editor.trigger('palette', 'editor.action.gotoLine', null)
      })
      return true
    }
    if (value.startsWith('@')) {
      onClose()
      requestAnimationFrame(() => {
        editor.focus()
        editor.trigger('palette', 'editor.action.quickOutline', null)
      })
      return true
    }
    return false
  }

  return (
    <div className="overlay" onMouseDown={onClose}>
      <div className="quick-open" onMouseDown={(e) => e.stopPropagation()}>
        {title && <div className="qo-title">{title}</div>}
        <input
          autoFocus
          className="qo-input"
          placeholder={placeholder}
          value={query}
          spellCheck={false}
          onChange={(e) => {
            if (special(e.target.value)) return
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
            } else if (e.key === 'Enter') pick(results[sel]?.item)
          }}
        />
        <div className="qo-list" ref={listRef}>
          {results.length === 0 && <div className="qo-empty">{t('palette.empty')}</div>}
          {results.map(({ item, hits }, i) => (
            <div
              key={item.id}
              className={`qo-item ${i === sel ? 'sel' : ''}`}
              onMouseMove={() => setSel(i)}
              onClick={() => pick(item)}
            >
              <span className="qo-name">{highlight(item.label, hits)}</span>
              {item.hint && <span className="qo-dir">{item.hint}</span>}
              {item.keys && <kbd className="qo-keys">{item.keys}</kbd>}
            </div>
          ))}
        </div>
        <div className="qo-foot">
          <span>{t('quickOpen.select')}</span>
          <span>{t('palette.run')}</span>
          <span>{t('quickOpen.close')}</span>
          {editor && <span className="qo-foot-right">{t('palette.lineSymbol')}</span>}
        </div>
      </div>
    </div>
  )
}

function highlight(text: string, hits: number[]): React.ReactNode {
  if (!hits.length) return text
  const set = new Set(hits)
  return text.split('').map((ch, i) => (set.has(i) ? <b key={i}>{ch}</b> : ch))
}

/** Monaco-Aktionen des Editors als Paletteneinträge (ohne Dubletten unserer eigenen Befehle). */
export function monacoActions(editor: monaco.editor.ICodeEditor | null, skip: Set<string>): PaletteItem[] {
  if (!editor) return []
  return editor
    .getSupportedActions()
    .filter((a) => a.label && !skip.has(a.id) && a.isSupported())
    .map((a) => ({
      id: `monaco:${a.id}`,
      label: a.label,
      hint: tr('editor:palette.editorHint'),
      run: () => {
        editor.focus()
        void a.run()
      },
    }))
}
