import { forwardRef, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { SearchHit, SearchOptions, SearchResult } from '@shared/types'
import { fileIcon } from './icons'
import { baseName, dirName } from './tree'
import { revealLine, type GroupEditor } from './state'

export interface SearchPanelHandle {
  focus(text?: string): void
}

/** Volltextsuche im Projekt (ripgrep bzw. git grep im Main-Prozess). */
export const SearchPanel = forwardRef<SearchPanelHandle, { g: GroupEditor }>(function SearchPanel(
  { g },
  ref,
) {
  const { t: tr } = useTranslation('editor')
  const [opts, setOpts] = useState<SearchOptions>({
    query: '',
    caseSensitive: false,
    wholeWord: false,
    regex: false,
  })
  const [result, setResult] = useState<SearchResult | null>(null)
  const [busy, setBusy] = useState(false)
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set())
  const inputRef = useRef<HTMLInputElement>(null)
  const seq = useRef(0)

  useImperativeHandle(ref, () => ({
    focus(text) {
      if (text) setOpts((o) => ({ ...o, query: text }))
      requestAnimationFrame(() => {
        inputRef.current?.focus()
        inputRef.current?.select()
      })
    },
  }))

  useEffect(() => {
    const id = ++seq.current
    if (!opts.query) {
      setResult(null)
      setBusy(false)
      return
    }
    setBusy(true)
    const t = window.setTimeout(() => {
      void window.stellwerk.filesSearch(g.groupId, opts).then((r) => {
        if (id !== seq.current) return
        setResult(r)
        setBusy(false)
        setCollapsed(new Set())
      })
    }, 220)
    return () => window.clearTimeout(t)
  }, [opts, g.groupId])

  const byFile = useMemo(() => {
    const m = new Map<string, SearchHit[]>()
    for (const h of result?.hits ?? []) {
      const list = m.get(h.file)
      if (list) list.push(h)
      else m.set(h.file, [h])
    }
    return m
  }, [result])

  const toggle = (k: keyof Omit<SearchOptions, 'query'>): void => setOpts((o) => ({ ...o, [k]: !o[k] }))

  return (
    <div className="side-panel">
      <div className="side-head">
        <span className="side-title">{tr('search.title')}</span>
        {busy && <span className="spinner" />}
      </div>
      <div className="search-box">
        <input
          ref={inputRef}
          className="search-input"
          placeholder={tr('search.placeholder')}
          spellCheck={false}
          value={opts.query}
          onChange={(e) => setOpts((o) => ({ ...o, query: e.target.value }))}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              const first = result?.hits[0]
              if (first)
                revealLine(g.groupId, first.file, first.line, first.text.slice(first.start, first.end))
            }
          }}
        />
        <div className="search-toggles">
          <button
            className={opts.caseSensitive ? 'on' : ''}
            title={tr('search.caseSensitive')}
            onClick={() => toggle('caseSensitive')}
          >
            Aa
          </button>
          <button
            className={opts.wholeWord ? 'on' : ''}
            title={tr('search.wholeWord')}
            onClick={() => toggle('wholeWord')}
          >
            ab
          </button>
          <button
            className={opts.regex ? 'on' : ''}
            title={tr('search.regex')}
            onClick={() => toggle('regex')}
          >
            .*
          </button>
        </div>
      </div>
      <div className="search-summary">
        {result?.error ? (
          <span className="err">{result.error}</span>
        ) : result ? (
          result.hits.length === 0 ? (
            tr('search.noHits')
          ) : (
            tr('search.summary', {
              matches: tr('search.matches', { count: result.hits.length, plus: result.truncated ? '+' : '' }),
              files: tr('search.inFiles', { count: byFile.size }),
            })
          )
        ) : (
          <span className="hint">{tr('search.hint')}</span>
        )}
      </div>
      <div className="search-results">
        {[...byFile].map(([file, hits]) => {
          const icon = fileIcon(file)
          const closed = collapsed.has(file)
          return (
            <div key={file} className="search-file">
              <div
                className="search-file-head"
                title={file}
                onClick={() =>
                  setCollapsed((c) => {
                    const n = new Set(c)
                    if (n.has(file)) n.delete(file)
                    else n.add(file)
                    return n
                  })
                }
              >
                <span className={`chev-icon ${closed ? '' : 'open'}`}>›</span>
                <span className="file-icon" style={{ color: icon.color }}>
                  {icon.glyph}
                </span>
                <span className="tree-name">{baseName(file)}</span>
                <span className="search-dir">{dirName(file)}</span>
                <span className="search-count">{hits.length}</span>
              </div>
              {!closed &&
                hits.map((h, i) => (
                  <div
                    key={i}
                    className="search-hit"
                    onClick={() => revealLine(g.groupId, h.file, h.line, h.text.slice(h.start, h.end))}
                  >
                    <span className="search-line">{h.line}</span>
                    <span className="search-text">
                      {h.text.slice(0, h.start)}
                      <mark>{h.text.slice(h.start, h.end)}</mark>
                      {h.text.slice(h.end)}
                    </span>
                  </div>
                ))}
            </div>
          )
        })}
      </div>
    </div>
  )
})
