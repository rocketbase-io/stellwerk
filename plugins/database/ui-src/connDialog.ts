// Dialog „Verbindung anlegen/bearbeiten“, mit „Verbindung testen“.
import type { ConnectionConfig, Dialect } from '../shared/protocol'
import { h } from './dom'
import { duration, t } from './i18n'
import { call } from './rpc'

const PORTS: Record<Dialect, number> = { postgres: 5432, mysql: 3306, sqlite: 0 }
const LABELS: Record<Dialect, string> = { postgres: 'PostgreSQL', mysql: 'MySQL / MariaDB', sqlite: 'SQLite' }

export interface DialogInput {
  config: Omit<ConnectionConfig, 'id'> & { id?: string }
  /** Vorgabe fürs Passwortfeld (Vorschläge aus dem Projekt). */
  password?: string
  /** Es gibt schon ein gespeichertes Passwort. */
  hasPassword?: boolean
  source?: string
}

/** Liefert die gespeicherte Liste der Verbindungen oder null bei Abbruch. */
export function connectionDialog(input: DialogInput): Promise<ConnectionConfig[] | null> {
  return new Promise((resolve) => {
    const c = input.config
    let dialect: Dialect = c.dialect
    let passwordTouched = input.password !== undefined
    const field = (
      name: string,
      value: string | number,
      attrs: Record<string, string> = {},
    ): HTMLInputElement =>
      h('input', { name, value: String(value), spellcheck: 'false', autocomplete: 'off', ...attrs })
    const name = field('name', c.name, { placeholder: t('dialog.namePlaceholder') })
    const host = field('host', c.host || 'localhost')
    const port = field('port', c.port || PORTS[dialect], { inputmode: 'numeric', class: 'port' })
    const database = field('database', c.database)
    const user = field('user', c.user)
    const password = field('password', input.password ?? '', {
      type: 'password',
      placeholder: input.hasPassword ? t('dialog.passwordSaved') : '',
    })
    password.addEventListener('input', () => (passwordTouched = true))
    const file = field('file', c.file, { placeholder: 'data/app.sqlite' })
    const readOnly = h('input', { type: 'checkbox', checked: c.readOnly })
    const production = h('input', { type: 'checkbox', checked: c.production })
    const result = h('div', { class: 'test-result' })

    const row = (label: string, ...inputs: HTMLElement[]): HTMLElement =>
      h('label', { class: 'row' }, h('span', {}, label), h('div', { class: 'inputs' }, ...inputs))
    const serverRows = [
      row(t('dialog.host'), host, h('span', { class: 'muted' }, ':'), port),
      row(t('dialog.database'), database),
      row(t('dialog.user'), user),
      row(t('dialog.password'), password),
    ]
    const fileRows = [row(t('dialog.file'), file)]
    const kinds = h(
      'div',
      { class: 'seg' },
      (Object.keys(LABELS) as Dialect[]).map((d) =>
        h('button', { type: 'button', 'data-d': d, onclick: () => setDialect(d) }, LABELS[d]),
      ),
    )
    const setDialect = (d: Dialect): void => {
      if (Number(port.value) === PORTS[dialect] || !port.value) port.value = String(PORTS[d] || '')
      dialect = d
      for (const b of kinds.querySelectorAll<HTMLButtonElement>('button'))
        b.classList.toggle('on', b.dataset.d === d)
      for (const r of serverRows) r.hidden = d === 'sqlite'
      for (const r of fileRows) r.hidden = d !== 'sqlite'
    }

    const read = (): ConnectionConfig => ({
      id: c.id ?? crypto.randomUUID(),
      name:
        name.value.trim() ||
        (dialect === 'sqlite'
          ? file.value.split('/').pop() || 'SQLite'
          : `${database.value || host.value}@${host.value}`),
      dialect,
      host: host.value.trim(),
      port: Number(port.value) || PORTS[dialect],
      database: database.value.trim(),
      user: user.value.trim(),
      file: file.value.trim(),
      readOnly: readOnly.checked,
      production: production.checked,
    })
    const pw = (): string | null => (passwordTouched ? password.value : null)

    const close = (v: ConnectionConfig[] | null): void => {
      overlay.remove()
      resolve(v)
    }
    const test = async (): Promise<void> => {
      result.className = 'test-result muted'
      result.textContent = t('dialog.testing')
      try {
        const r = await call<{ ms: number }>({ type: 'test', config: read(), password: pw() })
        result.className = 'test-result ok'
        result.textContent = t('dialog.testOk', { ms: duration(r.ms) })
      } catch (e) {
        result.className = 'test-result error'
        result.textContent = (e as Error).message
      }
    }
    const save = async (): Promise<void> => {
      try {
        close(await call<ConnectionConfig[]>({ type: 'save', config: read(), password: pw() }))
      } catch (e) {
        result.className = 'test-result error'
        result.textContent = (e as Error).message
      }
    }

    const form = h(
      'form',
      {
        class: 'dialog conn-dialog',
        onsubmit: (e) => {
          e.preventDefault()
          void save()
        },
      },
      h('header', {}, h('strong', {}, input.config.id ? t('dialog.editTitle') : t('dialog.newTitle'))),
      h(
        'div',
        { class: 'body' },
        input.source
          ? h('p', { class: 'muted source' }, t('dialog.fromSource', { source: input.source }))
          : null,
        kinds,
        row(t('dialog.name'), name),
        ...serverRows,
        ...fileRows,
        h(
          'div',
          { class: 'checks' },
          h('label', {}, readOnly, h('span', {}, t('dialog.readOnly'))),
          h('label', {}, production, h('span', {}, t('dialog.production'))),
        ),
        result,
      ),
      h(
        'footer',
        {},
        h('button', { type: 'button', onclick: () => void test() }, t('dialog.test')),
        h('span', { class: 'spacer' }),
        h('button', { type: 'button', onclick: () => close(null) }, t('cancel')),
        h('button', { type: 'submit', class: 'primary' }, t('save')),
      ),
    )
    const overlay = h('div', { class: 'overlay' }, form)
    overlay.addEventListener('keydown', (e) => e.key === 'Escape' && close(null))
    setDialect(dialect)
    document.body.append(overlay)
    ;(dialect === 'sqlite' ? file : c.name ? host : name).focus()
  })
}
