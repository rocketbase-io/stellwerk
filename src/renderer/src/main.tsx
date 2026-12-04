import { createRoot } from 'react-dom/client'
import '@fontsource/jetbrains-mono/400.css'
import '@fontsource/jetbrains-mono/700.css'
import '@xterm/xterm/css/xterm.css'
import './theme.css'
import { App } from './App'
import { writeTo } from './terminal/registry'

async function boot(): Promise<void> {
  if (navigator.userAgent.includes('Mac')) document.body.classList.add('mac')

  // Schrift vor dem ersten Terminal laden, sonst misst xterm falsche Zellbreiten.
  await Promise.all([
    document.fonts.load('13px "JetBrains Mono"'),
    document.fonts.load('bold 13px "JetBrains Mono"'),
  ]).catch(() => undefined)

  // Ausgabe erst nach dem Anfangszustand annehmen – bis dahin steckt sie im Replay.
  let ready = false
  window.pitstop.onPtyData((id, data) => {
    if (ready) writeTo(id, data)
  })
  const initial = await window.pitstop.getInitialState()
  for (const [id, data] of Object.entries(initial.replay)) writeTo(id, data)
  ready = true

  createRoot(document.getElementById('root')!).render(<App initial={initial} />)
}

void boot()
