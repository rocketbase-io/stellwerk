// ESLint-Hilfen ohne Monaco (in Node testbar).

export const ESLINT_CONFIG =
  /(^|\/)(eslint\.config\.(js|mjs|cjs|ts|mts|cts)|\.eslintrc(\.(js|cjs|json|ya?ml))?)$/
export const dirOf = (p: string): string => p.slice(0, Math.max(0, p.lastIndexOf('/')))

/** Ordner der nächsten ESLint-Konfiguration über der Datei (Monorepos: jede App hat ihre eigene). */
export function eslintWorkingDirectory(root: string, files: readonly string[], abs: string): string {
  const configs = new Set(files.filter((f) => ESLINT_CONFIG.test(f)).map((f) => dirOf(f)))
  let dir = abs.startsWith(`${root}/`) ? dirOf(abs.slice(root.length + 1)) : ''
  for (;;) {
    if (configs.has(dir)) return dir ? `${root}/${dir}` : root
    if (!dir) return root
    dir = dirOf(dir)
  }
}
