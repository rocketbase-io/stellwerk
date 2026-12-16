// Verlauf einer Datei im unteren Panel: Git-Commits (auch über Umbenennungen) und lokale Stände (Speichern,
// Änderungen von außen). Klick vergleicht den Stand mit dem aktuellen im Editor.
import { useSyncExternalStore } from 'react'
import { useTranslation } from 'react-i18next'
import type { FileCommit, LocalVersion } from '@shared/types'
import { locale } from '@shared/i18n'
import { fileIcon } from './icons'
import { baseName, dirName } from './tree'
import { showDiffAgainst } from './state'
import { requestPane } from './toolPanes'

export const HISTORY_PANE = 'history'

interface State {
  path: string
  tab: 'git' | 'local'
  commits: FileCommit[] | null
  locals: LocalVersion[] | null
  /** Gerade verglichener Eintrag (Hervorhebung). */
  selected: string | null
}

const states = new Map<string, State>()
const listeners = new Set<() => void>()
let version = 0
const emit = (): void => {
  version++
  for (const l of listeners) l()
}

function patch(groupId: string, path: string, p: Partial<State>): void {
  const st = states.get(groupId)
  if (!st || st.path !== path) return
  states.set(groupId, { ...st, ...p })
  emit()
}

/** Verlauf der Datei zeigen (lädt Git und lokale Stände). */
export function openHistory(groupId: string, path: string, tab: State['tab'] = 'git'): void {
  states.set(groupId, { path, tab, commits: null, locals: null, selected: null })
  emit()
  requestPane(groupId, HISTORY_PANE)
  void window.stellwerk
    .gitFileLog(groupId, path)
    .catch(() => [])
    .then((commits) => patch(groupId, path, { commits }))
  void window.stellwerk
    .historyList(groupId, path)
    .catch(() => [])
    .then((locals) => patch(groupId, path, { locals }))
}

export function closeHistory(groupId: string): void {
  states.delete(groupId)
  emit()
}

export function useHistory(groupId: string): State | null {
  useSyncExternalStore(
    (cb) => {
      listeners.add(cb)
      return () => listeners.delete(cb)
    },
    () => version,
  )
  return states.get(groupId) ?? null
}

const when = (ms: number): string =>
  new Date(ms).toLocaleString(locale(), { dateStyle: 'medium', timeStyle: 'short' })

export function HistoryView({ groupId }: { groupId: string }): React.JSX.Element | null {
  const { t } = useTranslation('editor')
  const st = useHistory(groupId)
  if (!st) return null
  const icon = fileIcon(st.path)
  const list = st.tab === 'git' ? st.commits : st.locals
  return (
    <div className="hierarchy">
      <div className="hier-head">
        <span className="hier-title" title={st.path}>
          <span className="file-icon" style={{ color: icon.color }}>
            {icon.glyph}
          </span>{' '}
          {baseName(st.path)} <span className="hier-detail">{dirName(st.path)}</span>
        </span>
        {(['git', 'local'] as const).map((tab) => (
          <button
            key={tab}
            className={`hier-dir ${st.tab === tab ? 'active' : ''}`}
            onClick={() => patch(groupId, st.path, { tab })}
          >
            {t(`history.${tab}`)}
            {tab === 'local' && st.locals?.length ? ` (${st.locals.length})` : ''}
          </button>
        ))}
        <span className="hier-spacer" />
        <span className="hier-detail">{t('history.hint')}</span>
        <button className="icon-btn" title={t('history.close')} onClick={() => closeHistory(groupId)}>
          ×
        </button>
      </div>
      <div className="hier-list">
        {list === null && <div className="problems-empty">…</div>}
        {list?.length === 0 && (
          <div className="problems-empty">
            {st.tab === 'git' ? t('history.emptyGit') : t('history.emptyLocal')}
          </div>
        )}
        {st.tab === 'git' &&
          st.commits?.map((c) => (
            <div
              key={c.hash}
              className={`hier-row hist-row ${st.selected === c.hash ? 'sel' : ''}`}
              onClick={() => {
                patch(groupId, st.path, { selected: c.hash })
                showDiffAgainst(groupId, st.path, `rev:${c.hash}`, {
                  label: `${c.short} (${c.subject.slice(0, 40)})`,
                  repoPath: c.path,
                })
              }}
              title={`${c.hash}\n${c.author}\n${c.subject}`}
            >
              <span className="hist-hash">{c.short}</span>
              <span className="hier-name hist-subject">{c.subject}</span>
              <span className="hier-file">
                {c.author} · {when(c.date)}
              </span>
            </div>
          ))}
        {st.tab === 'local' &&
          st.locals?.map((v) => (
            <div
              key={v.id}
              className={`hier-row hist-row ${st.selected === v.id ? 'sel' : ''}`}
              onClick={() => {
                patch(groupId, st.path, { selected: v.id })
                showDiffAgainst(groupId, st.path, `local:${v.id}`, { label: when(v.time) })
              }}
            >
              <span className="hier-name">{when(v.time)}</span>
              <span className="hier-detail">{t(`history.${v.reason}`)}</span>
              <span className="hier-file">{Math.max(1, Math.round(v.size / 1024))} KB</span>
            </div>
          ))}
      </div>
    </div>
  )
}
