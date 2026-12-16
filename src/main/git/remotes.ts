import type { RemoteInfo } from '@shared/plugin-api'
import { git } from './run'

/**
 * Zerlegt eine Remote-Adresse (`https://…`, `ssh://…`, `git@host:pfad`). Zugangsdaten fallen weg: `url` geht an
 * Plugins, und in der Konfiguration stehen dort manchmal Tokens. null = kein Host (z. B. lokaler Pfad).
 */
export function parseRemote(name: string, raw: string): RemoteInfo | null {
  const clean = (p: string): string => p.replace(/^\/+|\/+$/g, '').replace(/\.git$/, '')
  const scp = /^(?:[^@/\s]+@)?([a-z0-9.-]+):(?!\/\/)([^\s]+)$/i.exec(raw)
  if (scp && !raw.includes('://') && scp[1].length > 1) {
    const host = scp[1].toLowerCase()
    return { name, host, path: clean(scp[2]), url: `ssh://${host}/${clean(scp[2])}` }
  }
  try {
    const u = new URL(raw)
    if (!/^(https?|ssh|git):$/.test(u.protocol) || !u.hostname) return null
    const host = u.hostname.toLowerCase()
    const port = u.port ? `:${u.port}` : ''
    return { name, host, path: clean(u.pathname), url: `${u.protocol}//${host}${port}/${clean(u.pathname)}` }
  } catch {
    return null
  }
}

/** Remotes und Branch eines Ordners (leer, wenn er kein Repo ist). */
export async function readRemotes(dir: string): Promise<{ branch: string | null; remotes: RemoteInfo[] }> {
  const [cfg, head] = await Promise.all([
    git(dir, ['config', '--get-regexp', '^remote\\..*\\.url$'], { timeoutMs: 5000 }),
    git(dir, ['symbolic-ref', '--short', '-q', 'HEAD'], { timeoutMs: 5000 }),
  ])
  const remotes = cfg.ok
    ? cfg.stdout.split('\n').flatMap((line) => {
        const m = /^remote\.(.+)\.url (.+)$/.exec(line)
        const r = m && parseRemote(m[1], m[2].trim())
        return r ? [r] : []
      })
    : []
  return { branch: head.ok ? head.stdout.trim() || null : null, remotes }
}
