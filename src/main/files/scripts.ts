import type { PackageManager } from '@shared/types'

/** Paketmanager anhand der Lockfile (bzw. `packageManager` in package.json). */
export function detectManager(has: (file: string) => boolean, packageManagerField?: unknown): PackageManager {
  if (typeof packageManagerField === 'string') {
    const name = packageManagerField.split('@')[0]
    if (name === 'pnpm' || name === 'yarn' || name === 'bun' || name === 'npm') return name
  }
  if (has('pnpm-lock.yaml')) return 'pnpm'
  if (has('yarn.lock')) return 'yarn'
  if (has('bun.lock') || has('bun.lockb')) return 'bun'
  return 'npm'
}

export function parseScripts(pkg: unknown): { name: string; command: string }[] {
  if (!pkg || typeof pkg !== 'object') return []
  const scripts = (pkg as { scripts?: unknown }).scripts
  if (!scripts || typeof scripts !== 'object') return []
  return Object.entries(scripts as Record<string, unknown>)
    .filter((e): e is [string, string] => typeof e[1] === 'string')
    .map(([name, command]) => ({ name, command }))
}
