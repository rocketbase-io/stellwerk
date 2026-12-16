// Brücke für Plugin-Oberflächen: `<script src="/__stellwerk.js">` und `<link href="/__stellwerk.css">`.
// Das Skript setzt Theme-Variablen und reicht Nachrichten zwischen Seite und Plugin-Code durch.

export const BRIDGE_JS = `(() => {
  const listeners = []
  const themeListeners = []
  const queue = []
  let context = null
  let resolveReady
  const ready = new Promise((r) => (resolveReady = r))
  addEventListener('message', (e) => {
    if (e.source !== parent || !e.data) return
    if (e.data.type === 'stellwerk:context') {
      const first = !context
      context = e.data.context
      const root = document.documentElement
      for (const [k, v] of Object.entries(context.vars)) root.style.setProperty(k, v)
      root.style.colorScheme = context.mode
      root.dataset.mode = context.mode
      root.lang = context.lang
      if (first) resolveReady(context)
      for (const fn of themeListeners) fn(context)
    } else if (e.data.type === 'stellwerk:message') {
      if (listeners.length) for (const fn of listeners) fn(e.data.data)
      else queue.push(e.data.data)
    }
  })
  window.stellwerk = Object.freeze({
    /** { mode, lang, groupId, vars } */
    ready,
    post: (data) => parent.postMessage({ type: 'stellwerk:message', data }, '*'),
    onMessage(fn) {
      listeners.push(fn)
      for (const d of queue.splice(0)) fn(d)
    },
    onContext: (fn) => void themeListeners.push(fn),
  })
  parent.postMessage({ type: 'stellwerk:ready' }, '*')
})()
`

export const BRIDGE_CSS = `html, body { margin: 0; height: 100%; }
body {
  background: var(--surface);
  color: var(--text);
  font: 13px/1.5 var(--font, system-ui, sans-serif);
}
::selection { background: rgb(var(--accent-rgb) / 0.35); }
button, input, select {
  font: inherit;
  color: var(--text);
  background: var(--bg-hover);
  border: 1px solid var(--line);
  border-radius: 6px;
  padding: 4px 10px;
}
button:hover { background: var(--bg-active); }
:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
a { color: var(--accent-soft); }
`
