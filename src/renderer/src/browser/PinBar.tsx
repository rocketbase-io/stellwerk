import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { TabState } from '@shared/types'
import { IS_MAC } from '../format'
import { showMenu } from '../menu/store'

const hostOf = (url: string): string => {
  try {
    return new URL(url).host.replace(/^www\./, '')
  } catch {
    return url
  }
}

/** Kennfarbe je Domain, fest aus dem Namen (Diagrammfarben, ohne die Grautöne). */
function markColor(host: string): string {
  let h = 0
  for (const c of host) h = (h * 31 + c.charCodeAt(0)) >>> 0
  return `var(--viz-${(h % 5) + 1})`
}

export function PinIcon(): React.JSX.Element {
  return (
    <svg className="pin-bar-icon" viewBox="0 0 16 16" width="12" height="12" aria-hidden>
      <path d="M9.5 1.5 14.5 6.5l-2 .5-3 3 .5 3.5-1.5 1.5L6 12l-3.5 3.5M6 12 4 10 1.5 8.5 3 7l3.5.5 3-3z" />
    </svg>
  )
}

/**
 * Am Tab angeheftete Links als Zeile unter den Reitern. Angeheftet = zum Wiederöffnen in stellwerk: Klick = Browser
 * in stellwerk, ⌘-Klick = Standardbrowser (umgekehrt wie im Terminal); Rechtsklick bietet beides, Kopieren und Lösen.
 */
export function PinBar({
  tab,
  openUrl,
  onOpen,
}: {
  tab: TabState
  /** Gerade im Browser von stellwerk offene Adresse (markiert den Eintrag). */
  openUrl: string | null
  onOpen(url: string): void
}): React.JSX.Element | null {
  const { t } = useTranslation('shell')
  const list = useRef<HTMLDivElement>(null)
  const [overflow, setOverflow] = useState(false)
  useEffect(() => {
    const el = list.current
    if (!el) return
    const check = (): void => setOverflow(el.scrollWidth - el.scrollLeft - el.clientWidth > 2)
    check()
    const ro = new ResizeObserver(check)
    ro.observe(el)
    el.addEventListener('scroll', check)
    return () => {
      ro.disconnect()
      el.removeEventListener('scroll', check)
    }
  }, [tab.pins.length])
  if (!tab.pins.length) return null
  const mod = IS_MAC ? '⌘' : t('shortcut.ctrl')

  const menu = async (url: string): Promise<void> => {
    const choice = await showMenu([
      { id: 'app', label: t('pins.openInApp'), icon: 'split' },
      { id: 'external', label: t('pins.openExternal'), icon: 'external' },
      { separator: true },
      { id: 'copy', label: t('pins.copy'), icon: 'copy' },
      { id: 'unpin', label: t('pins.unpin'), icon: 'pin' },
    ])
    if (choice === 'app') onOpen(url)
    else if (choice === 'external') window.stellwerk.openExternal(url)
    else if (choice === 'copy') void navigator.clipboard.writeText(url)
    else if (choice === 'unpin') window.stellwerk.unpinLink(tab.id, url)
  }

  return (
    <div className="pin-bar" role="toolbar" aria-label={t('pins.label')}>
      <span className="pin-bar-label">
        <PinIcon />
        {t('pins.heading')}
      </span>
      <div
        className={`pin-list ${overflow ? 'more' : ''}`}
        ref={list}
        onWheel={(e) => {
          // Mausrad scrollt die Zeile seitlich.
          if (list.current && Math.abs(e.deltaY) > Math.abs(e.deltaX)) list.current.scrollLeft += e.deltaY
        }}
      >
        {tab.pins.map((p) => {
          const host = hostOf(p.url)
          const title = p.title === p.url ? host : p.title
          return (
            <button
              key={p.url}
              className={`pin-chip ${openUrl === p.url ? 'on' : ''}`}
              style={{ '--pin-c': markColor(host) } as React.CSSProperties}
              title={`${p.title}\n${p.url}\n${t('pins.hint', { key: mod })}`}
              onClick={(e) => {
                if (IS_MAC ? e.metaKey : e.ctrlKey) window.stellwerk.openExternal(p.url)
                else onOpen(p.url)
              }}
              onContextMenu={(e) => {
                e.preventDefault()
                void menu(p.url)
              }}
            >
              <span className="pin-mark" aria-hidden>
                {(
                  host
                    .replace(/\.[^.]+$/, '')
                    .split('.')
                    .pop() ?? host
                )
                  .charAt(0)
                  .toUpperCase()}
              </span>
              <span className="pin-title">{title}</span>
              {title !== host && <span className="pin-host">{host}</span>}
              <span
                className="pin-x"
                role="button"
                aria-label={t('pins.unpin')}
                title={t('pins.unpin')}
                onClick={(e) => {
                  e.stopPropagation()
                  window.stellwerk.unpinLink(tab.id, p.url)
                }}
              >
                <svg viewBox="0 0 10 10" width="8" height="8" aria-hidden>
                  <path d="m2 2 6 6M8 2 2 8" />
                </svg>
              </span>
            </button>
          )
        })}
      </div>
    </div>
  )
}
