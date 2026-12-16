import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { ProjectScripts, TabState } from '@shared/types'
import { shQuote } from '@shared/shell'
import { isShell } from '../format'
import type { GroupEditor } from './state'

interface Props {
  g: GroupEditor
  tabs: TabState[]
  /** Terminal eines Scripts im unteren Panel zeigen. */
  onShow(tabId: string): void
}

/** package.json-Scripts per Klick starten – laufen als Terminal-Tab der Gruppe. */
export function ScriptsPanel({ g, tabs, onShow }: Props): React.JSX.Element {
  const { t } = useTranslation('editor')
  const [scripts, setScripts] = useState<ProjectScripts | null | undefined>(undefined)
  const [filter, setFilter] = useState('')
  const pkgChanged = g.flash['package.json'] ?? 0

  useEffect(() => {
    let cancelled = false
    void window.stellwerk.projectScripts(g.groupId).then((s) => {
      if (!cancelled) setScripts(s)
    })
    return () => {
      cancelled = true
    }
  }, [g.groupId, pkgChanged])

  const tabFor = (name: string): TabState | undefined =>
    scripts ? tabs.find((t) => t.customName === `${scripts.manager} ${name}`) : undefined

  const run = async (name: string): Promise<void> => {
    if (!scripts) return
    const existing = tabFor(name)
    // Ruhiges Terminal desselben Scripts wiederverwenden statt immer neue Tabs anzulegen.
    if (existing && isShell(existing.process)) {
      window.stellwerk.ptyWrite(existing.id, `${scripts.manager} run ${shQuote(name)}\r`)
      onShow(existing.id)
      return
    }
    if (existing) {
      onShow(existing.id)
      return
    }
    const id = await window.stellwerk.runScript(g.groupId, name)
    if (id) onShow(id)
  }

  const list = (scripts?.scripts ?? []).filter(
    (s) => !filter || s.name.toLowerCase().includes(filter.toLowerCase()),
  )

  return (
    <div className="side-panel">
      <div className="side-head">
        <span className="side-title">{t('scripts.title')}</span>
        {scripts && <span className="pm-label">{scripts.manager}</span>}
      </div>
      {scripts === undefined && <div className="side-empty">{t('scripts.loading')}</div>}
      {scripts === null && <div className="side-empty">{t('scripts.noPackageJson')}</div>}
      {scripts && scripts.scripts.length > 6 && (
        <div className="search-box">
          <input
            className="search-input"
            placeholder={t('scripts.filter')}
            value={filter}
            spellCheck={false}
            onChange={(e) => setFilter(e.target.value)}
          />
        </div>
      )}
      {scripts && scripts.scripts.length === 0 && <div className="side-empty">{t('scripts.noScripts')}</div>}
      <div className="scripts-list">
        {list.map((s) => {
          const tab = tabFor(s.name)
          const running = !!tab && !isShell(tab.process)
          return (
            <div key={s.name} className={`script-row ${running ? 'running' : ''}`} title={s.command}>
              <button
                className="script-run"
                title={
                  running
                    ? t('scripts.running')
                    : t('scripts.start', { command: `${scripts!.manager} run ${s.name}` })
                }
                onClick={() => void run(s.name)}
              >
                {running ? <span className="spinner" /> : '▶'}
              </button>
              <div className="script-text" onClick={() => void run(s.name)}>
                <span className="script-name">{s.name}</span>
                <span className="script-cmd">{s.command}</span>
              </div>
              {running && (
                <button
                  className="script-stop"
                  title={t('scripts.stop')}
                  onClick={() => window.stellwerk.ptyWrite(tab!.id, '\x03')}
                >
                  ■
                </button>
              )}
              {tab && !running && (
                <button
                  className="script-show"
                  title={t('scripts.showOutput')}
                  onClick={() => onShow(tab.id)}
                >
                  ❯_
                </button>
              )}
            </div>
          )
        })}
      </div>
    </div>
  )
}
