/* global stellwerk */
const app = document.getElementById('app')
const W = 400
const H = 120
const PAD = 14
let lang = 'en'
let data = null
/** Zeigerposition je Diagramm (0–1), damit sie ein Neuzeichnen übersteht. */
const hover = {}

const el = (tag, attrs = {}, ...children) => {
  const svg = ['svg', 'path', 'line', 'circle', 'text'].includes(tag)
  const e = svg ? document.createElementNS('http://www.w3.org/2000/svg', tag) : document.createElement(tag)
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v)
  e.append(...children)
  return e
}
const bytes = (n) => {
  const gb = n / 1024 ** 3
  return gb >= 1
    ? `${gb.toLocaleString(lang, { minimumFractionDigits: 1, maximumFractionDigits: 1 })} GB`
    : `${Math.round(n / 1024 ** 2).toLocaleString(lang)} MB`
}
const percent = (n) => `${Math.round(n).toLocaleString(lang)} %`
const clock = (at) => new Date(at).toLocaleTimeString(lang)

/** `floor`: die Skala reicht mindestens bis hier, sonst sähe ein Prozent wie eine Spitze aus. */
function chart(key, title, hint, format, floor) {
  const points = data.history
  const last = points.at(-1)
  const max = Math.max(...points.map((p) => p[key]), floor) * 1.1
  const from = points[0].at
  const span = Math.max(1, last.at - from)
  const x = (p) => ((p.at - from) / span) * W
  const y = (p) => H - PAD - (p[key] / max) * (H - PAD - 8)
  const path = points.map((p, i) => `${i ? 'L' : 'M'}${x(p).toFixed(1)} ${y(p).toFixed(1)}`).join('')
  const svg = el(
    'svg',
    { viewBox: `0 0 ${W} ${H}`, preserveAspectRatio: 'none', role: 'img', 'aria-label': title },
    el('line', {
      class: 'grid',
      x1: 0,
      x2: W,
      y1: H - PAD,
      y2: H - PAD,
      'vector-effect': 'non-scaling-stroke',
    }),
  )
  if (points.length > 1) {
    svg.append(
      el('path', { class: 'area', d: `${path}L${W} ${H - PAD}L0 ${H - PAD}Z` }),
      el('path', { class: 'line', d: path, 'vector-effect': 'non-scaling-stroke' }),
    )
  }
  const tip = el('div', { class: 'tip' })
  const cross = el('line', { class: 'cross', y1: 0, y2: H - PAD, 'vector-effect': 'non-scaling-stroke' })
  const show = () => {
    cross.remove()
    tip.textContent = ''
    if (hover[key] === undefined) return
    const at = from + hover[key] * span
    const p = points.reduce((a, b) => (Math.abs(b.at - at) < Math.abs(a.at - at) ? b : a))
    cross.setAttribute('x1', x(p))
    cross.setAttribute('x2', x(p))
    svg.append(cross)
    tip.textContent = `${clock(p.at)} · ${format(p[key])}`
  }
  svg.addEventListener('pointermove', (e) => {
    const r = svg.getBoundingClientRect()
    hover[key] = Math.min(1, Math.max(0, (e.clientX - r.left) / r.width))
    show()
  })
  svg.addEventListener('pointerleave', () => {
    delete hover[key]
    show()
  })
  show()
  const range = el('div', { class: 'range' }, el('span', {}, clock(from)), el('span', {}, clock(last.at)))
  return el(
    'section',
    { class: 'card' },
    el('h2', {}, title),
    el('div', { class: 'value' }, format(last[key]), ...(hint ? [el('small', {}, hint)] : [])),
    svg,
    range,
    tip,
  )
}

function table() {
  const { texts, tabs } = data
  if (!tabs.length) return el('p', { class: 'empty' }, texts.empty)
  const max = tabs[0].memory
  const head = el('tr', {}, el('th', {}, texts.tab), el('th', { class: 'bar' }))
  for (const t of [texts.memory, texts.cpu, texts.processes]) head.append(el('th', { class: 'num' }, t))
  head.append(el('th', {}, texts.top))
  const rows = tabs.map((t) => {
    const bar = el('div')
    bar.style.width = `${(t.memory / max) * 100}%`
    return el(
      'tr',
      { title: t.folder },
      el('td', {}, t.name),
      el('td', { class: 'bar' }, bar),
      el('td', { class: 'num' }, bytes(t.memory)),
      el('td', { class: 'num' }, percent(t.cpu)),
      el('td', { class: 'num' }, String(t.processes)),
      el('td', { class: 'sub' }, t.top ? `${t.top.name} · ${bytes(t.top.memory)}` : ''),
    )
  })
  return el('table', {}, el('thead', {}, head), el('tbody', {}, ...rows))
}

function render() {
  if (!data) return
  const { texts, history } = data
  if (!history.length) {
    app.replaceChildren(el('p', { class: 'empty' }, texts.waiting))
    return
  }
  app.replaceChildren(
    el(
      'div',
      { class: 'charts' },
      chart('memory', texts.memory, '', bytes, 1),
      chart('cpu', texts.cpu, texts.cpuHint, percent, 100),
    ),
    el('h2', { class: 'list' }, texts.tabs),
    table(),
  )
}

stellwerk.onMessage((d) => {
  data = d
  render()
})
stellwerk.ready.then((c) => {
  lang = c.lang
  stellwerk.post('open')
})
