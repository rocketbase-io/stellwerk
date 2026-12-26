/**
 * Läuft das Fenster direkt unter Wayland? Dort darf eine App ihre Fenster weder selbst platzieren noch über andere
 * legen: das eigene Toast-Fenster erschiene irgendwo als gewöhnliches Fenster. Mit `--ozone-platform=x11` läuft
 * Electron über XWayland, da geht beides.
 */
export function isWayland(
  platform: string = process.platform,
  env: NodeJS.ProcessEnv = process.env,
  argv: readonly string[] = process.argv,
): boolean {
  if (platform !== 'linux') return false
  if (argv.some((a) => /^--ozone-platform=x11$/.test(a))) return false
  return env.XDG_SESSION_TYPE === 'wayland' || (!env.XDG_SESSION_TYPE && !!env.WAYLAND_DISPLAY)
}
