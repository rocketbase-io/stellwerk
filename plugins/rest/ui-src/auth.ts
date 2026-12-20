import { h } from '../../database/ui-src/dom'
import { t } from '../../database/ui-src/i18n'
import type { AuthChoice } from '../shared/protocol'
import { authFieldsOf, type AuthMode } from '../shared/request'

type Auth = AuthChoice & { otherAuth: string }

/** Art der Anmeldung samt Feldern; `known` belegt die Felder beim Wechsel vor. Ändert `value` direkt. */
export function authEditor(
  value: Auth,
  modes: readonly AuthMode[],
  known: readonly AuthChoice[],
  onChange: () => void,
): HTMLElement {
  const el = h('div', { class: 'auth' })
  const note = (key: string, vars = {}): HTMLElement => h('p', { class: 'muted' }, t(key, vars))
  const select = (options: [string, string][], current: string, set: (v: string) => void): HTMLElement =>
    h(
      'select',
      { onchange: (e) => set((e.target as HTMLSelectElement).value) },
      options.map(([v, label]) => h('option', { value: v, selected: v === current }, label)),
    )
  const draw = (): void => {
    const parts: HTMLElement[] = [
      select(
        modes.map((m) => [m, t(`auth.${m}`)]),
        value.auth,
        (v) => {
          value.auth = v as AuthMode
          value.otherAuth = ''
          value.authFields = { ...(known.find((k) => k.auth === v)?.authFields ?? value.authFields) }
          onChange()
          draw()
        },
      ),
    ]
    if (value.auth === 'none' && value.otherAuth)
      parts.push(note('error.unsupported', { what: value.otherAuth }))
    if (value.auth === 'inherit') parts.push(note('auth.inheritHint'))
    for (const f of authFieldsOf(value.auth)) {
      const set = (v: string): void => {
        value.authFields = { ...value.authFields, [f]: v }
        onChange()
      }
      const current = value.authFields[f] ?? ''
      const places: [string, string][] = ['header', 'queryparams'].map((p) => [p, t(`auth.in.${p}`)])
      const field =
        f === 'placement'
          ? select(places, current || 'header', set)
          : h('input', {
              value: current,
              spellcheck: 'false',
              oninput: (e) => set((e.target as HTMLInputElement).value),
            })
      parts.push(h('label', { class: 'field' }, h('span', {}, t(`auth.field.${f}`)), field))
    }
    if (value.auth !== 'inherit' && value.auth !== 'none') parts.push(note('auth.secretHint'))
    el.replaceChildren(...parts)
  }
  draw()
  return el
}
