import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { baseName, dirName } from './tree'
import { fileIcon } from './icons'
import { moveFile, pinFile, setActive, toggleDiff, type GroupEditor } from './state'

const DRAG = 'application/x-stellwerk-file'

interface Props {
  g: GroupEditor
  onClose(path: string): void
}

export function EditorTabs({ g, onClose }: Props): React.JSX.Element {
  const { t } = useTranslation('editor')
  const [dropAt, setDropAt] = useState<number | null>(null)
  // Gleiche Dateinamen in verschiedenen Ordnern: Ordner dazuschreiben.
  const names = new Map<string, number>()
  for (const f of g.open) names.set(baseName(f.path), (names.get(baseName(f.path)) ?? 0) + 1)
  const active = g.open.find((f) => f.path === g.active)
  const canDiff = active && g.marks[active.path] && g.marks[active.path] !== 'D'

  return (
    <div className="editor-tabs-row">
      <div className="editor-tabs" onDragLeave={() => setDropAt(null)}>
        {g.open.map((f, i) => {
          const dirty = g.dirty.includes(f.path)
          const saved = g.justSaved.includes(f.path) && !dirty
          const icon = fileIcon(f.path)
          const dup = (names.get(baseName(f.path)) ?? 0) > 1
          const mark = g.marks[f.path]
          return (
            <div
              key={f.path}
              className={[
                'editor-tab',
                f.path === g.active ? 'active' : '',
                f.preview ? 'preview' : '',
                dirty ? 'dirty' : '',
                saved ? 'saved' : '',
                mark ? `mark-${mark}` : '',
                dropAt === i ? 'drop-before' : '',
              ].join(' ')}
              title={f.path}
              draggable
              onDragStart={(e) => e.dataTransfer.setData(DRAG, f.path)}
              onDragOver={(e) => {
                if (!e.dataTransfer.types.includes(DRAG)) return
                e.preventDefault()
                setDropAt(i)
              }}
              onDrop={(e) => {
                const p = e.dataTransfer.getData(DRAG)
                setDropAt(null)
                if (p) moveFile(g.groupId, p, i)
              }}
              onMouseDown={(e) => {
                if (e.button === 1) {
                  e.preventDefault()
                  onClose(f.path)
                } else if (e.button === 0) setActive(g.groupId, f.path)
              }}
              onDoubleClick={() => pinFile(g.groupId, f.path)}
            >
              <span className="file-icon" style={{ color: icon.color }}>
                {icon.glyph}
              </span>
              <span className="editor-tab-name">{baseName(f.path)}</span>
              {dup && <span className="editor-tab-dir">{dirName(f.path).split('/').pop()}</span>}
              {f.diff && <span className="editor-tab-diff">{t('tabs.diff')}</span>}
              <button
                className="editor-tab-close"
                title={dirty ? t('tabs.closeUnsaved') : t('tabs.close')}
                onMouseDown={(e) => e.stopPropagation()}
                onClick={() => onClose(f.path)}
              >
                <span className="x">×</span>
                <span className="d" />
              </button>
              {saved && <span className="editor-tab-saved">{t('tabs.saved')}</span>}
            </div>
          )
        })}
      </div>
      {active && (
        <div className="editor-tabs-actions">
          {canDiff && (
            <button
              className={`pill-btn ${active.diff ? 'on' : ''}`}
              title={t('tabs.diffTitle')}
              onClick={() => toggleDiff(g.groupId, active.path)}
            >
              {t('tabs.diffButton')}
            </button>
          )}
          <button
            className="icon-btn"
            title={t('tabs.revealInFinder')}
            onClick={() => window.stellwerk.revealFile(g.groupId, active.path)}
          >
            ⌕
          </button>
        </div>
      )}
    </div>
  )
}
