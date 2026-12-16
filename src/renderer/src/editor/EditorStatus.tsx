import { useEffect, useReducer } from 'react'
import { monaco } from './monaco'

interface Props {
  editor: monaco.editor.ICodeEditor | null
  /** Nur lesend (kein UTF-8). */
  readOnly: boolean
  bom: boolean
  problems: { errors: number; warnings: number }
  onProblems(): void
  onLanguage(): void
  onIndent(): void
  follow: boolean
  onFollow(): void
}

const EOL_LABEL: Record<string, string> = { '\n': 'LF', '\r\n': 'CRLF' }

/** Statuszeile unter dem Editor: Position, Einrückung, Zeilenende, Kodierung, Sprache, Probleme. */
export function EditorStatus(p: Props): React.JSX.Element {
  const [, rerender] = useReducer((x: number) => x + 1, 0)
  const ed = p.editor

  useEffect(() => {
    if (!ed) return
    const subs = [
      ed.onDidChangeCursorSelection(rerender),
      ed.onDidChangeModel(rerender),
      ed.onDidChangeModelLanguage(rerender),
      ed.onDidChangeModelOptions(rerender),
      ed.onDidChangeModelContent(rerender),
    ]
    return () => subs.forEach((s) => s.dispose())
  }, [ed])

  const model = ed?.getModel() ?? null
  const sel = ed?.getSelection()
  const selected = sel && model && !sel.isEmpty() ? model.getValueInRange(sel).length : 0
  const cursors = ed?.getSelections()?.length ?? 0
  const opts = model?.getOptions()
  const lang = model ? languageName(model.getLanguageId()) : ''
  const eol = model ? (EOL_LABEL[model.getEOL()] ?? 'LF') : ''

  const toggleEol = (): void => {
    if (!model) return
    model.pushEOL(
      model.getEOL() === '\n' ? monaco.editor.EndOfLineSequence.CRLF : monaco.editor.EndOfLineSequence.LF,
    )
  }

  return (
    <div className="editor-status">
      <button
        className={`es-item es-follow ${p.follow ? 'on' : ''}`}
        title="Folgen: Dateien, die Claude (oder ein anderes Programm) ändert, öffnen und zur Änderung springen"
        onClick={p.onFollow}
      >
        <span className="es-follow-dot" />
        Folgen
      </button>
      <button className="es-item" title="Probleme anzeigen" onClick={p.onProblems}>
        <span className={p.problems.errors ? 'es-err' : ''}>⊘ {p.problems.errors}</span>
        <span className={p.problems.warnings ? 'es-warn' : ''}>△ {p.problems.warnings}</span>
      </button>
      <span className="es-spacer" />
      {model && sel && (
        <button
          className="es-item"
          title="Gehe zu Zeile (⌃G)"
          onClick={() => {
            ed?.focus()
            ed?.trigger('status', 'editor.action.gotoLine', null)
          }}
        >
          Z {sel.positionLineNumber}, Sp {sel.positionColumn}
          {selected > 0 && ` (${selected} ausgewählt)`}
          {cursors > 1 && ` · ${cursors} Cursor`}
        </button>
      )}
      {opts && (
        <button className="es-item" title="Einrückung ändern" onClick={p.onIndent}>
          {opts.insertSpaces ? `Leerzeichen: ${opts.indentSize}` : `Tab: ${opts.tabSize}`}
        </button>
      )}
      {model && (
        <button className="es-item" title="Zeilenende umstellen" onClick={toggleEol} disabled={p.readOnly}>
          {eol}
        </button>
      )}
      {model && (
        <span
          className="es-item static"
          title={p.readOnly ? 'Kein gültiges UTF-8 – nur lesend geöffnet' : ''}
        >
          {p.readOnly ? 'Latin-1 · nur lesen' : p.bom ? 'UTF-8 mit BOM' : 'UTF-8'}
        </span>
      )}
      {model && (
        <button className="es-item" title="Sprache wählen" onClick={p.onLanguage}>
          {lang}
        </button>
      )}
    </div>
  )
}

export function languageName(id: string): string {
  const l = monaco.languages.getLanguages().find((x) => x.id === id)
  return l?.aliases?.[0] ?? id
}
