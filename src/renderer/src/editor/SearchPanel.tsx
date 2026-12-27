import { IS_MAC } from '../format'
import { forwardRef, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { SearchHit, SearchOptions, SearchResult } from '@shared/types'
import { fileIcon } from './icons'
import { baseName, dirName } from './tree'
import { notify, revealLine, type GroupEditor } from './state'
import { replaceInFiles } from './replace'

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
    include: '',
    exclude: '',
  })
  const [result, setResult] = useState<SearchResult | null>(null)
  const [busy, setBusy] = useState(false)
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set())
  const inputRef = useRef<HTMLInputElement>(null)
  const seq = useRef(0)
  const [replaceOpen, setReplaceOpen] = useState(false)
  const [filterOpen, setFilterOpen] = useState(false)
  const [replacement, setReplacement] = useState('')
  /** Zweiter Klick bestätigt „Alle ersetzen“ (Datei oder alle). */
  const [armed, setArmed] = useState<string | null>(null)
  const [replacing, setReplacing] = useState(false)
  const [rerun, setRerun] = useState(0)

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
  }, [opts, g.groupId, rerun])

  useEffect(() => setArmed(null), [opts, replacement])

  const runReplace = async (files: string[], scope: string): Promise<void> => {
    if (armed !== scope) {
      setArmed(scope)
      return
    }
    setArmed(null)
    setReplacing(true)
    const r = await replaceInFiles(g.groupId, files, opts, replacement)
    setReplacing(false)
    setRerun((n) => n + 1)
    if (r.failed.length)
      notify(g.groupId, tr('replace.partial', { count: r.count, files: r.failed.join(', ') }), true)
    else
      notify(
        g.groupId,
        tr('replace.done', {
          matches: tr('search.matches', { count: r.count, plus: '' }),
          files: tr('search.inFiles', { count: r.files }),
        }),
      )
  }

  const byFile = useMemo(() => {
    const m = new Map<string, SearchHit[]>()
    for (const h of result?.hits ?? []) {
      const list = m.get(h.file)
      if (list) list.push(h)
      else m.set(h.file, [h])
    }
    return m
  }, [result])

  const toggle = (k: 'caseSensitive' | 'wholeWord' | 'regex'): void => setOpts((o) => ({ ...o, [k]: !o[k] }))

  return (
    <div className="side-panel">
      <div className="side-head">
        <span className="side-title">{tr('search.title')}</span>
        {busy && <span className="spinner" />}
        <span className="side-spacer" />
        <button
          className={`pill-btn ${filterOpen || opts.include || opts.exclude ? 'on' : ''}`}
          aria-expanded={filterOpen}
          title={tr('search.filterTitle')}
          onClick={() => setFilterOpen((v) => !v)}
        >
          {tr('search.filter')}
        </button>
      </div>
      <div className="search-box">
        <button
          className={`replace-toggle chev-icon ${replaceOpen ? 'open' : ''}`}
          title={tr('replace.toggle')}
          onClick={() => setReplaceOpen((v) => !v)}
        >
          ›
        </button>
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
      {replaceOpen && (
        <div className="search-box replace-box">
          <input
            className="search-input"
            placeholder={opts.regex ? tr('replace.withRegex') : tr('replace.with')}
            spellCheck={false}
            value={replacement}
            onChange={(e) => setReplacement(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) void runReplace([...byFile.keys()], '*')
            }}
          />
          <button
            className={`pill-btn ${armed === '*' ? 'danger' : ''}`}
            disabled={!result?.hits.length || replacing}
            title={tr('replace.allTitleKey', { key: IS_MAC ? '⌘↵' : 'Ctrl+Enter' })}
            onClick={() => void runReplace([...byFile.keys()], '*')}
          >
            {armed === '*'
              ? tr('replace.confirmCount', { count: result?.hits.length ?? 0 })
              : tr('replace.all')}
          </button>
        </div>
      )}
      {filterOpen &&
        (['include', 'exclude'] as const).map((k) => (
          <div key={k} className="search-box filter-box">
            <input
              className="search-input"
              placeholder={tr(`search.${k}`)}
              aria-label={tr(`search.${k}`)}
              spellCheck={false}
              value={opts[k]}
              onChange={(e) => setOpts((o) => ({ ...o, [k]: e.target.value }))}
            />
            {opts[k] && (
              <button
                className="filter-clear"
                title={tr('search.filterClear')}
                onClick={() => setOpts((o) => ({ ...o, [k]: '' }))}
              >
                ×
              </button>
            )}
          </div>
        ))}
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
                {replaceOpen && (
                  <button
                    className={`search-replace-file ${armed === file ? 'danger' : ''}`}
                    title={tr('replace.inFile')}
                    disabled={replacing}
                    onClick={(e) => {
                      e.stopPropagation()
                      void runReplace([file], file)
                    }}
                  >
                    {armed === file ? tr('replace.confirm') : '⇄'}
                  </button>
                )}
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
                      <mark className={replaceOpen ? 'replaced' : ''}>{h.text.slice(h.start, h.end)}</mark>
                      {replaceOpen && <ins>{previewReplacement(h, opts, replacement)}</ins>}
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

/** Vorschau der Ersetzung eines Treffers (mit $1 … bei Regex). */
function previewReplacement(h: SearchHit, o: SearchOptions, replacement: string): string {
  if (!o.regex) return replacement
  try {
    const re = new RegExp(o.query, o.caseSensitive ? '' : 'i')
    return h.text.slice(h.start, h.end).replace(re, replacement)
  } catch {
    return replacement
  }
}
