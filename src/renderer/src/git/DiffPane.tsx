import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { GitDiff, GitDiffSpec } from '@shared/types'
import { EDITOR_OPTIONS, monaco } from '../editor/monaco'
import { getFontSize, onFontSize } from '../terminal/registry'
import { attachReadOnlyMenu } from '../editor/editorMenu'
import { ImageDiff } from '../editor/ImageView'
import { PdfDiff } from '../editor/PdfView'
import { errMsg } from './util'

/** Monaco-Sprache aus Dateiname/Endung. */
function languageFor(path: string): string | undefined {
  const name = path.split('/').pop()?.toLowerCase() ?? ''
  for (const l of monaco.languages.getLanguages()) {
    if (l.filenames?.some((f) => f.toLowerCase() === name)) return l.id
    if (l.extensions?.some((e) => name.endsWith(e.toLowerCase()))) return l.id
  }
  return undefined
}

interface Props {
  groupId: string
  spec: GitDiffSpec | null
  /** Ändert sich, wenn der Inhalt neu geladen werden soll (z. B. nach Stagen). */
  reloadKey: number
  visible: boolean
  /** Zeile (im neuen Stand), zu der der Diff springen soll; `n` zählt hoch, damit dieselbe Zeile erneut geht. */
  reveal?: { line: number; n: number }
}

/** Schreibgeschützter Diff (Monaco) für eine Änderung oder eine Datei eines Commits. */
export function DiffPane({ groupId, spec, reloadKey, visible, reveal }: Props): React.JSX.Element {
  const { t } = useTranslation('git')
  const hostRef = useRef<HTMLDivElement>(null)
  const edRef = useRef<monaco.editor.IStandaloneDiffEditor | null>(null)
  const [loaded, setLoaded] = useState<{ key: string; diff: GitDiff | null; error: string | null } | null>(
    null,
  )
  const [inline, setInline] = useState(() => localStorage.getItem('stellwerk.git.inline') === '1')

  useEffect(() => {
    const ed = monaco.editor.createDiffEditor(hostRef.current!, {
      ...EDITOR_OPTIONS,
      fontSize: getFontSize(),
      readOnly: true,
      originalEditable: false,
      renderSideBySide: !inline,
      useInlineViewWhenSpaceIsLimited: true,
      renderOverviewRuler: false,
      minimap: { enabled: false },
      automaticLayout: true,
    })
    edRef.current = ed
    attachReadOnlyMenu(ed.getOriginalEditor())
    attachReadOnlyMenu(ed.getModifiedEditor())
    const off = onFontSize((size) => ed.updateOptions({ fontSize: size }))
    return () => {
      off()
      const m = ed.getModel()
      ed.dispose()
      m?.original.dispose()
      m?.modified.dispose()
      edRef.current = null
    }
    // Nur einmal anlegen; die Ansicht (inline/nebeneinander) wird unten umgeschaltet.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    edRef.current?.updateOptions({ renderSideBySide: !inline })
    localStorage.setItem('stellwerk.git.inline', inline ? '1' : '0')
  }, [inline])

  const key = spec ? JSON.stringify(spec) : ''
  useEffect(() => {
    const ed = edRef.current
    if (!ed) return
    if (!spec) {
      const old = ed.getModel()
      ed.setModel(null)
      old?.original.dispose()
      old?.modified.dispose()
      return
    }
    let cancelled = false
    window.stellwerk
      .gitDiff(groupId, spec)
      .then((d) => {
        if (cancelled || !edRef.current) return
        setLoaded({ key, diff: d, error: null })
        const lang = languageFor(spec.path)
        const old = ed.getModel()
        const original = monaco.editor.createModel(d.original, lang)
        const modified = monaco.editor.createModel(d.modified, lang)
        ed.setModel({ original, modified })
        old?.original.dispose()
        old?.modified.dispose()
        const sub = ed.onDidUpdateDiff(() => {
          sub.dispose()
          const first = ed.getLineChanges()?.[0]
          if (first) ed.getModifiedEditor().revealLineInCenter(first.modifiedStartLineNumber || 1)
        })
      })
      .catch((e: unknown) => {
        if (!cancelled) setLoaded({ key, diff: null, error: errMsg(e) })
      })
    return () => {
      cancelled = true
    }
    // key fasst spec zusammen; reloadKey erzwingt Neuladen.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, reloadKey, groupId])

  const current = loaded && loaded.key === key ? loaded : null
  const info = current?.diff ?? null
  const error = current?.error ?? null

  useEffect(() => {
    if (visible) requestAnimationFrame(() => edRef.current?.layout())
  }, [visible])

  useEffect(() => {
    if (reveal) edRef.current?.getModifiedEditor().revealLineInCenter(Math.max(1, reveal.line))
  }, [reveal])

  const images = spec && !error ? (info?.images ?? null) : null
  const pdfs = spec && !error ? (info?.pdfs ?? null) : null
  const pictures = images ?? pdfs

  const note = !spec
    ? t('diff.pickFile')
    : error
      ? error
      : pictures
        ? null
        : info?.binary
          ? t('diff.binary')
          : info?.tooLarge
            ? t('diff.tooLarge')
            : null

  return (
    <div className="git-diff">
      {/* Ohne gewählte Datei keine Kopfzeile – sonst steht dort ein leerer Balken nur mit „inline“. */}
      <div className="git-diff-head" hidden={!spec}>
        {spec && info && !note ? (
          <>
            <span className="git-diff-label">{info.originalLabel}</span>
            <span className="crumb-sep">→</span>
            <span className="git-diff-label">{info.modifiedLabel}</span>
          </>
        ) : (
          <span className="git-diff-label">{spec ? spec.path : ''}</span>
        )}
        <span className="side-spacer" />
        <button
          hidden={!!pictures}
          className={`pill-btn ${inline ? 'on' : ''}`}
          onClick={() => setInline((v) => !v)}
          title={t('diff.inlineTitle')}
        >
          {t('diff.inline')}
        </button>
      </div>
      <div
        className="git-diff-host"
        ref={hostRef}
        style={{ visibility: note || pictures ? 'hidden' : 'visible' }}
      />
      {images && info && (
        <div className="git-diff-images">
          <ImageDiff {...images} labels={[info.originalLabel, info.modifiedLabel]} />
        </div>
      )}
      {pdfs && info && (
        <div className="git-diff-images">
          <PdfDiff
            key={`${key}:${reloadKey}`}
            original={pdfs.original && (() => Promise.resolve(pdfs.original))}
            modified={pdfs.modified && (() => Promise.resolve(pdfs.modified))}
            labels={[info.originalLabel, info.modifiedLabel]}
          />
        </div>
      )}
      {note && <div className={`git-diff-note ${error ? 'error' : ''}`}>{note}</div>}
    </div>
  )
}
