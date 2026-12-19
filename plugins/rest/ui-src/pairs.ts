import { h, icon } from '../../database/ui-src/dom'
import { t } from '../../database/ui-src/i18n'
import type { Pair } from '../shared/bru'

/** Tabelle aus Name und Wert mit Häkchen; unten steht immer eine leere Zeile zum Weiterschreiben. */
export function pairTable(
  list: Pair[],
  onChange: (next: Pair[]) => void,
  o: { name?: string; value?: string; fixedNames?: boolean; suggestions?: string[] } = {},
): HTMLElement {
  const rows: Pair[] = list.map((p) => ({ ...p }))
  const el = h('div', { class: 'pairs' })
  const listId = `s${Math.random().toString(36).slice(2)}`
  if (o.suggestions)
    el.append(
      h(
        'datalist',
        { id: listId },
        o.suggestions.map((s) => h('option', { value: s })),
      ),
    )
  const emit = (): void => onChange(rows.filter((p) => p.name || p.value).map((p) => ({ ...p })))
  const add = (p: Pair): void => {
    const input = (key: 'name' | 'value', placeholder: string): HTMLInputElement => {
      const e = h('input', {
        value: p[key],
        placeholder,
        'aria-label': placeholder,
        spellcheck: 'false',
        readonly: key === 'name' && o.fixedNames,
        list: key === 'name' && o.suggestions ? listId : null,
        oninput: () => {
          p[key] = e.value
          if (!rows.includes(p)) {
            rows.push(p)
            row.classList.remove('new')
            if (!o.fixedNames) add({ name: '', value: '', enabled: true })
          }
          emit()
        },
      })
      return e
    }
    const check = h('input', {
      type: 'checkbox',
      checked: p.enabled,
      'aria-label': t('pairs.on'),
      onchange: () => {
        p.enabled = check.checked
        row.classList.toggle('off', !p.enabled)
        emit()
      },
    })
    const row = h(
      'div',
      { class: `pair ${rows.includes(p) ? '' : 'new'} ${p.enabled ? '' : 'off'}` },
      o.fixedNames ? null : check,
      input('name', o.name ?? t('pairs.name')),
      input('value', o.value ?? t('pairs.value')),
      o.fixedNames
        ? null
        : h(
            'button',
            {
              class: 'icon-btn',
              title: t('pairs.remove'),
              onclick: () => {
                if (!rows.includes(p)) return
                rows.splice(rows.indexOf(p), 1)
                row.remove()
                emit()
              },
            },
            icon('close', 12),
          ),
    )
    el.append(row)
  }
  for (const p of rows) add(p)
  if (!o.fixedNames) add({ name: '', value: '', enabled: true })
  return el
}
