// Hell/Dunkel: Main setzt `nativeTheme.themeSource` (Menü Darstellung › Erscheinungsbild), CSS folgt per
// `prefers-color-scheme`. Was nicht in CSS lebt (xterm, Monaco), hört hier mit.

const query = window.matchMedia('(prefers-color-scheme: dark)')

export const isDark = (): boolean => query.matches

export function onSchemeChange(cb: (dark: boolean) => void): () => void {
  const fn = (e: MediaQueryListEvent): void => cb(e.matches)
  query.addEventListener('change', fn)
  return () => query.removeEventListener('change', fn)
}
