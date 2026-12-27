import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { app, autoUpdater as nativeUpdater } from 'electron'
import electronUpdater from 'electron-updater'
import { installArgs } from '@shared/update'
import type { UpdateDriver } from './UpdateService'

/**
 * electron-updater, nur in Builds der CI: `app-update.yml` schreibt allein `electron-builder.signed.yml` hinein.
 * macOS (Squirrel.Mac): selbst gebaute Apps haben eine andere Signatur – macOS lehnte den Austausch ab. Squirrel prüft,
 * dass die neue Version mit derselben Developer ID signiert ist, electron-updater zusätzlich die SHA-512 aus
 * `latest-mac.yml`. Linux: nur das AppImage ersetzt sich selbst (`APPIMAGE` = Pfad der Datei, prüft `latest-linux.yml`);
 * Pakete wie .deb aktualisiert der Paketmanager. Windows: der Installer (NSIS) ersetzt die App; electron-updater prüft
 * `latest.yml` und dass der Installer mit dem Zertifikat aus `app-update.yml` (`publisherName`) signiert ist.
 */
export function createDriver(): UpdateDriver | null {
  if (!app.isPackaged) return null
  const mac = process.platform === 'darwin'
  const windows = process.platform === 'win32'
  if (!mac && !windows && !(process.platform === 'linux' && process.env.APPIMAGE)) return null
  if (!existsSync(join(process.resourcesPath, 'app-update.yml'))) return null
  const { autoUpdater } = electronUpdater
  // Selbst anstoßen: eine schon bereitgelegte Version nicht alle paar Stunden neu laden.
  autoUpdater.autoDownload = false
  autoUpdater.autoInstallOnAppQuit = true
  autoUpdater.allowDowngrade = false
  autoUpdater.logger = {
    info: (m) => console.log('[stellwerk] Update', m),
    warn: (m) => console.warn('[stellwerk] Update', m),
    error: (m) => console.error('[stellwerk] Update', m),
  }
  // Fehler kommen auch als abgelehntes Promise; ohne Hörer würfe das Ereignis.
  autoUpdater.on('error', () => undefined)
  /** Geladen und (macOS) von Squirrel geprüft und bereitgelegt. */
  let staged: string | null = null
  let events: Parameters<UpdateDriver['on']>[0] | null = null

  /**
   * electron-updater meldet „geladen“, bevor Squirrel die Signatur geprüft hat. Bereit ist die Version erst, wenn auch
   * Electrons eigener Updater das sagt – sonst beendete „Neu starten“ alles, ohne etwas einzuspielen.
   */
  const stage = (): { done: Promise<void>; cancel(): void } => {
    let cancel = (): void => undefined
    const done = new Promise<void>((resolve, reject) => {
      const ok = (): void => (cancel(), resolve())
      const failed = (e: Error): void => (cancel(), reject(e))
      cancel = () => {
        nativeUpdater.off('update-downloaded', ok)
        nativeUpdater.off('error', failed)
      }
      nativeUpdater.on('update-downloaded', ok)
      nativeUpdater.on('error', failed)
    })
    // Scheitert schon der Download, wartet niemand mehr darauf.
    done.catch(() => undefined)
    return { done, cancel }
  }

  return {
    setFeed(url, prerelease) {
      autoUpdater.allowPrerelease = prerelease
      autoUpdater.setFeedURL({ provider: 'generic', url })
    },
    async check() {
      const r = await autoUpdater.checkForUpdates()
      if (!r?.isUpdateAvailable) return false
      const { version } = r.updateInfo
      if (version === staged) return true
      events?.available(version)
      // Linux und Windows haben keinen Squirrel: geladen und geprüft ist die Version, wenn electron-updater fertig ist.
      const native = mac ? stage() : null
      try {
        await autoUpdater.downloadUpdate()
        await native?.done
      } finally {
        native?.cancel()
      }
      staged = version
      events?.downloaded(version)
      return true
    },
    install: () => autoUpdater.quitAndInstall(...installArgs(process.platform)),
    on(e) {
      events = e
      autoUpdater.on('download-progress', (p) => e.progress(p.percent))
    },
  }
}
