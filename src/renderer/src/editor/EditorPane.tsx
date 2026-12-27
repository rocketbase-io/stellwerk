import { useTranslation } from 'react-i18next'
import { isImagePath, isPdfPath } from '@shared/images'
import { IS_MAC } from '../format'
import { CodeEditor } from './CodeEditor'
import { CsvView } from './CsvView'
import { EditorPath } from './EditorPath'
import { HtmlView } from './HtmlView'
import { ImageView, SvgPreview } from './ImageView'
import { MarkdownView } from './MarkdownView'
import { PdfView } from './PdfView'
import type { monaco } from './monaco'
import type { SessionEdit } from './sessions'
import {
  closeRight,
  dismissSaveError,
  focusPane,
  getModel,
  keepMine,
  save,
  setFileView,
  takeDiskVersion,
  toggleDiff,
  type FileView,
  type GroupEditor,
  type OpenFile,
  type Pane,
} from './state'
import { baseName } from './tree'

const KINDS: [RegExp, 'markdown' | 'svg' | 'table' | 'html'][] = [
  [/\.(md|markdown|mdx)$/i, 'markdown'],
  [/\.svg$/i, 'svg'],
  [/\.(csv|tsv)$/i, 'table'],
  [/\.x?html?$/i, 'html'],
]
const previewKind = (path: string): 'markdown' | 'svg' | 'table' | 'html' | null =>
  KINDS.find(([re]) => re.test(path))?.[1] ?? null

interface Props {
  g: GroupEditor
  name: string
  file: OpenFile
  pane: Pane
  visible: boolean
  conflicts: Map<string, string[]>
  sessions: Map<string, SessionEdit>
  onEditor(ed: monaco.editor.ICodeEditor | null): void
  onSendToClaude(): void
}

/** Eine Hälfte der Editor-Sicht: Pfadzeile, Hinweise und die Datei (Text, Vorschau oder Bild). */
export function EditorPane({
  g,
  name,
  file,
  pane,
  visible,
  conflicts,
  sessions,
  onEditor,
  onSendToClaude,
}: Props): React.JSX.Element {
  const { t } = useTranslation('editor')
  const { path } = file
  const focused = g.focus === pane
  const unreadable = g.unreadable[path]
  const diskChanged = g.diskChanged.includes(path)
  const deleted = g.deleted.includes(path)
  const readOnly = g.readOnly.includes(path)
  const saveError = g.saveError[path]
  const peers = conflicts.get(path)
  const session = sessions.get(path)
  const model = getModel(g.groupId, path)?.model
  const kind = unreadable ? null : previewKind(path)
  // Ein Vergleich zeigt immer den Text.
  const view = kind && model && !file.diff ? file.view : undefined

  const note = (
    <div className="editor-empty">
      <div className="empty-title">{baseName(path)}</div>
      <div className="empty-sub">{unreadable === 'binary' ? t('view.binary') : t('view.tooLarge')}</div>
      <button className="pill-btn" onClick={() => window.stellwerk.revealFile(g.groupId, path)}>
        {IS_MAC ? t('view.revealInFinder') : t('view.revealInFolder')}
      </button>
    </div>
  )
  const views: { id: FileView | undefined; label: string }[] = [
    { id: undefined, label: t('view.asCode') },
    { id: 'split', label: t('view.asSplit') },
    { id: 'preview', label: t('view.asPreview') },
  ]

  return (
    <section
      className={`editor-pane ${g.right && focused ? 'focused' : ''}`}
      onFocusCapture={() => focusPane(g.groupId, pane)}
      onMouseDownCapture={() => focusPane(g.groupId, pane)}
    >
      <div className="editor-pane-head">
        <EditorPath groupId={g.groupId} name={name} path={path} />
        {kind && !file.diff && (
          <div className="pane-views" role="radiogroup" aria-label={t('view.asPreview')}>
            {views.map((v) => (
              <button
                key={v.label}
                role="radio"
                aria-checked={file.view === v.id}
                className={file.view === v.id ? 'on' : ''}
                onClick={() => setFileView(g.groupId, path, v.id)}
              >
                {v.label}
              </button>
            ))}
          </div>
        )}
        {pane === 'right' && (
          <button className="icon-btn" title={t('view.closeSplit')} onClick={() => closeRight(g.groupId)}>
            ×
          </button>
        )}
      </div>
      {(diskChanged || deleted) && (
        <div className="editor-banner warn">
          <span className="banner-icon">↻</span>
          {deleted ? (
            <span className="banner-text">{t('view.deletedOnDiskSave')}</span>
          ) : (
            <span className="banner-text">
              {session?.recent ? t('view.changedByClaude', { name: session.name }) : t('view.changedOnDisk')}
            </span>
          )}
          <span className="side-spacer" />
          {!deleted && (
            <button
              className={`pill-btn ${file.diff === 'disk' ? 'on' : ''}`}
              onClick={() => toggleDiff(g.groupId, path, 'disk')}
            >
              {t('view.compare')}
            </button>
          )}
          {!deleted && (
            <button className="pill-btn" onClick={() => takeDiskVersion(g.groupId, path)}>
              {t('view.takeDisk')}
            </button>
          )}
          <button className="pill-btn primary" onClick={() => keepMine(g.groupId, path)}>
            {t('view.keepMine')}
          </button>
        </div>
      )}
      {saveError && (
        <div className="editor-banner error">
          <span className="banner-icon">!</span>
          <span className="banner-text">{t('view.saveFailed', { error: saveError })}</span>
          <span className="side-spacer" />
          <button className="pill-btn" onClick={() => void save(g.groupId, path)}>
            {t('view.retry')}
          </button>
          <button className="pill-btn" onClick={() => dismissSaveError(g.groupId, path)}>
            {t('view.dismiss')}
          </button>
        </div>
      )}
      {readOnly && (
        <div className="editor-banner">
          <span className="banner-icon">ⓘ</span>
          <span className="banner-text">{t('view.latin1Banner')}</span>
        </div>
      )}
      {peers && !diskChanged && (
        <div className="editor-banner warn">
          <span className="banner-icon">⚠</span>
          <span className="banner-text">
            {t('view.peers', { names: peers.map((p) => t('view.quoted', { name: p })).join(', ') })}
          </span>
          <span className="side-spacer" />
          {g.marks[path] && (
            <button
              className={`pill-btn ${file.diff === 'head' ? 'on' : ''}`}
              onClick={() => toggleDiff(g.groupId, path, 'head')}
            >
              {t('view.viewChanges')}
            </button>
          )}
        </div>
      )}
      <div className="editor-body">
        {!unreadable && (
          <div className={`pane-code ${view === 'preview' ? 'hidden' : ''}`}>
            <CodeEditor
              g={g}
              path={path}
              diff={file.diff}
              diffSource={file.diffSource}
              visible={visible}
              focused={focused}
              readOnly={readOnly}
              onEditor={onEditor}
              onSendToClaude={onSendToClaude}
            />
          </div>
        )}
        {view && model && (
          <div className="pane-preview">
            {kind === 'markdown' ? (
              <MarkdownView key={model.id} groupId={g.groupId} path={path} model={model} />
            ) : kind === 'table' ? (
              <CsvView key={model.id} model={model} path={path} />
            ) : kind === 'html' ? (
              <HtmlView key={path} groupId={g.groupId} path={path} />
            ) : (
              <SvgPreview key={model.id} model={model} path={path} />
            )}
          </div>
        )}
        {unreadable &&
          (isImagePath(path) ? (
            <ImageView
              key={path}
              groupId={g.groupId}
              path={path}
              diff={file.diff === 'head'}
              fallback={note}
            />
          ) : isPdfPath(path) ? (
            <PdfView key={path} groupId={g.groupId} path={path} diff={file.diff === 'head'} fallback={note} />
          ) : (
            note
          ))}
      </div>
    </section>
  )
}
