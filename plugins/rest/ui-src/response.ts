import { h } from '../../database/ui-src/dom'
import { duration, num, t } from '../../database/ui-src/i18n'
import type { AssertResult } from '../shared/assert'
import { formatJson } from '../shared/json'
import type { Outcome, RunStep } from '../shared/protocol'

export const statusClass = (s: number): string => (s < 300 ? 'ok' : s < 400 ? 'wait' : 'bad')
const bytes = (n: number): string =>
  n < 1024
    ? `${num(n)} B`
    : n < 1024 ** 2
      ? `${num(Math.round(n / 102.4) / 10)} KB`
      : `${num(Math.round((n / 1024 ** 2) * 10) / 10)} MB`

/** Färbt JSON; große Antworten bleiben einfarbig, sonst stünde die Seite. */
function code(text: string): HTMLElement {
  const el = h('pre', { class: 'code', tabindex: '0' })
  if (text.length > 300_000 || !/^\s*[[{]/.test(text)) {
    el.textContent = text
    return el
  }
  let at = 0
  for (const m of text.matchAll(/("(?:[^"\\]|\\.)*")(\s*:)?|\b(true|false|null)\b|-?\b\d[\d.eE+-]*/g)) {
    el.append(text.slice(at, m.index))
    const cls = m[1] ? (m[2] ? 'k' : 's') : m[3] ? 'b' : 'n'
    el.append(h('span', { class: cls }, m[1] ?? m[0]))
    if (m[2]) el.append(m[2])
    at = m.index + m[0].length
  }
  el.append(text.slice(at))
  return el
}

const assertList = (list: AssertResult[]): HTMLElement =>
  h(
    'ul',
    { class: 'asserts' },
    list.map((a) =>
      h(
        'li',
        { class: a.ok ? 'ok' : 'bad' },
        h('span', { class: 'mark' }, a.ok ? '✓' : '✗'),
        h('code', {}, `${a.expr} ${a.check}`),
        a.ok ? null : h('span', { class: 'muted' }, t('assert.actual', { value: a.actual })),
      ),
    ),
  )

let shownTab: 'body' | 'headers' | 'tests' = 'body'

export function showOutcome(
  el: HTMLElement,
  outcome: Outcome | null,
  busy: boolean,
  setValues: (names: string[]) => void,
): void {
  el.replaceChildren()
  if (busy) return el.append(h('p', { class: 'muted pad' }, t('res.busy')))
  if (!outcome) return el.append(h('p', { class: 'muted pad' }, t('res.empty')))
  if (!outcome.ok) return el.append(h('p', { class: 'error pad', role: 'alert' }, outcome.error))
  const r = outcome.sent
  const redirected = r.redirects.length ? t('res.redirected', { url: r.url }) : null
  const failed = r.asserts.filter((a) => !a.ok).length
  const body = h('div', { class: 'res-body' })
  const tab = (id: typeof shownTab, label: string): HTMLButtonElement =>
    h(
      'button',
      {
        class: id === shownTab ? 'on' : '',
        onclick: () => {
          shownTab = id
          showOutcome(el, outcome, false, setValues)
        },
      },
      label,
    )
  el.append(
    h(
      'div',
      { class: 'bar' },
      h('strong', { class: `status ${statusClass(r.status)}` }, `${r.status} ${r.statusText}`.trim()),
      h('span', { class: 'muted' }, `${duration(r.ms)} · ${bytes(r.size)}`),
      h('span', { class: 'spacer' }),
      h(
        'div',
        { class: 'seg' },
        tab('body', t('tab.body')),
        tab('headers', `${t('tab.headers')} ${r.headers.length}`),
        tab(
          'tests',
          r.asserts.length
            ? `${t('tab.asserts')} ${r.asserts.length - failed}/${r.asserts.length}`
            : t('tab.asserts'),
        ),
      ),
    ),
    body,
  )
  if (r.skipped.length)
    body.append(
      h(
        'div',
        { class: 'skipped', role: 'status' },
        h('span', {}, t('res.skipped', { names: r.skipped.join(', ') })),
        h('button', { class: 'small', onclick: () => setValues(r.skipped) }, t('res.setValues')),
      ),
    )
  if (redirected) body.append(h('p', { class: 'muted pad' }, redirected))
  if (failed && shownTab !== 'tests')
    body.append(h('p', { class: 'error pad' }, t('assert.failed', { count: failed })))
  if (shownTab === 'headers')
    body.append(
      h(
        'table',
        { class: 'headers' },
        r.headers.map(([k, v]) => h('tr', {}, h('th', {}, k), h('td', {}, v))),
      ),
    )
  else if (shownTab === 'tests') {
    body.append(r.asserts.length ? assertList(r.asserts) : h('p', { class: 'muted pad' }, t('assert.none')))
    const vars = Object.keys(r.vars)
    if (vars.length) body.append(h('p', { class: 'muted pad' }, t('res.vars', { names: vars.join(', ') })))
  } else if (r.text === null) body.append(h('p', { class: 'muted pad' }, t('res.binary')))
  else {
    if (r.truncated) body.append(h('p', { class: 'muted pad' }, t('res.truncated')))
    body.append(
      r.text
        ? code(r.truncated ? r.text : formatJson(r.text))
        : h('p', { class: 'muted pad' }, t('res.noBody')),
    )
  }
}

const passed = (o: Outcome): boolean =>
  o.ok && (o.sent.asserts.length ? o.sent.asserts.every((a) => a.ok) : o.sent.status < 400)

/** Ergebnis eines Laufs, Zeile für Zeile. */
export function showRun(
  el: HTMLElement,
  steps: RunStep[],
  running: boolean,
  nameOf: (path: string) => string,
  open: (path: string) => void,
): void {
  const good = steps.filter((s) => passed(s.outcome)).length
  el.replaceChildren(
    h(
      'div',
      { class: 'bar' },
      h(
        'strong',
        { class: `status ${good === steps.length ? 'ok' : 'bad'}` },
        t('run.result', { good, count: steps.length }),
      ),
      running ? h('span', { class: 'muted' }, t('res.busy')) : null,
    ),
    h(
      'div',
      { class: 'res-body' },
      steps.map(({ path, outcome: o }) =>
        h(
          'div',
          { class: 'step' },
          h(
            'button',
            { class: 'step-head', onclick: () => open(path) },
            h('span', { class: `mark ${passed(o) ? 'ok' : 'bad'}` }, passed(o) ? '✓' : '✗'),
            h('span', {}, nameOf(path)),
            h('span', { class: 'spacer' }),
            h('span', { class: 'muted' }, o.ok ? `${o.sent.status} · ${duration(o.sent.ms)}` : ''),
          ),
          o.ok ? assertList(o.sent.asserts.filter((a) => !a.ok)) : h('p', { class: 'error pad' }, o.error),
        ),
      ),
    ),
  )
}
