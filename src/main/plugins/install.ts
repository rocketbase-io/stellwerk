import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join, posix } from 'node:path'
import * as tar from 'tar'
import { t } from '@shared/i18n'
import { MANIFEST_NAME } from './manifest'

// Plugins aus GitHub-Releases: neuestes Release, Datei `stellwerk-plugin.tgz` (z. B. aus `npm pack`).

export const ASSET = 'stellwerk-plugin.tgz'
const MAX_DOWNLOAD = 50 * 1024 * 1024
const MAX_UNPACKED = 150 * 1024 * 1024
const MAX_FILES = 5000

/** `owner/repo` aus der Eingabe, auch als Adresse auf github.com. */
export function parseRepo(input: string): string | null {
  const m = /^(?:https:\/\/github\.com\/)?([A-Za-z0-9-]+)\/([A-Za-z0-9._-]+?)(?:\.git)?\/?$/.exec(
    input.trim(),
  )
  return m && !/^\.+$/.test(m[2]) ? `${m[1]}/${m[2]}` : null
}

/**
 * Entpackt ein Archiv nach `dest`. Erst wird das ganze Verzeichnis geprüft: nur Dateien und Ordner, keine Links,
 * keine Pfade nach außen, begrenzte Größe. Ein Ordner um das Manifest herum (`package/` bei npm) fällt weg.
 */
export async function unpack(archive: string, dest: string): Promise<void> {
  const entries: { path: string; type: string; size: number }[] = []
  try {
    await tar.t({
      file: archive,
      strict: true,
      onReadEntry: (e) => void entries.push({ path: e.path, type: e.type, size: e.size ?? 0 }),
    })
  } catch {
    throw new Error(t('plugins:errors.badArchive'))
  }
  const bad = entries.some(
    ({ path, type }) =>
      !['File', 'OldFile', 'Directory'].includes(type) ||
      path.startsWith('/') ||
      /[\\\0]|^[a-z]:/i.test(path) ||
      path.split('/').includes('..'),
  )
  if (bad || !entries.length) throw new Error(t('plugins:errors.badArchive'))
  if (entries.length > MAX_FILES || entries.reduce((n, e) => n + e.size, 0) > MAX_UNPACKED)
    throw new Error(t('plugins:errors.tooLarge'))
  const manifest = entries
    .map((e) => posix.normalize(e.path))
    .filter((p) => posix.basename(p) === MANIFEST_NAME)
    .sort((a, b) => a.length - b.length)[0]
  if (!manifest) throw new Error(t('plugins:errors.noManifest', { dir: ASSET }))
  const root = posix.dirname(manifest)
  mkdirSync(dest, { recursive: true })
  await tar.x({
    file: archive,
    cwd: dest,
    strict: true,
    strip: root === '.' ? 0 : root.split('/').length,
    filter: (path) => root === '.' || posix.normalize(path).startsWith(`${root}/`),
  })
}

async function readLimited(res: Response): Promise<Buffer> {
  if (!res.body) return Buffer.alloc(0)
  const parts: Uint8Array[] = []
  let size = 0
  for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
    size += chunk.length
    if (size > MAX_DOWNLOAD) throw new Error(t('plugins:errors.tooLarge'))
    parts.push(chunk)
  }
  return Buffer.concat(parts)
}

/**
 * Lädt das neueste Release und entpackt es in einen neuen Ordner unter `workDir`. Der Aufrufer prüft das Manifest,
 * fragt den Nutzer und räumt den Ordner (`cleanup`) auf.
 */
export async function download(
  repo: string,
  workDir: string,
  fetchUrl: (url: string, init?: RequestInit) => Promise<Response>,
): Promise<{ dir: string; cleanup(): void }> {
  const headers = { accept: 'application/vnd.github+json', 'user-agent': 'stellwerk' }
  const meta = await fetchUrl(`https://api.github.com/repos/${repo}/releases/latest`, { headers })
  if (meta.status === 404) throw new Error(t('plugins:errors.noRelease', { repo, asset: ASSET }))
  if (!meta.ok) throw new Error(t('plugins:errors.download', { status: meta.status }))
  const release = (await meta.json()) as { assets?: { name?: unknown; browser_download_url?: unknown }[] }
  const url = release.assets?.find((a) => a.name === ASSET)?.browser_download_url
  if (typeof url !== 'string' || !url.startsWith('https://github.com/'))
    throw new Error(t('plugins:errors.noRelease', { repo, asset: ASSET }))
  const res = await fetchUrl(url, { headers: { 'user-agent': 'stellwerk' } })
  if (!res.ok) throw new Error(t('plugins:errors.download', { status: res.status }))
  const data = await readLimited(res)

  mkdirSync(workDir, { recursive: true })
  const tmp = mkdtempSync(join(workDir, '.neu-'))
  const cleanup = (): void => rmSync(tmp, { recursive: true, force: true })
  try {
    const archive = join(tmp, ASSET)
    writeFileSync(archive, data)
    const dir = join(tmp, 'plugin')
    await unpack(archive, dir)
    return { dir, cleanup }
  } catch (e) {
    cleanup()
    throw e
  }
}
