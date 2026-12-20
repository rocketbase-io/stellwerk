import { h, icon } from '../../database/ui-src/dom'
import { t } from '../../database/ui-src/i18n'
import type { Env, Settings } from '../shared/protocol'
import { AUTH_MODES } from '../shared/request'
import { authEditor } from './auth'
import { pairTable } from './pairs'

/** Dialog mit Inhalt; `submit` wirft, um mit einer Meldung offen zu bleiben. */
export function dialog(
  title: string,
  ok: string,
  body: (Node | string)[],
  submit: () => Promise<void>,
  /** Weitere Aktion links unten; `true` schließt den Dialog. */
  extra?: { label: string; run(): Promise<boolean> },
): void {
  const error = h('p', { class: 'error', role: 'alert' })
  const el = h(
    'dialog',
    { class: 'dlg' },
    h(
      'form',
      {
        onsubmit: (e) => {
          e.preventDefault()
          error.textContent = ''
          submit().then(
            () => el.close(),
            (x: Error) => (error.textContent = x.message),
          )
        },
      },
      h('h2', {}, title),
      ...body,
      error,
      h(
        'div',
        { class: 'dlg-buttons' },
        extra
          ? h(
              'button',
              {
                type: 'button',
                class: 'danger apart',
                onclick: () =>
                  void extra.run().then(
                    (done) => done && el.close(),
                    (x: Error) => (error.textContent = x.message),
                  ),
              },
              extra.label,
            )
          : null,
        h('button', { type: 'button', onclick: () => el.close() }, t('cancel')),
        h('button', { type: 'submit', class: 'primary' }, ok),
      ),
    ),
  )
  el.addEventListener('close', () => el.remove())
  document.body.append(el)
  el.showModal()
  ;(el.querySelector('input:not([type=checkbox])') as HTMLElement | null)?.focus()
}

/** Rückfrage mit mehreren Antworten; Esc und „Abbrechen“ lassen alles, wie es ist. */
export function choose(title: string, text: string, answers: { label: string; run(): void }[]): void {
  const el = h(
    'dialog',
    { class: 'dlg' },
    h('h2', {}, title),
    h('p', { class: 'muted' }, text),
    h(
      'div',
      { class: 'dlg-buttons' },
      h('button', { onclick: () => el.close() }, t('cancel')),
      answers.map((a) =>
        h(
          'button',
          {
            onclick: () => {
              el.close()
              a.run()
            },
          },
          a.label,
        ),
      ),
    ),
  )
  el.addEventListener('close', () => el.remove())
  document.body.append(el)
  el.showModal()
}

export function askName(
  title: string,
  ok: string,
  value: string,
  done: (name: string) => Promise<void>,
): void {
  const input = h('input', { value, required: true, maxlength: '100', 'aria-label': t('name.label') })
  dialog(title, ok, [input], () => done(input.value.trim()))
}

/** Was für alle Anfragen einer Sammlung gilt: Name, Header, Anmeldung. */
export function settingsDialog(
  settings: Settings,
  local: boolean,
  suggestions: string[],
  on: { save(next: Settings): Promise<void>; remove(): Promise<boolean> },
): void {
  const draft = structuredClone(settings)
  const name = h('input', {
    value: draft.name,
    required: true,
    maxlength: '100',
    'aria-label': t('name.label'),
    oninput: () => (draft.name = name.value),
  })
  dialog(
    t('coll.settings'),
    t('save'),
    [
      local ? name : '',
      draft.source ? h('p', { class: 'muted' }, t('coll.source', { source: draft.source })) : '',
      h('h3', {}, t('coll.auth')),
      authEditor(
        draft,
        AUTH_MODES.filter((m) => m !== 'inherit'),
        draft.known,
        () => undefined,
      ),
      h('h3', {}, t('coll.headers')),
      pairTable(draft.headers, (next) => (draft.headers = next), { suggestions }),
    ],
    () => on.save(draft),
    local ? { label: t('coll.remove'), run: on.remove } : undefined,
  )
}

export function envDialog(env: Env, isNew: boolean, save: (env: Env) => Promise<void>): void {
  const draft: Env = {
    name: env.name,
    hash: env.hash,
    vars: env.vars,
    secrets: env.secrets.map((s) => ({ ...s })),
  }
  const name = h('input', {
    value: env.name,
    required: true,
    readonly: !isNew,
    'aria-label': t('name.label'),
  })
  const secrets = h('div', { class: 'pairs' })
  const addSecret = (s: Env['secrets'][number]): void => {
    const key = h('input', {
      value: s.name,
      placeholder: t('pairs.name'),
      'aria-label': t('pairs.name'),
      spellcheck: 'false',
      oninput: () => (s.name = key.value.trim()),
    })
    const value = h('input', {
      type: 'password',
      placeholder: s.isSet ? t('env.kept') : t('pairs.value'),
      'aria-label': t('pairs.value'),
      autocomplete: 'off',
      oninput: () => (s.value = value.value),
    })
    const row = h(
      'div',
      { class: 'pair' },
      key,
      value,
      h(
        'button',
        {
          type: 'button',
          class: 'icon-btn',
          title: t('pairs.remove'),
          onclick: () => {
            draft.secrets.splice(draft.secrets.indexOf(s), 1)
            row.remove()
          },
        },
        icon('close', 12),
      ),
    )
    secrets.append(row)
  }
  for (const s of draft.secrets) addSecret(s)
  dialog(
    t(isNew ? 'env.new' : 'env.edit'),
    t('save'),
    [
      name,
      h('h3', {}, t('env.vars')),
      pairTable(draft.vars, (v) => (draft.vars = v)),
      h('h3', {}, t('env.secrets')),
      h('p', { class: 'muted' }, t('env.secretsHint')),
      secrets,
      h(
        'button',
        {
          type: 'button',
          class: 'small',
          onclick: () => {
            const s = { name: '', isSet: false, value: null }
            draft.secrets.push(s)
            addSecret(s)
          },
        },
        t('env.addSecret'),
      ),
    ],
    () => save({ ...draft, name: name.value.trim(), secrets: draft.secrets.filter((s) => s.name) }),
  )
}
