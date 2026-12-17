import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { acceleratorLabel, type MenuAction, type MenuItem } from '@shared/menu'
import { IS_MAC } from '../format'
import { MenuIcon } from './icons'
import { closeMenu, setMenuMounted, useMenu, type OpenMenu } from './store'
import './menu.css'

/** Zeigt das offene Kontextmenü über allem außer Rückfragen. */
export function MenuHost(): React.JSX.Element | null {
  const menu = useMenu()
  useEffect(() => {
    setMenuMounted(true)
    return () => setMenuMounted(false)
  }, [])
  return menu ? <Root key={menu.key} menu={menu} /> : null
}

function Root({ menu }: { menu: OpenMenu }): React.JSX.Element {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const before = document.activeElement
    const outside = (e: MouseEvent): void => {
      if (e.target instanceof Node && ref.current?.contains(e.target)) return
      closeMenu()
    }
    window.addEventListener('mousedown', outside, true)
    window.addEventListener('wheel', outside, { capture: true, passive: true })
    window.addEventListener('resize', closeMenu)
    // Auch beim Klick in eine eingebettete Seite oder ein anderes Programm.
    window.addEventListener('blur', closeMenu)
    // Esc auch, wenn der Fokus woanders steht (Klick auf den Rand, Fenster gewechselt).
    const escape = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return
      e.stopPropagation()
      closeMenu()
    }
    window.addEventListener('keydown', escape, true)
    return () => {
      window.removeEventListener('keydown', escape, true)
      window.removeEventListener('mousedown', outside, true)
      window.removeEventListener('wheel', outside, true)
      window.removeEventListener('resize', closeMenu)
      window.removeEventListener('blur', closeMenu)
      // Fokus zurück, bevor die gewählte Aktion läuft (Ausschneiden, Einfügen … wirken auf das Feld mit Fokus).
      if (before instanceof HTMLElement && before.isConnected) before.focus()
    }
  }, [])
  return (
    <div ref={ref} className="ctx-root" onContextMenu={(e) => e.preventDefault()}>
      <List
        items={menu.items}
        place={(w, h) => ({
          left: clamp(menu.x, window.innerWidth - w),
          // Reicht der Platz nach unten nicht, klappt es nach oben auf.
          top: menu.y + h <= window.innerHeight - GAP ? menu.y : clamp(menu.y - h, window.innerHeight - h),
        })}
        openedAt={menu.openedAt}
        onPick={menu.resolve}
        onBack={closeMenu}
      />
    </div>
  )
}

const GAP = 6
const clamp = (v: number, max: number): number => Math.max(GAP, Math.min(v, max - GAP))
/** So lange ruht die Maus auf einem Eintrag, bis sein Untermenü aufgeht bzw. ein offenes zugeht. */
const HOVER_MS = 140
/** Das Loslassen der Taste, die das Menü geöffnet hat, wählt noch nichts. */
const CLICK_MS = 250

const isAction = (x: MenuItem): x is MenuAction => !('separator' in x)
const usable = (x: MenuItem | undefined): x is MenuAction => !!x && isAction(x) && x.enabled !== false

function List({
  items,
  place,
  openedAt,
  onPick,
  onBack,
  keyboard = true,
}: {
  items: MenuItem[]
  place(width: number, height: number): { left: number; top: number }
  openedAt: number
  onPick(id: string): void
  /** ← im Untermenü, Esc. */
  onBack(): void
  /** Mit der Tastatur geöffnet: gleich den ersten Eintrag wählen. */
  keyboard?: boolean
}): React.JSX.Element {
  const ref = useRef<HTMLDivElement>(null)
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null)
  const [sel, setSel] = useState(-1)
  const [open, setOpen] = useState<{ index: number; keyboard: boolean } | null>(null)
  const timer = useRef(0)
  const typed = useRef({ text: '', at: 0 })

  useLayoutEffect(() => {
    const el = ref.current!
    setPos(place(el.offsetWidth, el.offsetHeight))
    return () => window.clearTimeout(timer.current)
    // Die Lage steht beim Öffnen fest.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Erst wenn das Menü steht: ein unsichtbares Element nimmt keinen Fokus an.
  useEffect(() => {
    if (pos && keyboard) ref.current?.focus()
  }, [pos, keyboard])

  const step = (from: number, by: 1 | -1): number => {
    for (let n = 1; n <= items.length; n++) {
      const i = (from + by * n + items.length * (n + 1)) % items.length
      if (usable(items[i])) return i
    }
    return -1
  }
  const pick = (i: number, byKey: boolean): void => {
    const it = items[i]
    if (!usable(it)) return
    if (it.submenu) setOpen({ index: i, keyboard: byKey })
    else onPick(it.id)
  }
  const back = (): void => {
    setOpen(null)
    ref.current?.focus()
  }

  const onKey = (e: React.KeyboardEvent): void => {
    // Jede Ebene behandelt ihre Tasten selbst.
    e.stopPropagation()
    e.preventDefault()
    if (e.key === 'ArrowDown') setSel(step(sel, 1))
    else if (e.key === 'ArrowUp') setSel(step(sel < 0 ? 0 : sel, -1))
    else if (e.key === 'Home') setSel(step(-1, 1))
    else if (e.key === 'End') setSel(step(0, -1))
    else if (e.key === 'Enter' || e.key === ' ') pick(sel, true)
    else if (e.key === 'ArrowRight') {
      const it = items[sel]
      if (usable(it) && it.submenu) pick(sel, true)
    } else if (e.key === 'ArrowLeft') onBack()
    else if (e.key === 'Escape' || e.key === 'Tab') closeMenu()
    else if (e.key.length === 1 && !e.metaKey && !e.ctrlKey) {
      // Anfangsbuchstaben tippen springt zum Eintrag.
      const now = Date.now()
      const text = (now - typed.current.at < 700 ? typed.current.text : '') + e.key.toLowerCase()
      typed.current = { text, at: now }
      const i = items.findIndex((x) => usable(x) && x.label.toLowerCase().startsWith(text))
      if (i >= 0) setSel(i)
    }
  }

  const hover = (i: number): void => {
    setSel(i)
    window.clearTimeout(timer.current)
    if (open?.index === i) return
    const it = items[i]
    timer.current = window.setTimeout(
      () => setOpen(usable(it) && it.submenu ? { index: i, keyboard: false } : null),
      HOVER_MS,
    )
  }

  // Spalte für Symbole und Häkchen nur, wenn es welche gibt.
  const gutter = items.some((x) => isAction(x) && (x.icon || x.checked !== undefined))
  const sub = open ? (items[open.index] as MenuAction) : null

  return (
    <>
      <div
        ref={ref}
        className={`ctx-menu ${gutter ? 'gutter' : ''}`}
        role="menu"
        tabIndex={-1}
        style={pos ? pos : { visibility: 'hidden' }}
        onKeyDown={onKey}
        onMouseEnter={() => window.clearTimeout(timer.current)}
      >
        {items.map((it, i) =>
          isAction(it) ? (
            <div
              key={it.id}
              role={it.checked === undefined ? 'menuitem' : 'menuitemcheckbox'}
              aria-checked={it.checked}
              aria-disabled={it.enabled === false}
              aria-haspopup={it.submenu ? 'menu' : undefined}
              aria-expanded={it.submenu ? open?.index === i : undefined}
              title={it.hint}
              className={[
                'ctx-item',
                sel === i || open?.index === i ? 'sel' : '',
                it.enabled === false ? 'off' : '',
                it.danger ? 'danger' : '',
              ].join(' ')}
              onMouseMove={() => sel !== i && hover(i)}
              // Beim Loslassen, wie im System: Rechtsklick halten, ziehen, loslassen.
              onMouseUp={() => Date.now() - openedAt > CLICK_MS && pick(i, false)}
            >
              {gutter && (
                <span className="ctx-gutter">
                  {it.checked ? '✓' : it.icon ? <MenuIcon name={it.icon} /> : null}
                </span>
              )}
              <span className="ctx-label">{it.label}</span>
              {it.accelerator && <kbd>{acceleratorLabel(it.accelerator, IS_MAC)}</kbd>}
              {it.submenu && <span className="ctx-more">›</span>}
            </div>
          ) : (
            <div key={`sep${i}`} className="ctx-sep" role="separator" />
          ),
        )}
      </div>
      {sub?.submenu && (
        <List
          key={open!.index}
          items={sub.submenu}
          keyboard={open!.keyboard}
          place={(w, h) => {
            const box = ref.current!.getBoundingClientRect()
            const rows = ref.current!.querySelectorAll('.ctx-item, .ctx-sep')
            const row = rows[open!.index].getBoundingClientRect()
            const right = box.right - 3
            return {
              // Kein Platz rechts: links daneben.
              left:
                right + w <= window.innerWidth - GAP ? right : clamp(box.left - w + 3, window.innerWidth - w),
              top: clamp(row.top - 5, window.innerHeight - h),
            }
          }}
          openedAt={openedAt}
          onPick={onPick}
          onBack={back}
        />
      )}
    </>
  )
}
