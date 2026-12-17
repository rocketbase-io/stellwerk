import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import { runId, type RunProfile } from '@shared/run'
import type { TabGroup, TabState } from '@shared/types'
import { useHeaderSlot } from '../ContentHeader'
import { watchNativeSlot } from '../plugins/nativeSlot'
import { attachOnly, fitTerm, pasteText, shellEscape } from '../terminal/registry'
import { RunIcon } from './RunRows'
import { isActive, pickClaude, usePreview, useRun } from './state'
import './run.css'
import { showMenu } from '../menu/store'

const TOOLS_KEY = 'stellwerk.run.tools'
const TOOLS_AT_KEY = 'stellwerk.run.toolsAt'
const OUTPUT_KEY = 'stellwerk.run.output'
const OUTPUT_H_KEY = 'stellwerk.run.outputHeight'
const WIDTH_KEY = 'stellwerk.run.width'
/** Breiten der Vorschau; 0 = ganze Fläche. */
const WIDTHS = [0, 1280, 768, 390]

const pageKey = (groupId: string, profileId: string): string => `stellwerk.run.page.${groupId}.${profileId}`
/** Lauf und Adresse, für die die Vorschau eines Profils zuletzt geladen hat. */
const loaded = new Map<string, string>()

const rectOf = (el: HTMLElement | null): { x: number; y: number; width: number; height: number } | null => {
  if (!el) return null
  const r = el.getBoundingClientRect()
  return { x: r.x, y: r.y, width: r.width, height: r.height }
}

/** Trennlinie ziehen; `body.resizing…` blendet die Seiten aus, sonst verschluckten sie die Mausbewegung. */
function drag(cls: 'resizing' | 'resizing-row', move: (e: MouseEvent) => void, done: () => void): void {
  const up = (): void => {
    window.removeEventListener('mousemove', move)
    window.removeEventListener('mouseup', up)
    document.body.classList.remove(cls)
    done()
  }
  document.body.classList.add(cls)
  window.addEventListener('mousemove', move)
  window.addEventListener('mouseup', up)
}

/**
 * Laufendes Projekt: Vorschau der Oberfläche mit DevTools, darunter die Ausgabe. Die Seiten selbst zeigt Main
 * (`main/run/Previews.ts`), hier stehen nur die Flächen dafür.
 */
export function RunView({
  group,
  profile,
  tabs,
  onProfile,
  onSettings,
  onSent,
}: {
  group: TabGroup
  profile: RunProfile
  /** Tabs der Gruppe (für „An Claude senden“). */
  tabs: TabState[]
  onProfile(id: string): void
  onSettings(): void
  /** Etwas wurde in diese Session eingefügt. */
  onSent(tabId: string): void
}): React.JSX.Element {
  const { t } = useTranslation('shell')
  const run = useRun(group.id, profile.id)
  const preview = usePreview(group.id, profile.id)
  const slot = useHeaderSlot()
  const active = isActive(run)
  const [page, setPage] = useState(() => localStorage.getItem(pageKey(group.id, profile.id)))
  const pages = run?.pages ?? []
  // Gewählte Seite vor der erkannten; sie gilt auch nach dem nächsten Start, sobald sie wieder da ist.
  const url = active ? profile.url || (page && pages.includes(page) ? page : run?.url) || null : null
  const startedAt = run?.startedAt ?? null
  const [tools, setTools] = useState(() => localStorage.getItem(TOOLS_KEY) === '1')
  const [toolsAt, setToolsAt] = useState(() => Number(localStorage.getItem(TOOLS_AT_KEY)) || 0.55)
  const [output, setOutput] = useState(() => localStorage.getItem(OUTPUT_KEY) !== '0')
  const [outputH, setOutputH] = useState(() => Number(localStorage.getItem(OUTPUT_H_KEY)) || 200)
  const [width, setWidth] = useState(() => Number(localStorage.getItem(WIDTH_KEY)) || 0)
  const [notice, setNotice] = useState<string | null>(null)
  const stageRef = useRef<HTMLDivElement>(null)
  const pageRef = useRef<HTMLDivElement>(null)
  const toolsRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!url) return
    const stop = watchNativeSlot([stageRef.current, pageRef.current, toolsRef.current], (covered) =>
      window.stellwerk.previewShow(
        group.id,
        profile.id,
        url,
        covered ? null : rectOf(pageRef.current),
        covered ? null : rectOf(toolsRef.current),
      ),
    )
    return () => {
      stop()
      window.stellwerk.previewShow(group.id, profile.id, url, null, null)
    }
    // Breite, DevTools und Ausgabe verschieben die Flächen, ohne sie immer in der Größe zu ändern.
  }, [group.id, profile.id, url, tools, width, output, outputH, toolsAt])

  // Andere Seite gewählt oder neu gestartet: die schon offene Vorschau neu laden.
  useEffect(() => {
    if (!url) return
    const id = runId(group.id, profile.id)
    const now = `${startedAt}|${url}`
    const before = loaded.get(id)
    loaded.set(id, now)
    if (before && before !== now) window.stellwerk.previewNavigate(group.id, profile.id, url)
  }, [group.id, profile.id, url, startedAt])

  useEffect(() => {
    if (!notice) return
    const timer = window.setTimeout(() => setNotice(null), 4000)
    return () => window.clearTimeout(timer)
  }, [notice])

  const go = (what: string): void => window.stellwerk.previewNavigate(group.id, profile.id, what)
  const act = (a: 'start' | 'stop' | 'restart'): void => window.stellwerk.runAction(group.id, profile.id, a)
  const problems = url ? (preview?.problems ?? 0) : 0

  const toggleTools = (): void => {
    if (tools) window.stellwerk.previewCloseTools(group.id, profile.id)
    localStorage.setItem(TOOLS_KEY, tools ? '0' : '1')
    setTools(!tools)
  }
  const toggleOutput = (): void => {
    localStorage.setItem(OUTPUT_KEY, output ? '0' : '1')
    setOutput(!output)
  }

  const send = async (): Promise<void> => {
    const what = await showMenu([
      {
        id: 'problems',
        label: t('run.send.problems', { n: problems }),
        icon: 'warning',
        enabled: problems > 0,
      },
      { id: 'screenshot', label: t('run.send.screenshot'), icon: 'image', enabled: !!url },
      { id: 'both', label: t('run.send.both'), enabled: !!url && problems > 0 },
      { separator: true },
      { id: 'output', label: t('run.send.output'), icon: 'terminal', enabled: !!run },
    ])
    if (!what) return
    if (!tabs.some((x) => x.claude)) return setNotice(t('run.send.noSession'))
    const tab = await pickClaude(tabs, t('run.send.busy'))
    if (!tab) return
    // Erst das Bild: Claude hängt einen einzeln eingefügten Pfad als Bild an.
    if (what === 'screenshot' || what === 'both') {
      const path = await window.stellwerk.previewScreenshot(group.id, profile.id).catch(() => null)
      if (path) pasteText(tab.id, `${shellEscape(path)} `)
      else if (what === 'screenshot') return setNotice(t('run.send.noScreenshot'))
    }
    if (what !== 'screenshot') {
      const report = await window.stellwerk.runReport(group.id, profile.id, {
        problems: what !== 'output',
        output: what === 'output',
      })
      pasteText(tab.id, `${report}\n`)
    }
    onSent(tab.id)
  }

  return (
    <div className="run-view">
      {slot &&
        group.runs.length > 1 &&
        createPortal(
          <nav className="sub-tabs">
            {group.runs.map((r) => (
              <button key={r.id} className={r.id === profile.id ? 'on' : ''} onClick={() => onProfile(r.id)}>
                {r.name}
              </button>
            ))}
          </nav>,
          slot,
        )}
      <div className="run-bar">
        {active ? (
          <button
            className="pill-btn run-main"
            disabled={run?.status === 'stopping'}
            onClick={() => act('stop')}
          >
            <RunIcon name="stop" /> {t('run.stop')}
          </button>
        ) : (
          <button className="pill-btn primary run-main" onClick={() => act('start')}>
            <RunIcon name="start" /> {t('run.start')}
          </button>
        )}
        <button
          className="icon-btn"
          title={t('run.restart')}
          disabled={!active}
          onClick={() => act('restart')}
        >
          <RunIcon name="restart" />
        </button>
        <span className="run-sep" />
        <button
          className="icon-btn"
          title={t('run.back')}
          disabled={!url || !preview?.canGoBack}
          onClick={() => go('back')}
        >
          ‹
        </button>
        <button
          className="icon-btn"
          title={t('run.forward')}
          disabled={!url || !preview?.canGoForward}
          onClick={() => go('forward')}
        >
          ›
        </button>
        <button className="icon-btn" title={t('run.reload')} disabled={!url} onClick={() => go('reload')}>
          {preview?.loading && url ? <span className="spinner" /> : '↻'}
        </button>
        <Address
          key={`${profile.id}|${url ? (preview?.url ?? url) : ''}`}
          url={url ? preview?.url || url : ''}
          disabled={!url}
          label={t('run.address')}
          onGo={go}
        />
        {url && !profile.url && pages.length > 1 && (
          <select
            className="run-width"
            value={url}
            title={t('run.pages')}
            aria-label={t('run.pages')}
            onChange={(e) => {
              localStorage.setItem(pageKey(group.id, profile.id), e.target.value)
              setPage(e.target.value)
            }}
          >
            {!pages.includes(url) && <option value={url}>{new URL(url).host}</option>}
            {pages.map((p) => (
              <option key={p} value={p}>
                {new URL(p).host}
              </option>
            ))}
          </select>
        )}
        <select
          className="run-width"
          value={width}
          title={t('run.width')}
          aria-label={t('run.width')}
          onChange={(e) => {
            localStorage.setItem(WIDTH_KEY, e.target.value)
            setWidth(Number(e.target.value))
          }}
        >
          {WIDTHS.map((w) => (
            <option key={w} value={w}>
              {w ? `${w} px` : t('run.fullWidth')}
            </option>
          ))}
        </select>
        <button className={`pill-btn ${tools ? 'on' : ''}`} disabled={!url} onClick={toggleTools}>
          DevTools
        </button>
        <button className={`pill-btn ${output ? 'on' : ''}`} onClick={toggleOutput}>
          {t('run.output')}
        </button>
        <button className="pill-btn" title={t('run.send.title')} onClick={() => void send()}>
          {t('run.send.button')}
          {problems > 0 && <span className="run-problems">{problems}</span>}
        </button>
        <button className="icon-btn" title={t('run.external')} disabled={!url} onClick={() => go('external')}>
          ↗
        </button>
      </div>
      {notice && <div className="run-notice">{notice}</div>}
      <div className="run-stage" ref={stageRef}>
        {url ? (
          <>
            <div className="run-page" style={tools ? { flex: `0 0 ${toolsAt * 100}%` } : undefined}>
              <div ref={pageRef} className="run-slot" style={width ? { maxWidth: width } : undefined}>
                {preview?.error && <p>{t('run.loadFailed', { error: preview.error })}</p>}
              </div>
            </div>
            {tools && (
              <div className="run-tools">
                <div
                  className="run-resize-col"
                  onMouseDown={(e) => {
                    e.preventDefault()
                    const box = stageRef.current!.getBoundingClientRect()
                    let at = toolsAt
                    drag(
                      'resizing',
                      (ev) => {
                        at = Math.min(0.8, Math.max(0.2, (ev.clientX - box.left) / box.width))
                        setToolsAt(at)
                      },
                      () => localStorage.setItem(TOOLS_AT_KEY, at.toFixed(3)),
                    )
                  }}
                />
                <div ref={toolsRef} className="run-slot" />
              </div>
            )}
          </>
        ) : (
          <div className="run-empty">
            {active ? (
              <>
                <span className="spinner" />
                <p>
                  {run?.ports.length ? t('run.noPage', { ports: run.ports.join(', ') }) : t('run.waiting')}
                </p>
                <button className="pill-btn" onClick={onSettings}>
                  {t('run.setUrl')}
                </button>
              </>
            ) : (
              <>
                <p>
                  {run?.status === 'failed'
                    ? t('run.status.failed', { code: run.exitCode ?? '' })
                    : t('run.status.stopped')}
                </p>
                <code>{profile.command}</code>
              </>
            )}
          </div>
        )}
      </div>
      {output && (
        <div className="run-output" style={{ height: outputH }}>
          <div
            className="run-resize-row"
            onMouseDown={(e) => {
              e.preventDefault()
              const from = e.clientY
              let h = outputH
              drag(
                'resizing-row',
                (ev) => {
                  h = Math.min(window.innerHeight * 0.7, Math.max(80, outputH - (ev.clientY - from)))
                  setOutputH(h)
                },
                () => localStorage.setItem(OUTPUT_H_KEY, String(Math.round(h))),
              )
            }}
          />
          <Output id={runId(group.id, profile.id)} />
        </div>
      )}
    </div>
  )
}

/** Adresszeile; ↩ lädt, Esc stellt die offene Adresse wieder her. */
function Address({
  url,
  disabled,
  label,
  onGo,
}: {
  url: string
  disabled: boolean
  label: string
  onGo(url: string): void
}): React.JSX.Element {
  const [text, setText] = useState(url)
  return (
    <input
      className="run-address"
      value={text}
      disabled={disabled}
      aria-label={label}
      spellCheck={false}
      onFocus={(e) => e.currentTarget.select()}
      onChange={(e) => setText(e.target.value)}
      onKeyDown={(e) => {
        if (e.key === 'Enter' && text.trim()) onGo(text.trim())
        else if (e.key === 'Escape') setText(url)
      }}
    />
  )
}

/** Ausgabe des Programms; Eingaben gehen an das Programm (Vite: `r`, `q` …). */
function Output({ id }: { id: string }): React.JSX.Element {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const el = ref.current!
    attachOnly(id, el)
    let frame = requestAnimationFrame(() => fitTerm(id))
    const ro = new ResizeObserver(() => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => fitTerm(id))
    })
    ro.observe(el)
    return () => {
      cancelAnimationFrame(frame)
      ro.disconnect()
    }
  }, [id])
  return <div ref={ref} className="run-term" />
}
