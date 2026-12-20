type Attrs = Record<string, string | number | boolean | null | undefined | ((e: Event) => void)>
type Child = Node | string | null | undefined | false

/** Kleines `createElement`: `on…` als Ereignis, `class`, sonst Attribut; false/null fallen weg. */
export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs: Attrs = {},
  ...children: (Child | Child[])[]
): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag)
  for (const [k, v] of Object.entries(attrs)) {
    if (v === null || v === undefined || v === false) continue
    if (typeof v === 'function') e.addEventListener(k.slice(2).toLowerCase(), v as EventListener)
    else if (k === 'value' && 'value' in e) (e as HTMLInputElement).value = String(v)
    else if (v === true) e.setAttribute(k, '')
    else e.setAttribute(k, String(v))
  }
  for (const c of children.flat()) if (c !== null && c !== undefined && c !== false) e.append(c)
  return e
}

/** Symbole im Strichstil von stellwerk (16er-Raster). */
const ICONS: Record<string, string> = {
  db: 'M2.75 4a5.25 1.75 0 1 0 10.5 0 5.25 1.75 0 1 0-10.5 0M2.75 4v8c0 .97 2.35 1.75 5.25 1.75s5.25-.78 5.25-1.75V4M2.75 8c0 .97 2.35 1.75 5.25 1.75s5.25-.78 5.25-1.75',
  schema: 'M2.5 3.5h4l1.5 1.5h5.5v7.5h-11Z',
  table: 'M2.5 3h11v10h-11ZM2.5 6.5h11M2.5 9.75h11M6.5 6.5V13',
  view: 'M1.75 8s2.25-4.25 6.25-4.25S14.25 8 14.25 8 12 12.25 8 12.25 1.75 8 1.75 8ZM6.25 8a1.75 1.75 0 1 0 3.5 0 1.75 1.75 0 1 0-3.5 0',
  column: 'M4 2.5h8v11H4ZM4 6h8',
  key: 'M5.5 10.5a3 3 0 1 1 2.6-1.5l5.4 5.4M11 12l1.5-1.5M5.5 7.5h.01',
  plus: 'M8 3v10M3 8h10',
  minus: 'M3 8h10',
  refresh: 'M13 8a5 5 0 1 1-1.5-3.55M13 2.5V5h-2.5',
  play: 'M5 3.25v9.5L12.5 8Z',
  playAll: 'M3 3.25v9.5L8.5 8ZM8.5 3.25v9.5L14 8Z',
  stop: 'M4 4h8v8H4Z',
  console: 'M2.5 3h11v10h-11ZM5 6.5l2 1.5-2 1.5M8.5 10h3',
  close: 'M4.5 4.5l7 7M11.5 4.5l-7 7',
  chevron: 'M6 4l4 4-4 4',
  filter: 'M2.5 3.5h11L9.25 8.5v4l-2.5 1v-5Z',
  history: 'M2.75 8a5.25 5.25 0 1 0 1.6-3.8M2.75 2.75v2.5h2.5M8 5v3l2 1.5',
  structure: 'M2.5 3h4v3h-4ZM9.5 3h4v3h-4ZM9.5 10h4v3h-4ZM4.5 6v5.5h5M11.5 6v4',
  data: 'M2.5 3h11v10h-11ZM2.5 6.5h11M2.5 9.75h11M6.5 3v10M10 3v10',
  copy: 'M5.5 5.5h7.5v8h-7.5ZM3 10.5V2.5h7.5',
  more: 'M3.5 8h.01M8 8h.01M12.5 8h.01',
  edit: 'M10.5 2.75l2.75 2.75L6 12.75H3.25V10Z',
  warn: 'M8 2.5l6 10.5H2ZM8 6.5v3M8 11.25h.01',
  diagram: 'M2 2.5h5v4H2ZM9 9.5h5v4H9ZM7 4.5h2.5v5',
  layout: 'M2.5 2.5h4v4h-4ZM9.5 2.5h4v4h-4ZM2.5 9.5h4v4h-4ZM9.5 9.5h4v4h-4Z',
  search: 'M3 7a4 4 0 1 0 8 0 4 4 0 1 0-8 0M10 10l3.5 3.5',
  undo: 'M5.5 3.5L2.5 6.5l3 3M2.5 6.5h7a3.5 3.5 0 0 1 0 7H7',
  fit: 'M2.5 6V2.5H6M10 2.5h3.5V6M13.5 10v3.5H10M6 13.5H2.5V10',
  download: 'M8 2.5v8M4.5 7L8 10.5 11.5 7M3 13.5h10',
  sidebar: 'M2.5 3h11v10h-11ZM10 3v10',
  sliders: 'M2.5 5h5M11 5h2.5M9.25 3.25v3.5M2.5 11h2.5M8.5 11h5M6.75 9.25v3.5',
}

export function icon(name: keyof typeof ICONS | string, size = 14): SVGSVGElement {
  const ns = 'http://www.w3.org/2000/svg'
  const svg = document.createElementNS(ns, 'svg')
  svg.setAttribute('width', String(size))
  svg.setAttribute('height', String(size))
  svg.setAttribute('viewBox', '0 0 16 16')
  svg.setAttribute('class', 'icon')
  svg.setAttribute('aria-hidden', 'true')
  const path = document.createElementNS(ns, 'path')
  path.setAttribute('d', ICONS[name] ?? '')
  svg.append(path)
  return svg
}

/** Kleines Menü an der Mausposition; schließt bei Klick daneben oder Escape. */
export function contextMenu(
  x: number,
  y: number,
  items: ({ label: string; run: () => void; danger?: boolean } | null)[],
): void {
  document.querySelector('.menu')?.remove()
  const menu = h(
    'div',
    { class: 'menu', role: 'menu' },
    items.map((it) =>
      it
        ? h(
            'button',
            {
              class: it.danger ? 'danger' : null,
              role: 'menuitem',
              onclick: () => {
                close()
                it.run()
              },
            },
            it.label,
          )
        : h('hr'),
    ),
  )
  document.body.append(menu)
  const r = menu.getBoundingClientRect()
  menu.style.left = `${Math.min(x, innerWidth - r.width - 4)}px`
  menu.style.top = `${Math.min(y, innerHeight - r.height - 4)}px`
  const close = (): void => {
    menu.remove()
    removeEventListener('mousedown', outside, true)
    removeEventListener('keydown', esc, true)
  }
  const outside = (e: MouseEvent): void => {
    if (!menu.contains(e.target as Node)) close()
  }
  const esc = (e: KeyboardEvent): void => {
    if (e.key === 'Escape') close()
  }
  addEventListener('mousedown', outside, true)
  addEventListener('keydown', esc, true)
  ;(menu.querySelector('button') as HTMLButtonElement | null)?.focus()
}

/** Ziehbarer Trenner: `onMove` bekommt die Verschiebung seit Beginn. */
export function splitter(
  cls: string,
  onStart: () => void,
  onMove: (dx: number, dy: number) => void,
): HTMLElement {
  const el = h('div', { class: `splitter ${cls}` })
  el.addEventListener('pointerdown', (e) => {
    e.preventDefault()
    el.setPointerCapture(e.pointerId)
    const x0 = e.clientX
    const y0 = e.clientY
    onStart()
    const move = (m: PointerEvent): void => onMove(m.clientX - x0, m.clientY - y0)
    const up = (): void => {
      el.removeEventListener('pointermove', move)
      el.removeEventListener('pointerup', up)
      document.body.classList.remove('dragging')
    }
    document.body.classList.add('dragging')
    el.addEventListener('pointermove', move)
    el.addEventListener('pointerup', up)
  })
  return el
}
