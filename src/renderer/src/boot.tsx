import { createRoot } from 'react-dom/client'
import { I18nextProvider } from 'react-i18next'
import { i18n } from '@shared/i18n'
import '@fontsource/jetbrains-mono/400.css'
import '@fontsource/jetbrains-mono/700.css'
import '@fontsource/inter/400.css'
import '@fontsource/inter/500.css'
import '@fontsource/inter/600.css'
import '@fontsource/barlow-semi-condensed/600.css'
import '@fontsource/barlow-semi-condensed/700.css'
import '@xterm/xterm/css/xterm.css'
import './theme.css'
import './plugins/plugins.css'
import './browser/browser.css'
import { App } from './App'
import { writeTo } from './terminal/registry'
import { applyLook } from './appearance'
import { IS_WIN } from './format'

async function boot(): Promise<void> {
  if (navigator.userAgent.includes('Mac')) document.body.classList.add('mac')
  // `.win`: dünne Scrollbalken wie der Rest der App (Windows zeichnet sonst breite, helle).
  if (IS_WIN) document.body.classList.add('win')
  window.stellwerk.onFullScreen((on) => document.body.classList.toggle('fullscreen', on))
  // Stil sofort setzen, sonst blitzt bis zum Anfangszustand der Terminal-Look auf.
  void window.stellwerk.getLook().then(applyLook)
  window.stellwerk.onLook(applyLook)

  // Schrift vor dem ersten Terminal laden, sonst misst xterm falsche Zellbreiten.
  await Promise.all([
    document.fonts.load('13px "JetBrains Mono"'),
    document.fonts.load('bold 13px "JetBrains Mono"'),
  ]).catch(() => undefined)

  // Ausgabe erst nach dem Anfangszustand annehmen – bis dahin steckt sie im Replay.
  let ready = false
  window.stellwerk.onPtyData((id, data) => {
    if (ready) writeTo(id, data)
  })
  const initial = await window.stellwerk.getInitialState()
  applyLook(initial.look)
  for (const [id, data] of Object.entries(initial.replay)) writeTo(id, data)
  ready = true

  createRoot(document.getElementById('root')!).render(
    <I18nextProvider i18n={i18n}>
      <App initial={initial} />
    </I18nextProvider>,
  )
}

void boot()
