import { useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { locale } from '@shared/i18n'
import { monaco } from './monaco'
import { fileIcon } from './icons'
import { baseName, dirName } from './tree'
import { diagnosticsUnder, onDiagnostics } from './lsp/session'
import { runCheck, useCheck } from './projectCheck'
import { revealLine, type GroupEditor } from './state'

export interface Problem {
  path: string
  line: number
  col: number
  message: string
  severity: 'error' | 'warning' | 'info'
  source: string
}

/**
 * Probleme einer Gruppe: offene Dateien aus den Monaco-Markern (Fehler, Warnungen, Hinweise), geschlossene nur mit
 * Fehlern – von Servern, die das ganze Projekt melden, und aus der Projektprüfung. Aktualisiert sich selbst.
 */
export function useProblems(groupId: string, root: string, g: GroupEditor | undefined): Problem[] {
  const [open, setOpen] = useState<Problem[]>([])
  const [closed, setClosed] = useState<Problem[]>([])
  const check = useCheck(groupId)
  const pre = monaco.Uri.file(root).path + '/'
  const modelsVersion = g?.modelsVersion ?? 0
  useEffect(() => {
    const read = (): void => {
      const out: Problem[] = []
      for (const m of monaco.editor.getModelMarkers({})) {
        if (!m.resource.path.startsWith(pre)) continue
        if (m.severity < monaco.MarkerSeverity.Info) continue
        out.push({
          path: m.resource.path.slice(pre.length),
          line: m.startLineNumber,
          col: m.startColumn,
          message: m.message,
          severity:
            m.severity === monaco.MarkerSeverity.Error
              ? 'error'
              : m.severity === monaco.MarkerSeverity.Warning
                ? 'warning'
                : 'info',
          source: m.source ?? m.owner,
        })
      }
      setOpen(out)
    }
    read()
    const sub = monaco.editor.onDidChangeMarkers(read)
    return () => sub.dispose()
  }, [pre, modelsVersion])
  useEffect(() => {
    let timer = 0
    const read = (): void =>
      setClosed(
        diagnosticsUnder(pre.slice(0, -1)).flatMap(({ path, source, list }) =>
          list
            .filter((d) => (d.severity ?? 1) === 1)
            .map((d) => ({
              path,
              line: d.range.start.line + 1,
              col: d.range.start.character + 1,
              message: d.message,
              severity: 'error' as const,
              source: d.source ?? source,
            })),
        ),
      )
    read()
    // Beim Einlesen eines Projekts kommen Tausende Meldungen kurz hintereinander.
    const off = onDiagnostics(() => {
      window.clearTimeout(timer)
      timer = window.setTimeout(read, 300)
    })
    return () => {
      window.clearTimeout(timer)
      off()
    }
  }, [pre])
  const files = g?.files
  const tabs = g?.open
  return useMemo(() => {
    const loaded = new Set(tabs?.map((f) => f.path))
    const exists = new Set(files)
    const rest = [...closed, ...check.problems.filter((p) => p.severity === 'error')].filter(
      (p) => !loaded.has(p.path) && exists.has(p.path),
    )
    const all = new Map<string, Problem>()
    for (const p of [...open, ...rest]) all.set(`${p.path}:${p.line}:${p.col}:${p.source}:${p.message}`, p)
    return [...all.values()].sort((a, b) => a.path.localeCompare(b.path) || a.line - b.line)
  }, [open, closed, check.problems, files, tabs])
}

export function countProblems(list: Problem[]): { errors: number; warnings: number } {
  let errors = 0
  let warnings = 0
  for (const p of list) {
    if (p.severity === 'error') errors++
    else if (p.severity === 'warning') warnings++
  }
  return { errors, warnings }
}

const ICON = { error: '⊘', warning: '△', info: 'ⓘ' }

/** So viele Zeilen zeigt die Liste höchstens (ein kaputtes Projekt hat leicht Tausende). */
const MAX_SHOWN = 500

export function ProblemsList({ g, problems }: { g: GroupEditor; problems: Problem[] }): React.JSX.Element {
  const { t } = useTranslation('editor')
  const check = useCheck(g.groupId)
  const ts = g.files.some((f) => /(^|\/)tsconfig\.json$/.test(f))
  const byFile = new Map<string, Problem[]>()
  for (const p of problems.slice(0, MAX_SHOWN)) byFile.set(p.path, [...(byFile.get(p.path) ?? []), p])
  const time = check.at
    ? new Date(check.at).toLocaleTimeString(locale(), { hour: '2-digit', minute: '2-digit' })
    : null
  return (
    <div className="problems">
      {ts && (
        <div className="problems-bar">
          {check.running ? (
            <>
              <span className="spinner" /> {t('problems.checking')}
            </>
          ) : (
            <>
              <span className={check.state === 'failed' ? 'err' : ''}>
                {!time ? t('problems.notChecked') : t(`problems.check.${check.state}`, { time })}
              </span>
              <button className="pill-btn" onClick={() => void runCheck(g.groupId)}>
                {t('problems.run')}
              </button>
            </>
          )}
        </div>
      )}
      {!problems.length && !check.running && <div className="problems-empty">{t('problems.empty')}</div>}
      {[...byFile].map(([path, list]) => {
        const icon = fileIcon(path)
        return (
          <div key={path}>
            <div className="problems-file" title={path}>
              <span className="file-icon" style={{ color: icon.color }}>
                {icon.glyph}
              </span>
              <span className="tree-name">{baseName(path)}</span>
              <span className="search-dir">{dirName(path)}</span>
              <span className="search-count">{list.length}</span>
            </div>
            {list.map((p, i) => (
              <div
                key={i}
                className={`problem ${p.severity}`}
                onClick={() => revealLine(g.groupId, p.path, p.line, '', p.col)}
              >
                <span className="problem-icon">{ICON[p.severity]}</span>
                <span className="problem-msg">{p.message}</span>
                <span className="problem-pos">
                  {p.source && `${p.source} · `}
                  {p.line}:{p.col}
                </span>
              </div>
            ))}
          </div>
        )
      })}
      {problems.length > MAX_SHOWN && (
        <div className="problems-empty">{t('problems.more', { count: problems.length - MAX_SHOWN })}</div>
      )}
    </div>
  )
}
