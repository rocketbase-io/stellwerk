import { useEffect, useReducer } from 'react'
import { useTranslation } from 'react-i18next'
import { monaco } from './monaco'
import { restartJava, stopJava, useJavaStatus, type JavaStatus } from './lsp/java'

interface Props {
  groupId: string
  root: string
  /** Projekt mit Maven/Gradle (dann Java-Status immer zeigen, auch bei anderen Dateien). */
  javaProject: boolean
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
  const { t } = useTranslation('editor')
  const [, rerender] = useReducer((x: number) => x + 1, 0)
  const ed = p.editor
  const java = useJavaStatus(p.groupId)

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
        title={t('status.followTitle')}
        onClick={p.onFollow}
      >
        <span className="es-follow-dot" />
        {t('status.follow')}
      </button>
      <button className="es-item" title={t('status.showProblems')} onClick={p.onProblems}>
        <span className={p.problems.errors ? 'es-err' : ''}>⊘ {p.problems.errors}</span>
        <span className={p.problems.warnings ? 'es-warn' : ''}>△ {p.problems.warnings}</span>
      </button>
      <span className="es-spacer" />
      {model && sel && (
        <button
          className="es-item"
          title={t('status.gotoLine')}
          onClick={() => {
            ed?.focus()
            ed?.trigger('status', 'editor.action.gotoLine', null)
          }}
        >
          {t('status.position', { line: sel.positionLineNumber, col: sel.positionColumn })}
          {selected > 0 && ` ${t('status.selected', { count: selected })}`}
          {cursors > 1 && ` · ${t('status.cursors', { count: cursors })}`}
        </button>
      )}
      {opts && (
        <button className="es-item" title={t('status.changeIndent')} onClick={p.onIndent}>
          {opts.insertSpaces
            ? t('status.spaces', { n: opts.indentSize })
            : t('status.tab', { n: opts.tabSize })}
        </button>
      )}
      {model && (
        <button className="es-item" title={t('status.toggleEol')} onClick={toggleEol} disabled={p.readOnly}>
          {eol}
        </button>
      )}
      {model && (
        <span className="es-item static" title={p.readOnly ? t('status.notUtf8') : ''}>
          {p.readOnly ? t('status.latin1') : p.bom ? t('status.utf8Bom') : 'UTF-8'}
        </span>
      )}
      {java && (p.javaProject || model?.getLanguageId() === 'java') && (
        <JavaItem s={java} groupId={p.groupId} root={p.root} />
      )}
      {model && (
        <button className="es-item" title={t('status.chooseLanguage')} onClick={p.onLanguage}>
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

/** Zustand des Java Language Servers (jdtls) in der Statuszeile; Klick = Neu starten / Beenden. */
function JavaItem({ s, groupId, root }: { s: JavaStatus; groupId: string; root: string }): React.JSX.Element {
  const { t } = useTranslation('editor')
  const pct = s.progress !== undefined ? ` ${s.progress} %` : ''
  const label =
    s.state === 'error' ? t(`java.error.${s.code ?? 'crash'}`) : `${t(`java.state.${s.state}`)}${pct}`
  const title = [t('java.title'), s.message].filter(Boolean).join(' – ')
  const menu = async (): Promise<void> => {
    const off = s.state === 'stopped'
    const choice = await window.stellwerk.popupMenu([
      { id: 'restart', label: off ? t('java.start') : t('java.restart') },
      ...(off ? [] : [{ id: 'stop', label: t('java.stop') }]),
    ])
    if (choice === 'restart') restartJava(groupId, root)
    else if (choice === 'stop') stopJava(groupId)
  }
  return (
    <button className={`es-item es-java ${s.state}`} title={title} onClick={() => void menu()}>
      {s.state !== 'ready' && s.state !== 'error' && s.state !== 'stopped' && <span className="es-spin" />}
      {label}
    </button>
  )
}
