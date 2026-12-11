import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { PackageManager, ProjectScripts } from '@shared/types'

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

export async function readProjectScripts(root: string): Promise<ProjectScripts | null> {
  let pkg: unknown
  try {
    pkg = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
  } catch {
    return null
  }
  const manager = detectManager(
    (f) => existsSync(join(root, f)),
    (pkg as { packageManager?: unknown }).packageManager,
  )
  return { manager, scripts: parseScripts(pkg) }
}

/** Befehl zum Starten eines Scripts, z. B. `pnpm run test`. */
export function scriptCommand(manager: PackageManager, name: string, quote: (s: string) => string): string {
  return `${manager} run ${quote(name)}`
}
