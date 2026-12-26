// Reiter „Debug“ im unteren Panel: Steuerung (wie IntelliJ: F9 weiter, F8 drüber, F7 hinein, ⇧F8 heraus, ⌘F2 stopp),
// Aufrufstapel, Variablen, Konsole mit Auswertung.
import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { IS_MAC } from '../../format'
import {
  closeDebug,
  debugAction,
  evaluate,
  expandVariable,
  selectFrame,
  useDebug,
  type Variable,
} from './debug'

function VarRow({ groupId, v, depth }: { groupId: string; v: Variable; depth: number }): React.JSX.Element {
  return (
    <>
      <div
        className="dbg-var"
        style={{ paddingLeft: 8 + depth * 14 }}
        onClick={() => v.ref > 0 && expandVariable(groupId, v)}
        title={v.type ? `${v.type}` : undefined}
      >
        <span className="hier-twisty">{v.ref > 0 ? (v.open ? '▾' : '▸') : ''}</span>
        <span className="dbg-var-name">{v.name}</span>
        {v.value && <span className="dbg-var-value">{v.value}</span>}
      </div>
      {v.open && v.children?.map((c, i) => <VarRow key={i} groupId={groupId} v={c} depth={depth + 1} />)}
    </>
  )
}

export function DebugView({ groupId }: { groupId: string }): React.JSX.Element | null {
  const { t } = useTranslation('editor')
  const st = useDebug(groupId)
  const [expr, setExpr] = useState('')
  const consoleRef = useRef<HTMLDivElement>(null)
  const lines = st?.console.length ?? 0
  useEffect(() => {
    const el = consoleRef.current
    if (el) el.scrollTop = el.scrollHeight
  }, [lines])
  if (!st) return null
  const running = st.state === 'running' || st.state === 'starting'
  const stopped = st.state === 'stopped'
  const live = st.state !== 'ended'
  const btn = (
    a: Parameters<typeof debugAction>[1],
    label: string,
    keys: string,
    glyph: string,
    enabled: boolean,
  ): React.JSX.Element => (
    <button
      className="icon-btn dbg-btn"
      disabled={!enabled}
      title={`${label} (${keys})`}
      onClick={() => debugAction(groupId, a)}
    >
      {glyph}
    </button>
  )
  return (
    <div className="hierarchy debug-view">
      <div className="hier-head">
        <span className="hier-title">
          {st.noDebug ? '▶' : '🐞'} {st.name}
        </span>
        <span className={`dbg-state ${st.state}`}>
          {t(`debug.state.${st.state}`)}
          {stopped && st.reason ? ` · ${st.reason}` : ''}
        </span>
        {!st.noDebug && (
          <>
            {btn('continue', t('debug.continue'), 'F9', '▶', stopped)}
            {btn('pause', t('debug.pause'), '', '⏸', running && st.state !== 'starting')}
            {btn('next', t('debug.stepOver'), 'F8', '↷', stopped)}
            {btn('stepIn', t('debug.stepInto'), 'F7', '↓', stopped)}
            {btn('stepOut', t('debug.stepOut'), IS_MAC ? '⇧F8' : 'Shift+F8', '↑', stopped)}
          </>
        )}
        {btn('stop', t('debug.stop'), IS_MAC ? '⌘F2' : 'Ctrl+F2', '■', live)}
        <span className="hier-spacer" />
        {!live && (
          <button className="icon-btn" title={t('debug.close')} onClick={() => closeDebug(groupId)}>
            ×
          </button>
        )}
      </div>
      {st.error && <div className="problems-empty dbg-error">{st.error}</div>}
      <div className="dbg-body">
        {!st.noDebug && (
          <div className="dbg-col">
            <div className="dbg-title">{t('debug.frames')}</div>
            <div className="dbg-scroll">
              {st.frames.map((f) => (
                <div
                  key={f.id}
                  className={`dbg-frame ${f.id === st.frame ? 'sel' : ''} ${f.path ? '' : 'lib'}`}
                  onClick={() => selectFrame(groupId, f.id)}
                  title={f.path ?? f.source}
                >
                  <span className="dbg-frame-name">{f.name}</span>
                  <span className="hier-detail">
                    {f.source}:{f.line}
                  </span>
                </div>
              ))}
              {!stopped && <div className="problems-empty">{t('debug.notStopped')}</div>}
            </div>
          </div>
        )}
        {!st.noDebug && (
          <div className="dbg-col">
            <div className="dbg-title">{t('debug.variables')}</div>
            <div className="dbg-scroll">
              {st.scopes.map((v, i) => (
                <VarRow key={i} groupId={groupId} v={v} depth={0} />
              ))}
            </div>
          </div>
        )}
        <div className="dbg-col dbg-console-col">
          <div className="dbg-title">{t('debug.console')}</div>
          <div className="dbg-console" ref={consoleRef}>
            {st.console.map((l, i) => (
              <span key={i} className={`dbg-out ${l.cat}`}>
                {l.text}
              </span>
            ))}
          </div>
          {stopped && (
            <input
              className="dbg-eval"
              placeholder={t('debug.evaluate')}
              value={expr}
              onChange={(e) => setExpr(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && expr.trim()) {
                  evaluate(groupId, expr.trim())
                  setExpr('')
                }
              }}
            />
          )}
        </div>
      </div>
    </div>
  )
}
