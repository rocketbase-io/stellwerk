import { useEffect, useRef } from 'react'
import { useTranslation } from 'react-i18next'
import type { TabState } from '@shared/types'
import { attachOnly, fitTerm, focusTerm } from '../terminal/registry'
import { dotState, tabName } from '../format'

/** Auswahl „Probleme“ statt eines Terminals. */
export const PROBLEMS_TAB = 'problems'

interface Props {
  /** Liste der Probleme (eigener Reiter vor den Terminals). */
  problems: React.ReactNode
  problemCount: number
  tabs: TabState[]
  selected: string | null
  onSelect(id: string): void
  onClose(): void
  height: number
  onResize(h: number): void
  visible: boolean
  home: string
}

/**
 * Terminals der Gruppe unter dem Editor. Der xterm-Host wird hierher umgehängt (er kann nur an einer Stelle
 * hängen); die Terminal-Sicht holt ihn sich beim Einblenden zurück.
 */
export function BottomPanel(p: Props): React.JSX.Element {
  const { t: tr } = useTranslation('editor')
  const ref = useRef<HTMLDivElement>(null)
  const showProblems = p.selected === PROBLEMS_TAB || !p.tabs.length
  const sel = p.tabs.find((t) => t.id === p.selected) ?? p.tabs[0]
  const selId = showProblems ? null : (sel?.id ?? null)

  useEffect(() => {
    const el = ref.current
    if (!el || !selId || !p.visible) return
    attachOnly(selId, el)
    let frame = requestAnimationFrame(() => fitTerm(selId))
    const ro = new ResizeObserver(() => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => fitTerm(selId))
    })
    ro.observe(el)
    return () => {
      cancelAnimationFrame(frame)
      ro.disconnect()
    }
  }, [selId, p.visible])

  const startResize = (e: React.MouseEvent): void => {
    e.preventDefault()
    const startY = e.clientY
    const startH = p.height
    const move = (ev: MouseEvent): void =>
      p.onResize(Math.min(window.innerHeight * 0.75, Math.max(90, startH - (ev.clientY - startY))))
    const up = (): void => {
      window.removeEventListener('mousemove', move)
      window.removeEventListener('mouseup', up)
      document.body.classList.remove('resizing-row')
    }
    document.body.classList.add('resizing-row')
    window.addEventListener('mousemove', move)
    window.addEventListener('mouseup', up)
  }

  return (
    <div className="bottom-panel" style={{ height: p.height }}>
      <div className="row-resizer" onMouseDown={startResize} />
      <div className="bottom-head">
        <div className="bottom-tabs">
          <button
            className={`bottom-tab ${showProblems ? 'active' : ''}`}
            onClick={() => p.onSelect(PROBLEMS_TAB)}
            title={tr('bottom.problemsTitle')}
          >
            <span className="bottom-tab-name">{tr('bottom.problems')}</span>
            {p.problemCount > 0 && <span className="bottom-badge">{p.problemCount}</span>}
          </button>
          {p.tabs.map((t) => (
            <button
              key={t.id}
              className={`bottom-tab ${t.id === selId ? 'active' : ''}`}
              onClick={() => {
                p.onSelect(t.id)
                requestAnimationFrame(() => focusTerm(t.id))
              }}
              title={t.cwd}
            >
              <span className={`dot dot-${dotState(t)}`} />
              <span className="bottom-tab-name">{tabName(t, p.home)}</span>
            </button>
          ))}
        </div>
        <button
          className="icon-btn"
          title={tr('bottom.newTerminal')}
          onClick={async () => {
            const groupId = sel?.groupId
            if (!groupId) return
            const id = await window.stellwerk.createTab({ groupId, activate: false })
            p.onSelect(id)
          }}
        >
          +
        </button>
        <button className="icon-btn" title={tr('bottom.closePanel')} onClick={p.onClose}>
          ⌄
        </button>
      </div>
      {showProblems && <div className="bottom-problems">{p.problems}</div>}
      <div
        className="bottom-term"
        ref={ref}
        style={{ display: showProblems ? 'none' : undefined }}
        onMouseDown={() => selId && focusTerm(selId)}
      />
    </div>
  )
}
