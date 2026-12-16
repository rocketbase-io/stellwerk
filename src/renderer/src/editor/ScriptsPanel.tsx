import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { BuildTool, TabState } from '@shared/types'
import { isShell } from '../format'
import type { GroupEditor } from './state'

interface Props {
  g: GroupEditor
  tabs: TabState[]
  /** Terminal einer Aufgabe im unteren Panel zeigen. */
  onShow(tabId: string): void
}

const COLLAPSED_KEY = 'stellwerk.editor.buildersOpen'

/** Name des Terminals einer Aufgabe (so benennt Main es beim Start). */
const tabName = (tool: BuildTool, task: string): string =>
  `${tool.label} ${task}${tool.dir ? ` (${tool.dir})` : ''}`

/**
 * Aufgaben aller Builder im Projekt per Klick starten: package.json-Scripts, Maven, Gradle, Make, just, Cargo, Go,
 * Composer – auch in Unterordnern (Monorepo). Laufen als Terminal-Tab der Gruppe.
 */
export function ScriptsPanel({ g, tabs, onShow }: Props): React.JSX.Element {
  const { t } = useTranslation('editor')
  const [tools, setTools] = useState<BuildTool[] | undefined>(undefined)
  const [filter, setFilter] = useState('')
  // Auf-/Zugeklappt je Builder; ohne Eintrag: Projektordner offen, Unterordner (Monorepo-Pakete) zu.
  const [openState, setOpenState] = useState<Record<string, boolean>>(() => {
    try {
      const v = JSON.parse(localStorage.getItem(COLLAPSED_KEY) ?? '{}') as unknown
      return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, boolean>) : {}
    } catch {
      return {}
    }
  })
  const isOpen = (tool: BuildTool): boolean => openState[tool.id] ?? !tool.dir
  // Neu einlesen, wenn sich eine Build-Datei ändert (oder Dateien dazukommen).
  const buildFiles = g.files.filter((f) =>
    /(^|\/)(package\.json|pom\.xml|build\.gradle(\.kts)?|[Mm]akefile|[Jj]ustfile|Cargo\.toml|go\.mod|composer\.json)$/.test(
      f,
    ),
  )
  const stamp = buildFiles.map((f) => `${f}:${g.flash[f] ?? 0}`).join('|')

  useEffect(() => {
    let cancelled = false
    void window.stellwerk.projectBuilders(g.groupId).then((s) => {
      if (!cancelled) setTools(s)
    })
    return () => {
      cancelled = true
    }
  }, [g.groupId, stamp])

  const toggle = (tool: BuildTool): void => {
    const next = { ...openState, [tool.id]: !isOpen(tool) }
    setOpenState(next)
    localStorage.setItem(COLLAPSED_KEY, JSON.stringify(next))
  }

  const tabFor = (tool: BuildTool, task: string): TabState | undefined =>
    tabs.find((x) => x.customName === tabName(tool, task))

  const run = async (tool: BuildTool, task: string, command: string): Promise<void> => {
    const existing = tabFor(tool, task)
    // Ruhiges Terminal derselben Aufgabe wiederverwenden statt immer neue Tabs anzulegen.
    if (existing && isShell(existing.process)) {
      window.stellwerk.ptyWrite(existing.id, `${command}\r`)
      onShow(existing.id)
      return
    }
    if (existing) {
      onShow(existing.id)
      return
    }
    const id = await window.stellwerk.runTask(g.groupId, tool.id, task)
    if (id) onShow(id)
  }

  const q = filter.toLowerCase()
  const total = tools?.reduce((n, x) => n + x.tasks.length, 0) ?? 0

  return (
    <div className="side-panel">
      <div className="side-head">
        <span className="side-title">{t('scripts.title')}</span>
      </div>
      {tools === undefined && <div className="side-empty">{t('scripts.loading')}</div>}
      {tools?.length === 0 && <div className="side-empty">{t('scripts.noBuilders')}</div>}
      {total > 8 && (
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
      <div className="scripts-list">
        {tools?.map((tool) => {
          const tasks = tool.tasks.filter((x) => !q || x.name.toLowerCase().includes(q))
          if (q && !tasks.length) return null
          const closed = !q && !isOpen(tool)
          return (
            <div key={tool.id}>
              <div className="builder-head" onClick={() => toggle(tool)} title={tool.dir || '.'}>
                <span className="hier-twisty">{closed ? '▸' : '▾'}</span>
                <span className="pm-label">{tool.label}</span>
                <span className="builder-dir">{tool.dir || t('scripts.root')}</span>
                {closed && <span className="search-count">{tool.tasks.length}</span>}
              </div>
              {!closed &&
                tasks.map((s) => {
                  const tab = tabFor(tool, s.name)
                  const running = !!tab && !isShell(tab.process)
                  return (
                    <div key={s.name} className={`script-row ${running ? 'running' : ''}`} title={s.command}>
                      <button
                        className="script-run"
                        title={running ? t('scripts.running') : t('scripts.start', { command: s.command })}
                        onClick={() => void run(tool, s.name, s.command)}
                      >
                        {running ? <span className="spinner" /> : '▶'}
                      </button>
                      <div className="script-text" onClick={() => void run(tool, s.name, s.command)}>
                        <span className="script-name">{s.name}</span>
                        <span className="script-cmd">{s.detail ?? s.command}</span>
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
          )
        })}
      </div>
    </div>
  )
}
