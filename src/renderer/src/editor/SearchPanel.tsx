import { forwardRef, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react'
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
  const [replaceOpen, setReplaceOpen] = useState(false)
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
      notify(
        g.groupId,
        `${r.count} ersetzt · nicht geändert (inzwischen bearbeitet oder ungespeichert): ${r.failed.join(', ')}`,
        true,
      )
    else notify(g.groupId, `${r.count} Treffer in ${r.files} ${r.files === 1 ? 'Datei' : 'Dateien'} ersetzt`)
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

  const toggle = (k: keyof Omit<SearchOptions, 'query'>): void => setOpts((o) => ({ ...o, [k]: !o[k] }))

  return (
    <div className="side-panel">
      <div className="side-head">
        <span className="side-title">Suchen</span>
        {busy && <span className="spinner" />}
      </div>
      <div className="search-box">
        <button
          className={`replace-toggle chev-icon ${replaceOpen ? 'open' : ''}`}
          title="Ersetzen ein/aus"
          onClick={() => setReplaceOpen((v) => !v)}
        >
          ›
        </button>
        <input
          ref={inputRef}
          className="search-input"
          placeholder="Im Projekt suchen"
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
            title="Groß-/Kleinschreibung"
            onClick={() => toggle('caseSensitive')}
          >
            Aa
          </button>
          <button
            className={opts.wholeWord ? 'on' : ''}
            title="Ganzes Wort"
            onClick={() => toggle('wholeWord')}
          >
            ab
          </button>
          <button
            className={opts.regex ? 'on' : ''}
            title="Regulärer Ausdruck"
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
            placeholder={opts.regex ? 'Ersetzen durch ($1 = Gruppe)' : 'Ersetzen durch'}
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
            title="Alle Treffer ersetzen (⌘↵)"
            onClick={() => void runReplace([...byFile.keys()], '*')}
          >
            {armed === '*' ? `${result?.hits.length ?? 0} ersetzen?` : 'Alle'}
          </button>
        </div>
      )}
      <div className="search-summary">
        {result?.error ? (
          <span className="err">{result.error}</span>
        ) : result ? (
          result.hits.length === 0 ? (
            'Keine Treffer'
          ) : (
            `${result.hits.length}${result.truncated ? '+' : ''} Treffer in ${byFile.size} ${byFile.size === 1 ? 'Datei' : 'Dateien'}`
          )
        ) : (
          <span className="hint">Groß/klein · ganzes Wort · Regex – rechts im Feld</span>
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
                    title="In dieser Datei ersetzen"
                    disabled={replacing}
                    onClick={(e) => {
                      e.stopPropagation()
                      void runReplace([file], file)
                    }}
                  >
                    {armed === file ? 'ersetzen?' : '⇄'}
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
