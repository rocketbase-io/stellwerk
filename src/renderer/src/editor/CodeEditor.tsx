import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { EDITOR_OPTIONS, monaco } from './monaco'
import { getModel, saveViewState, type GroupEditor } from './state'
import { getFontSize, onFontSize } from '../terminal/registry'

interface Props {
  g: GroupEditor
  path: string
  diff: boolean
  visible: boolean
  /** Registriert Zugriff auf den aktiven Editor (für „Alles auswählen“ und Fokus). */
  onEditor(ed: monaco.editor.ICodeEditor | null): void
}

/** Monaco-Editor einer Gruppe: ein Editor, Modelle werden je Datei getauscht; Diff-Editor bei Bedarf. */
export function CodeEditor({ g, path, diff, visible, onEditor }: Props): React.JSX.Element {
  const { t } = useTranslation('editor')
  const hostRef = useRef<HTMLDivElement>(null)
  const diffHostRef = useRef<HTMLDivElement>(null)
  const edRef = useRef<monaco.editor.IStandaloneCodeEditor | null>(null)
  const diffRef = useRef<monaco.editor.IStandaloneDiffEditor | null>(null)
  const currentPath = useRef<string | null>(null)
  const entry = getModel(g.groupId, path)
  const model = entry?.model ?? null
  const [headMissing, setHeadMissing] = useState(false)

  // Editor einmal anlegen.
  useEffect(() => {
    const ed = monaco.editor.create(hostRef.current!, {
      ...EDITOR_OPTIONS,
      fontSize: getFontSize(),
      model: null,
    })
    edRef.current = ed
    const off = onFontSize((size) => {
      ed.updateOptions({ fontSize: size })
      diffRef.current?.updateOptions({ fontSize: size })
    })
    return () => {
      off()
      ed.dispose()
      diffRef.current?.dispose()
      diffRef.current = null
      edRef.current = null
    }
  }, [])

  // Modell tauschen, Cursor/Scroll je Datei merken.
  useEffect(() => {
    const ed = edRef.current
    if (!ed || diff) return
    if (ed.getModel() === model) return
    if (currentPath.current) saveViewState(g.groupId, currentPath.current, ed.saveViewState())
    ed.setModel(model)
    currentPath.current = model ? path : null
    if (model && entry?.viewState) ed.restoreViewState(entry.viewState)
    if (model && visible) ed.focus()
  }, [model, path, diff, g.groupId, entry, visible])

  // Diff gegen HEAD.
  useEffect(() => {
    if (!diff || !model) return
    let cancelled = false
    let original: monaco.editor.ITextModel | null = null
    void window.stellwerk.gitHead(g.groupId, path).then((head) => {
      if (cancelled) return
      setHeadMissing(head === null)
      if (!diffRef.current) {
        diffRef.current = monaco.editor.createDiffEditor(diffHostRef.current!, {
          ...EDITOR_OPTIONS,
          fontSize: getFontSize(),
          renderSideBySide: true,
          useInlineViewWhenSpaceIsLimited: true,
          originalEditable: false,
          renderOverviewRuler: false,
          minimap: { enabled: false },
        })
      }
      original = monaco.editor.createModel(head ?? '', model.getLanguageId())
      diffRef.current.setModel({ original, modified: model })
      const mod = diffRef.current.getModifiedEditor()
      onEditor(mod)
      // Zur ersten Änderung springen, sobald der Diff berechnet ist.
      const sub = diffRef.current.onDidUpdateDiff(() => {
        sub.dispose()
        const first = diffRef.current?.getLineChanges()?.[0]
        if (first) mod.revealLineInCenter(first.modifiedStartLineNumber || first.originalStartLineNumber)
      })
      mod.focus()
    })
    return () => {
      cancelled = true
      diffRef.current?.setModel(null)
      original?.dispose()
    }
  }, [diff, model, path, g.groupId, onEditor])

  useEffect(() => {
    if (!diff) onEditor(edRef.current)
  }, [diff, onEditor, model])

  // Beim Einblenden neu messen und fokussieren.
  useEffect(() => {
    if (!visible) return
    const frame = requestAnimationFrame(() => {
      edRef.current?.layout()
      diffRef.current?.layout()
      if (diff) diffRef.current?.getModifiedEditor().focus()
      else edRef.current?.focus()
    })
    return () => cancelAnimationFrame(frame)
  }, [visible, diff])

  // Sprung aus der Suche – jeder Sprung nur einmal (sonst springt ein später wieder geöffnetes File zurück).
  const handledReveal = useRef(0)
  useEffect(() => {
    const r = g.reveal
    const ed = diff ? diffRef.current?.getModifiedEditor() : edRef.current
    if (!r || r.at === handledReveal.current || r.path !== path || !ed || ed.getModel() !== model || !model)
      return
    const line = Math.min(r.line, model.getLineCount())
    const text = model.getLineContent(line)
    // Der Suchtext ist evtl. gekürzt – den Treffer im echten Zeilentext suchen.
    const at = r.match ? text.toLowerCase().indexOf(r.match.toLowerCase()) : -1
    const range =
      at >= 0
        ? new monaco.Range(line, at + 1, line, at + 1 + r.match.length)
        : new monaco.Range(line, 1, line, 1)
    let deco: monaco.editor.IEditorDecorationsCollection | null = null
    // Erst nach dem Modellwechsel/Layout scrollen, sonst geht der Sprung bei frisch geladenen Dateien verloren.
    const frame = requestAnimationFrame(() => {
      handledReveal.current = r.at
      ed.setSelection(range)
      ed.revealRangeInCenter(range, monaco.editor.ScrollType.Immediate)
      deco = ed.createDecorationsCollection([
        {
          range: new monaco.Range(line, 1, line, 1),
          options: { isWholeLine: true, className: 'reveal-line' },
        },
      ])
      ed.focus()
    })
    const t = window.setTimeout(() => deco?.clear(), 1400)
    return () => {
      cancelAnimationFrame(frame)
      window.clearTimeout(t)
    }
  }, [g.reveal, path, model, diff])

  return (
    <div className="code-editor">
      <div ref={hostRef} className="monaco-host" style={{ display: diff ? 'none' : 'block' }} />
      <div ref={diffHostRef} className="monaco-host" style={{ display: diff ? 'block' : 'none' }} />
      {diff && headMissing && <div className="diff-note">{t('code.newFile')}</div>}
    </div>
  )
}
