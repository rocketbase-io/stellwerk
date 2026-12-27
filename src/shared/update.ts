// Updates der App: zwei Kanäle, beide aus den GitHub-Releases.

/** `stable` = Releases von main, `preview` = Vorabversionen von develop. */
export type UpdateChannel = 'stable' | 'preview'
export const isUpdateChannel = (v: unknown): v is UpdateChannel => v === 'stable' || v === 'preview'

const RELEASES = 'https://github.com/rocketbase-io/stellwerk/releases'

/**
 * Feste Ordner mit der Beschreibung je System (`latest-mac.yml` + ZIP, `latest-linux.yml`/`latest-linux-arm64.yml` +
 * AppImage, `latest.yml` + Installer für Windows). `latest` löst GitHub selbst auf das neueste stabile Release auf;
 * `develop-latest` ersetzt jeder Vorab-Lauf (`.github/workflows/release.yml`).
 */
export const FEEDS: Record<UpdateChannel, string> = {
  stable: `${RELEASES}/latest/download`,
  preview: `${RELEASES}/download/develop-latest`,
}

/** Seite mit den Änderungen einer Version. */
export const releasePage = (version: string): string =>
  `${RELEASES}/tag/${version.includes('-') ? 'develop-latest' : `v${version}`}`

export interface UpdateState {
  /** `off` = selbst gebaut oder Dev: dafür gibt es keine Updates. */
  status: 'off' | 'idle' | 'checking' | 'downloading' | 'ready'
  current: string
  channel: UpdateChannel
  /** Neue Version (beim Laden und wenn sie bereit ist). */
  version: string | null
  percent: number
}

/**
 * Argumente für `quitAndInstall(isSilent, isForceRunAfter)` beim Einspielen auf Klick. Windows: der Installer (NSIS,
 * ein Klick, je Nutzer – braucht keine Administratorrechte) läuft still, also ohne sein eigenes Fenster, und startet
 * die App danach wieder; still allein ließe sie geschlossen, obwohl der Knopf „Neu starten“ heißt. macOS und das
 * AppImage starten von sich aus neu. Beim gewöhnlichen Beenden (`autoInstallOnAppQuit`) installiert electron-updater
 * ebenfalls still, startet aber nichts.
 */
export const installArgs = (platform: string): [] | [boolean, boolean] =>
  platform === 'win32' ? [true, true] : []
