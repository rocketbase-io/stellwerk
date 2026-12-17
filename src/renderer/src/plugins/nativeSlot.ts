const ABOVE = '.overlay, .ctx-menu'

/**
 * Fläche für eine `WebContentsView` aus Main: sie liegt über allem HTML des Fensters. Meldet Lage und Größe der
 * Elemente und ob gerade etwas darüber liegen soll (Dialoge `.overlay`, Kontextmenüs, Ziehen einer Trennlinie) – dann ausblenden.
 */
export function watchNativeSlot(els: (HTMLElement | null)[], place: (covered: boolean) => void): () => void {
  const overlaps = (a: DOMRect, b: DOMRect): boolean =>
    a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom
  /** Ein Kontextmenü stört nur, wenn es über die Fläche reicht. */
  const menuOver = (): boolean =>
    [...document.querySelectorAll('.ctx-menu')].some((m) =>
      els.some((el) => el && overlaps(m.getBoundingClientRect(), el.getBoundingClientRect())),
    )
  const run = (): void =>
    place(
      document.querySelector('.overlay') !== null || /\bresizing/.test(document.body.className) || menuOver(),
    )
  run()
  const size = new ResizeObserver(run)
  for (const el of els) if (el) size.observe(el)
  const isOverlay = (n: Node): boolean =>
    n instanceof Element && (n.matches(ABOVE) || n.querySelector(ABOVE) !== null)
  const dom = new MutationObserver((list) => {
    if (list.some((m) => [...m.addedNodes, ...m.removedNodes].some(isOverlay))) run()
  })
  dom.observe(document.body, { childList: true, subtree: true })
  const cls = new MutationObserver(run)
  cls.observe(document.body, { attributes: true, attributeFilter: ['class'] })
  return () => {
    size.disconnect()
    dom.disconnect()
    cls.disconnect()
  }
}
