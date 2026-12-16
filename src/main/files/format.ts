import { spawn } from 'node:child_process'
import { access } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { loginPath } from '../git/run'
import { isInside } from './guard'
import { t } from '@shared/i18n'

/** `node_modules/.bin/prettier` vom Ordner der Datei aufwärts bis zum Projektordner. */
export async function findPrettier(root: string, abs: string): Promise<string | null> {
  for (let dir = dirname(abs); isInside(root, dir); dir = dirname(dir)) {
    const bin = join(dir, 'node_modules', '.bin', 'prettier')
    try {
      await access(bin)
      return bin
    } catch {
      // weiter oben suchen
    }
    if (dir === root) break
  }
  return null
}

/**
 * Formatiert mit dem Prettier des Projekts (dessen Version und Konfiguration, `.prettierignore` gilt).
 * Läuft als eigener Prozess – Projektcode kommt nie in den Main-Prozess. null = kein Prettier im Projekt.
 */
export async function formatWithPrettier(root: string, abs: string, content: string): Promise<string | null> {
  const bin = await findPrettier(root, abs)
  if (!bin) return null
  const env: NodeJS.ProcessEnv = { ...process.env, PATH: await loginPath() }
  for (const k of Object.keys(env)) if (/^(ELECTRON_|VITE_)/.test(k)) delete env[k]
  return new Promise((resolve, reject) => {
    const child = spawn(bin, ['--stdin-filepath', abs], { cwd: root, env, stdio: ['pipe', 'pipe', 'pipe'] })
    const out: Buffer[] = []
    const err: Buffer[] = []
    const timer = setTimeout(() => child.kill('SIGKILL'), 15_000)
    child.stdout.on('data', (d: Buffer) => out.push(d))
    child.stderr.on('data', (d: Buffer) => err.push(d))
    child.on('error', (e) => {
      clearTimeout(timer)
      reject(e)
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      if (code === 0) return resolve(Buffer.concat(out).toString('utf8'))
      const msg = Buffer.concat(err).toString('utf8').trim().split('\n')[0]
      reject(new Error(msg || t('editor:errors.prettierExit', { code })))
    })
    child.stdin.end(content)
  })
}
