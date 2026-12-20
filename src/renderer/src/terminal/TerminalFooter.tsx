import { useTranslation } from 'react-i18next'
import type { TabGroup, TabState } from '@shared/types'
import { IS_MAC, tabName } from '../format'
import { ProjectMark } from '../project/mark'
import { micIcon } from './DictationOverlay'
import { toggleDictation, useDictation } from './dictation'

/**
 * Leiste unter dem Terminal, dort, wo man tippt: links das Projekt des Tabs in seiner Farbe (gegen Eingaben ins
 * Terminal des falschen Projekts) und das Gleis – Nummer des Tabs im Projekt in Reihenfolge der Seitenleiste, wie
 * die Fensternummern bei tmux –, rechts der Knopf fürs Diktat.
 */
export function TerminalFooter({
  group,
  tabs,
  tabId,
  home,
}: {
  group: TabGroup | null
  tabs: TabState[]
  tabId: string | null
  home: string
}): React.JSX.Element {
  const { t } = useTranslation('shell')
  const d = useDictation()
  const key = IS_MAC ? '⌘⇧D' : 'Ctrl+Shift+D'
  const tab = tabs.find((x) => x.id === tabId)
  const siblings = group ? tabs.filter((x) => x.groupId === group.id) : []
  const track = tab ? siblings.indexOf(tab) + 1 : 0
  return (
    <div className={`term-footer ${group ? 'has-project' : ''}`} data-pc={group?.color}>
      {group ? (
        <span className="term-footer-project" title={group.cwd}>
          <ProjectMark group={group} size="sm" />
          <span className="term-footer-name">{group.name}</span>
          {tab && track > 0 && (
            <span className="term-footer-track">
              <span className="term-footer-sep" aria-hidden="true">
                ›
              </span>
              {siblings.length > 1 && (
                <span className="term-footer-gleis">{t('projectBar.track', { n: track })}</span>
              )}
              <span className="term-footer-tab">{tabName(tab, home)}</span>
            </span>
          )}
        </span>
      ) : (
        <span className="term-footer-none">{t('projectBar.none')}</span>
      )}
      {/* Diktat gibt es nur auf macOS (Apples Spracherkennung, `native/speech`). */}
      {tabId && IS_MAC && (
        <button
          className={`term-footer-mic ${d.phase !== 'idle' ? 'on' : ''}`}
          title={t('dictation.start', { key })}
          aria-label={t('dictation.start', { key })}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => toggleDictation(tabId)}
        >
          {micIcon}
          <span>{t('dictation.button')}</span>
          <kbd>{key}</kbd>
        </button>
      )}
    </div>
  )
}
