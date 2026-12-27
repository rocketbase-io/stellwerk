import { IS_MAC } from '../format'
import { useEffect, useReducer } from 'react'
import { useTranslation } from 'react-i18next'
import { monaco } from './monaco'
import type { LspLang } from '@shared/types'
import { restartServer, stopServer, useLspStatus, type LspUiStatus } from './lsp/session'
import { serverById, serverForLanguage } from './lsp/servers'
import { showMenu } from '../menu/store'

interface Props {
  groupId: string
  root: string
  /** Server des Projekts (Maven/Gradle, tsconfig): ihr Status steht auch bei anderen Dateien da. */
  projectLangs: LspLang[]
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
          title={t('status.gotoLineKey', { key: IS_MAC ? '⌃G' : 'Ctrl+G' })}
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
      <ServerItem
        groupId={p.groupId}
        root={p.root}
        lang={(model && serverForLanguage(model.getLanguageId())?.id) || p.projectLangs[0] || null}
      />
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

/** Zustand des Language Servers zur aktuellen Datei; Klick = Neu starten / Beenden. */
function ServerItem(p: { groupId: string; root: string; lang: LspLang | null }): React.JSX.Element | null {
  const { t } = useTranslation('editor')
  const s: LspUiStatus | null = useLspStatus(p.groupId, p.lang)
  // Projekt auf einem Host: dort laufen noch keine Sprachserver, das ist kein Fehler der Datei.
  if (!p.lang || !s || s.code === 'remote') return null
  const lang = p.lang
  const name = serverById(lang).name
  const size = serverById(lang).askBeforeInstall ?? ''
  const pct = s.progress !== undefined ? ` ${s.progress} %` : ''
  const label =
    s.state === 'error'
      ? t(`lsp.error.${s.code ?? 'crash'}`, { name })
      : `${t(`lsp.state.${s.state}`, { name, size })}${pct}`
  const title = [t('lsp.title', { name }), s.note, s.message].filter(Boolean).join(' – ')
  const menu = async (): Promise<void> => {
    if (s.state === 'offer') {
      const choice = await showMenu([
        { id: 'install', label: t('lsp.install', { name, size }) },
        { id: 'never', label: t('lsp.notForProject') },
      ])
      if (choice === 'install') restartServer(p.groupId, p.root, lang)
      else if (choice === 'never') stopServer(p.groupId, lang)
      return
    }
    const off = s.state === 'stopped' || s.state === 'error' || s.state === 'idle'
    const choice = await showMenu([
      { id: 'restart', label: off ? t('lsp.start', { name }) : t('lsp.restart', { name }) },
      ...(s.state === 'stopped' ? [] : [{ id: 'stop', label: t('lsp.stop', { name }) }]),
    ])
    if (choice === 'restart') restartServer(p.groupId, p.root, lang)
    else if (choice === 'stop') stopServer(p.groupId, lang)
  }
  return (
    <button className={`es-item es-java ${s.state}`} title={title} onClick={() => void menu()}>
      {s.state !== 'ready' && s.state !== 'error' && s.state !== 'stopped' && s.state !== 'offer' && (
        <span className="es-spin" />
      )}
      {label}
    </button>
  )
}
