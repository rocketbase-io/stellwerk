import { h, icon } from '../../database/ui-src/dom'
import { t } from '../../database/ui-src/i18n'
import type { Listing } from '../shared/protocol'

/** Ordner des Projekts durchblättern; ein Klick auf eine Datei trägt ihren Pfad in `input` ein. */
export function filePicker(
  input: HTMLInputElement,
  list: (dir: string) => Promise<Listing>,
): { el: HTMLElement; suggest(paths: string[]): void } {
  const crumbs = h('div', { class: 'fp-crumbs' })
  const rows = h('div', { class: 'fp-list' })
  let likely: string[] = []
  let dir = ''
  let listing: Listing | null = null
  let seq = 0

  const mark = (): void => {
    for (const b of rows.querySelectorAll<HTMLElement>('[data-path]'))
      b.setAttribute('aria-pressed', String(b.dataset.path === input.value.trim()))
  }
  const file = (path: string, label: string): HTMLElement =>
    h(
      'button',
      {
        type: 'button',
        class: 'fp-row',
        title: path,
        'data-path': path,
        onclick: () => {
          input.value = path
          mark()
        },
        ondblclick: () => input.form?.requestSubmit(),
      },
      label,
    )
  const join = (name: string): string => (dir ? `${dir}/${name}` : name)

  function render(): void {
    const parts = dir ? dir.split('/') : []
    crumbs.replaceChildren(
      ...[t('import.project'), ...parts].flatMap((name, i) => [
        ...(i ? ['/'] : []),
        h(
          'button',
          { type: 'button', disabled: i === parts.length, onclick: () => go(parts.slice(0, i).join('/')) },
          name,
        ),
      ]),
    )
    rows.replaceChildren(
      ...(likely.length && !dir
        ? [h('div', { class: 'fp-title' }, t('import.likely')), ...likely.map((p) => file(p, p)), h('hr', {})]
        : []),
      ...(listing?.dirs ?? []).map((name) =>
        h(
          'button',
          { type: 'button', class: 'fp-row fp-dir', onclick: () => go(join(name)) },
          icon('chevron', 10),
          name,
        ),
      ),
      ...(listing?.files ?? []).map((name) => file(join(name), name)),
      listing && !listing.dirs.length && !listing.files.length
        ? h('p', { class: 'muted' }, t('import.empty'))
        : '',
    )
    mark()
  }

  function go(to: string): void {
    const n = ++seq
    void list(to).then(
      (l) => {
        // Nur die letzte Wahl zählt, wenn zwei Ordner gleichzeitig laden.
        if (n !== seq) return
        dir = to
        listing = l
        render()
        rows.scrollTop = 0
      },
      (e: Error) => {
        if (n === seq) rows.replaceChildren(h('p', { class: 'error', role: 'alert' }, e.message))
      },
    )
  }

  input.addEventListener('input', mark)
  go('')
  return {
    el: h('div', { class: 'fp' }, crumbs, rows),
    suggest(paths) {
      likely = paths
      if (paths.length && !input.value) input.value = paths[0]
      render()
    },
  }
}
