import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { app, BrowserWindow } from 'electron'
import type { TabManager } from './TabManager'

/**
 * Nur für Entwicklung/Tests, aktiv mit STELLWERK_DEV_DIR=<ordner>:
 *  SIGUSR2 → Screenshot des Fensters nach <ordner>/shot-<n>.png
 *  SIGUSR1 → Inhalt von <ordner>/input.txt in den aktiven Tab schreiben (\n → Enter);
 *            beginnt er mit `js:`, wird der Rest im Renderer ausgeführt
 * Windows kennt beide Signale nicht: die Hörer lassen sich anmelden, feuern aber nie (nur die Konsole des Renderers
 * kommt dort ins Log).
 */
export function installDevHooks(
  getWin: () => BrowserWindow | null,
  tabs: TabManager,
  commands: Record<string, () => void> = {},
): void {
  const dir = process.env.STELLWERK_DEV_DIR
  if (!dir) return
  let n = 0
  const attachConsole = (): void => {
    const win = getWin()
    win?.webContents.on('console-message', (e) => console.log(`[renderer:${e.level}] ${e.message}`))
  }
  setTimeout(attachConsole, 0)
  process.on('SIGUSR2', () => {
    n += 1
    const main = getWin()
    for (const w of BrowserWindow.getAllWindows()) {
      if (!w.isVisible()) continue
      const name = w === main ? `shot-${n}.png` : `shot-${n}-extra-${w.id}.png`
      void w.webContents.capturePage().then((img) => writeFileSync(join(dir, name), img.toPNG()))
    }
  })
  process.on('SIGUSR1', () => {
    try {
      const raw = readFileSync(join(dir, 'input.txt'), 'utf8')
      if (raw.startsWith('cmd:')) {
        commands[raw.slice(4).trim()]?.()
        return
      }
      if (raw.startsWith('quit:')) {
        app.quit()
        return
      }
      if (raw.startsWith('js:')) {
        // JavaScript im Renderer ausführen, Ergebnis ins Log
        void getWin()
          ?.webContents.executeJavaScript(raw.slice(3))
          .then((r) => console.log('[dev js]', JSON.stringify(r)))
          .catch((e) => console.log('[dev js error]', String(e)))
        return
      }
      if (tabs.activeTabId) tabs.write(tabs.activeTabId, raw.replace(/\n/g, '\r'))
    } catch (e) {
      console.error('[stellwerk] dev input', e)
    }
  })
}
