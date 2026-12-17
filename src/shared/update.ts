// Updates der App: zwei Kanäle, beide aus den GitHub-Releases.

/** `stable` = Releases von main, `preview` = Vorabversionen von develop. */
export type UpdateChannel = 'stable' | 'preview'
export const isUpdateChannel = (v: unknown): v is UpdateChannel => v === 'stable' || v === 'preview'

const RELEASES = 'https://github.com/rocketbase-io/stellwerk/releases'

/**
 * Feste Ordner mit `latest-mac.yml` und dem ZIP. `latest` löst GitHub selbst auf das neueste stabile Release auf;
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
