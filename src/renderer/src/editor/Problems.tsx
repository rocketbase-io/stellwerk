import { useEffect, useState } from 'react'
import { monaco } from './monaco'
import { fileIcon } from './icons'
import { baseName, dirName } from './tree'
import { revealLine, type GroupEditor } from './state'

export interface Problem {
  path: string
  line: number
  col: number
  message: string
  severity: 'error' | 'warning' | 'info'
  source: string
}

/** Probleme (Monaco-Marker) der offenen Dateien einer Gruppe; aktualisiert sich selbst. */
export function useProblems(root: string, modelsVersion: number): Problem[] {
  const [list, setList] = useState<Problem[]>([])
  const pre = monaco.Uri.file(root).path + '/'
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
      out.sort((a, b) => a.path.localeCompare(b.path) || a.line - b.line)
      setList(out)
    }
    read()
    const sub = monaco.editor.onDidChangeMarkers(read)
    return () => sub.dispose()
  }, [pre, modelsVersion])
  return list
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

export function ProblemsList({ g, problems }: { g: GroupEditor; problems: Problem[] }): React.JSX.Element {
  if (!problems.length)
    return (
      <div className="problems-empty">
        Keine Probleme in den offenen Dateien. (Geprüft werden Syntax von TS/JS, JSON, CSS und HTML.)
      </div>
    )
  const byFile = new Map<string, Problem[]>()
  for (const p of problems) byFile.set(p.path, [...(byFile.get(p.path) ?? []), p])
  return (
    <div className="problems">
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
    </div>
  )
}
