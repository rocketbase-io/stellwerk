import { useEffect, useRef } from 'react'
import type { AskOptions } from '@shared/dialogs'
import { AboutDialog } from './AboutDialog'
import { FolderPicker } from './FolderPicker'
import { HostPicker } from './HostPicker'
import { ProjectBarDialog } from './ProjectBarDialog'
import { ImagePicker } from './ImagePicker'
import { cancelDialog, setHostMounted, useDialogs, type DialogItem } from './store'
import './dialogs.css'

/** Zeigt den obersten offenen Dialog über allem (`.overlay` blendet auch eingebettete Websites aus). */
export function DialogHost(): React.JSX.Element | null {
  const items = useDialogs()
  useEffect(() => {
    setHostMounted(true)
    return () => setHostMounted(false)
  }, [])
  const top = items[items.length - 1]
  return top ? <Frame key={top.key} item={top} /> : null
}

function Frame({ item }: { item: DialogItem }): React.JSX.Element {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const before = document.activeElement
    const box = ref.current!
    const initial = box.querySelector<HTMLElement>('[data-autofocus]') ?? box
    initial.focus()
    // Fokus bleibt im Dialog: Terminal und Editor holen ihn sich sonst von selbst zurück.
    const keep = (e: FocusEvent): void => {
      if (e.target instanceof Node && !box.contains(e.target)) initial.focus()
    }
    // Tasten enden hier (nach den Handlern von React): darunter liegende Dialoge hören am Fenster mit.
    const keys = (e: KeyboardEvent): void => {
      e.stopPropagation()
      if (e.key === 'Escape') cancelDialog()
      else if (e.key === 'Tab' && !e.defaultPrevented) trap(box, e)
    }
    document.addEventListener('focusin', keep)
    document.addEventListener('keydown', keys)
    return () => {
      document.removeEventListener('focusin', keep)
      document.removeEventListener('keydown', keys)
      if (before instanceof HTMLElement && before.isConnected) before.focus()
    }
  }, [])
  return (
    <div className="overlay dialog-overlay" onMouseDown={cancelDialog}>
      <div
        ref={ref}
        className={`dialog dialog-${item.type}`}
        role="dialog"
        aria-modal="true"
        tabIndex={-1}
        onMouseDown={(e) => e.stopPropagation()}
      >
        {item.type === 'ask' ? (
          <Ask options={item.options} onDone={item.resolve} />
        ) : item.type === 'folder' ? (
          <FolderPicker id={item.id} options={item.options} onDone={item.resolve} />
        ) : item.type === 'host' ? (
          <HostPicker id={item.id} options={item.options} onDone={item.resolve} />
        ) : item.type === 'projectBar' ? (
          <ProjectBarDialog onDone={() => item.resolve(null)} />
        ) : item.type === 'about' ? (
          <AboutDialog version={item.version} onDone={() => item.resolve(null)} />
        ) : (
          <ImagePicker groupId={item.groupId} onDone={item.resolve} />
        )}
      </div>
    </div>
  )
}

/** Tab läuft im Kreis durch den Dialog. */
function trap(box: HTMLElement, e: KeyboardEvent): void {
  const all = [...box.querySelectorAll<HTMLElement>('button, input, [tabindex="0"]')].filter(
    (el) => !el.hasAttribute('disabled') && el.tabIndex >= 0 && el.offsetParent !== null,
  )
  if (!all.length) return
  const i = all.indexOf(document.activeElement as HTMLElement)
  e.preventDefault()
  all[(i + (e.shiftKey ? -1 : 1) + all.length) % all.length].focus()
}

function Ask({ options: o, onDone }: { options: AskOptions; onDone(id: string): void }): React.JSX.Element {
  const focus = o.focus ?? o.buttons.find((b) => b.role === 'primary')?.id ?? o.cancel
  const arrows = (e: React.KeyboardEvent): void => {
    const step = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0
    if (!step) return
    const all = [...e.currentTarget.querySelectorAll('button')]
    const i = all.indexOf(document.activeElement as HTMLButtonElement)
    all[Math.max(0, Math.min(all.length - 1, i + step))]?.focus()
  }
  return (
    <>
      <div className="ask-body">
        <AskIcon kind={o.kind} />
        <div className="ask-text">
          <div className="ask-title">{o.message}</div>
          {o.detail && <div className="ask-detail">{o.detail}</div>}
        </div>
      </div>
      <div className="dialog-actions" onKeyDown={arrows}>
        {o.buttons.map((b, i) => (
          <button
            key={b.id}
            className={`dialog-btn ${b.role ?? ''} ${i === 0 && o.buttons.length > 2 ? 'apart' : ''}`}
            data-autofocus={b.id === focus || undefined}
            onClick={() => onDone(b.id)}
          >
            {b.label}
          </button>
        ))}
      </div>
    </>
  )
}

function AskIcon({ kind }: { kind: AskOptions['kind'] }): React.JSX.Element {
  return (
    <svg className={`ask-icon ${kind}`} viewBox="0 0 24 24" aria-hidden="true">
      {kind === 'warning' ? (
        <>
          <path d="M12 4 2.8 19.5h18.4z" />
          <path d="M12 10v4.5M12 17v.2" />
        </>
      ) : (
        <>
          <circle cx="12" cy="12" r="9" />
          {kind === 'error' ? (
            <path d="m9 9 6 6m0-6-6 6" />
          ) : kind === 'info' ? (
            <path d="M12 11v5.5M12 7.8V8" />
          ) : (
            <path d="M9.6 9.3a2.5 2.5 0 1 1 3.6 2.3c-.8.4-1.2 1-1.2 1.9v.2M12 16.8v.2" />
          )}
        </>
      )}
    </svg>
  )
}
